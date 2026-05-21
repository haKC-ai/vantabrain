// VantaBrain Web API — Neon Postgres backed
import { Hono } from 'hono';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  sql, LOCAL_MACHINE, BRAIN_HOME,
  getAllProjects, getAllSessions, getSessionById, getMachines,
  getRemoteHosts, getStats,
  upsertProject, upsertSession, upsertSessionStats, logSync,
  pushSettings, pullSettings, diffSettings, mergeSettings,
  getSettingsSnapshot, getSettingsHistory, getAllMachineSettings,
  pushFile, pullFile, pullAllFiles, listFiles, getFileHistory,
  logMaterialize, getLastMaterialize, resolveLogicalPath, compressLogicalPath,
  ingestUsage, getUsageFleetSummary, getUsageForMachine,
  createBrainDecision, listBrainDecisions, getBrainDecision, updateBrainDecision,
  createBrainPlan, listBrainPlans, getActiveBrainPlan, getBrainPlan, updateBrainPlan,
  createBrainTask, listBrainTasks, getBrainTask, updateBrainTask, listBlockedBrainTasks,
  createBrainLearning, listBrainLearnings,
  createBrainCompaction, listBrainCompactions,
} from '../db.js';
import {
  tool_usage_status,
  tool_account_list,
  tool_account_use,
  tool_route_status,
  tool_route_set_policy,
  tool_route_handoff,
} from '../../mcp/modules/router-tools.js';

const api = new Hono();

const LIVE_STATE = path.join(BRAIN_HOME, '.live/state.json');
const SESSION_REGISTRY = path.join(BRAIN_HOME, '.live/sessions.json');
const INVENTORY_PATH = path.join(BRAIN_HOME, 'fleet/inventory.json');
const FLEET_DIR = path.join(BRAIN_HOME, 'fleet');

// Read and merge all per-machine inventory files, falling back to single inventory.json
function readMergedInventory() {
  const perMachineFiles = [];
  try {
    const files = fs.readdirSync(FLEET_DIR).filter(f => f.match(/^inventory-.*\.json$/));
    for (const f of files) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(FLEET_DIR, f), 'utf-8'));
        perMachineFiles.push(data);
      } catch {}
    }
  } catch {}

  if (perMachineFiles.length > 0) {
    const allLocal = [];
    const allRemote = [];
    let latestScan = '';
    for (const inv of perMachineFiles) {
      const machine = inv.machine || 'unknown';
      for (const p of (inv.local || [])) {
        p.machine = p.machine || machine;
        allLocal.push(p);
      }
      for (const r of (inv.remote || [])) allRemote.push(r);
      if (inv.last_scan > latestScan) latestScan = inv.last_scan;
    }
    // Dedup remotes by host
    const seenHosts = new Set();
    const dedupedRemote = allRemote.filter(r => {
      if (seenHosts.has(r.host)) return false;
      seenHosts.add(r.host);
      return true;
    });
    return { version: 1, last_scan: latestScan, machine: os.hostname(), local: allLocal, remote: dedupedRemote };
  }

  // Fallback to single inventory.json
  return readJSON(INVENTORY_PATH, null);
}
const AUTH_FILE = path.join(os.homedir(), '.vantabrain/auth.json');

function readJSON(filePath, fallback) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf-8')); }
  catch { return fallback; }
}

function run(cmd, args, opts = {}) {
  try {
    const stdout = execFileSync(cmd, args, { encoding: 'utf-8', timeout: 180000, stdio: 'pipe', ...opts });
    return { ok: true, stdout };
  } catch (e) {
    return { ok: false, stderr: e.stderr || e.message };
  }
}

// ── Update _status.md for Obsidian freshness indicator ─────────────────────
function updateStatusNote() {
  try {
    const now = new Date();
    const dirs = ['sessions', 'learnings', 'projects', 'fleet'];
    const counts = {};
    for (const d of dirs) {
      const dp = path.join(BRAIN_HOME, d);
      try {
        const files = fs.readdirSync(dp).filter(f => f.endsWith('.md') || f.endsWith('.json'));
        counts[d] = files.length;
      } catch { counts[d] = 0; }
    }
    const inv = readMergedInventory() || { local: [], remote: [] };
    const sessions = readJSON(SESSION_REGISTRY, []);
    const liveState = readJSON(LIVE_STATE, { running: false });
    const modeFile = path.join(BRAIN_HOME, '.live/mode');
    const modeOn = fs.existsSync(modeFile);

    // Last git commit time
    let lastCommit = 'unknown';
    try {
      lastCommit = execFileSync('git', ['-C', BRAIN_HOME, 'log', '-1', '--format=%ci'], { encoding: 'utf-8', timeout: 5000 }).trim();
    } catch {}

    const status = modeOn ? '✓ Active' : '○ Inactive';
    const daemon = liveState.running ? `✓ Running (pid ${liveState.pid || '?'})` : '✗ Stopped';
    const fmt = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

    const md = `---
updated: ${now.toISOString()}
tags: ["status"]
---
# VantaBrain — Live Status

**Mode**: ${status}
**Daemon**: ${daemon}
**Last Sync**: ${fmt(now)}
**Last Git Commit**: ${lastCommit}

## Vault Contents

| Section | Count |
|---------|-------|
| Sessions | ${counts.sessions} notes |
| Learnings | ${counts.learnings} notes |
| Projects | ${counts.projects} notes |
| Fleet | ${(inv.local || []).length} local, ${(inv.remote || []).length} remote |
| Total Sessions Tracked | ${sessions.length} |

## Quick Check

${modeOn ? '🟢 VantaBrain is **active** — sessions are being harvested, vault is syncing, daemon is watching.' : '🔴 VantaBrain is **inactive** — run `vantabrain on` to activate.'}

> Updated automatically by auto-sync. If this timestamp is old, run auto-sync or check the daemon.
`;
    fs.writeFileSync(path.join(BRAIN_HOME, '_status.md'), md);
  } catch (e) {
    // Non-critical — don't break auto-sync if status note fails
  }
}

// ── Token pricing per 1M tokens ────────────────────────────────────────────
const MODEL_PRICING = {
  'claude-opus-4-6':   { input: 15,   output: 75,  cache_write: 18.75, cache_read: 1.50 },
  'claude-opus-4-5':   { input: 15,   output: 75,  cache_write: 18.75, cache_read: 1.50 },
  'claude-sonnet-4-6': { input: 3,    output: 15,  cache_write: 3.75,  cache_read: 0.30 },
  'claude-sonnet-4-5': { input: 3,    output: 15,  cache_write: 3.75,  cache_read: 0.30 },
  'claude-haiku-4-5':  { input: 0.80, output: 4,   cache_write: 1,     cache_read: 0.08 },
};

function getPricing(model) {
  if (!model) return MODEL_PRICING['claude-sonnet-4-6'];
  for (const key of Object.keys(MODEL_PRICING)) {
    if (model.includes(key) || model.startsWith(key.replace(/-\d+$/, ''))) return MODEL_PRICING[key];
  }
  // Fallback: match by family
  if (model.includes('opus'))   return MODEL_PRICING['claude-opus-4-6'];
  if (model.includes('haiku'))  return MODEL_PRICING['claude-haiku-4-5'];
  return MODEL_PRICING['claude-sonnet-4-6'];
}

// ── Extract token stats from a Claude Code session JSONL ──────────────────
function extractSessionStats(sessionId, projectPath) {
  try {
    const dirName = (projectPath || '').replace(/^\//, '-').replace(/\//g, '-');
    const jsonlPath = path.join(os.homedir(), '.claude', 'projects', dirName, `${sessionId}.jsonl`);
    if (!fs.existsSync(jsonlPath)) return null;

    const content = fs.readFileSync(jsonlPath, 'utf-8');
    const lines = content.split('\n').filter(l => l.trim());

    let inputTokens = 0, outputTokens = 0, cacheWriteTokens = 0, cacheReadTokens = 0;
    let messageCount = 0, toolUseCount = 0;
    let model = null;

    for (const line of lines) {
      let d;
      try { d = JSON.parse(line); } catch { continue; }

      if (d.type === 'assistant') {
        messageCount++;
        const msg = d.message || {};

        // Extract model (use last seen)
        if (msg.model) model = msg.model;

        // Extract usage
        const u = msg.usage;
        if (u) {
          inputTokens       += u.input_tokens || 0;
          outputTokens      += u.output_tokens || 0;
          cacheWriteTokens  += u.cache_creation_input_tokens || 0;
          cacheReadTokens   += u.cache_read_input_tokens || 0;
        }

        // Count tool_use blocks in content
        const content = msg.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === 'tool_use') toolUseCount++;
          }
        }
      }
    }

    const totalTokens = inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens;
    const pricing = getPricing(model);
    const estimatedCost =
      (inputTokens      / 1_000_000) * pricing.input +
      (outputTokens     / 1_000_000) * pricing.output +
      (cacheWriteTokens / 1_000_000) * pricing.cache_write +
      (cacheReadTokens  / 1_000_000) * pricing.cache_read;

    return {
      model,
      inputTokens,
      outputTokens,
      cacheWriteTokens,
      cacheReadTokens,
      totalTokens,
      estimatedCost: Math.round(estimatedCost * 10000) / 10000,
      messageCount,
      toolUseCount,
    };
  } catch {
    return null;
  }
}

// ── Extract learnings from a Claude Code session JSONL ──────────────────────
// ── Extract full transcript summary from a Claude Code session JSONL ───────
// Returns { userPrompts, filesModified, toolCounts, bashCommands, errors,
//           assistantSummaries, model, sessionDate }
// Reads ALL lines — this is the real content extraction.
function extractTranscript(sessionId, projectPath) {
  try {
    const dirName = (projectPath || '').replace(/^\//, '-').replace(/\//g, '-');
    const jsonlPath = path.join(os.homedir(), '.claude', 'projects', dirName, `${sessionId}.jsonl`);
    if (!fs.existsSync(jsonlPath)) return null;

    const content = fs.readFileSync(jsonlPath, 'utf-8');
    const lines = content.split('\n').filter(l => l.trim());

    const toolCounts = {};
    const filesModified = new Set();
    const bashCommands = [];
    const errors = [];
    const conversation = []; // { role: 'user'|'assistant', text }
    let model = null;
    let sessionDate = null;
    let lastUserText = null;

    for (const line of lines) {
      let d;
      try { d = JSON.parse(line); } catch { continue; }

      if (!sessionDate && d.timestamp) sessionDate = d.timestamp;

      if (d.type === 'assistant') {
        const msg = d.message || {};
        if (msg.model) model = msg.model;
        const blocks = msg.content;
        if (Array.isArray(blocks)) {
          // Collect all text from this assistant turn
          const textParts = [];
          for (const b of blocks) {
            if (b.type === 'tool_use') {
              const name = b.name || '?';
              toolCounts[name] = (toolCounts[name] || 0) + 1;
              const inp = b.input || {};
              if ((name === 'Edit' || name === 'Write') && inp.file_path) {
                filesModified.add(inp.file_path);
              }
              if (name === 'Bash' && inp.command) {
                bashCommands.push(inp.command.slice(0, 150));
              }
            }
            if (b.type === 'text' && b.text && b.text.length > 10) {
              if (!b.text.startsWith('<') && !b.text.startsWith('{')) {
                textParts.push(b.text);
              }
            }
          }
          // Combine assistant text for this turn
          const fullText = textParts.join('\n').trim();
          if (fullText.length > 20) {
            conversation.push({ role: 'assistant', text: fullText.slice(0, 800) });
          }
        }
      } else if (d.type === 'user') {
        const msg = d.message || {};
        const c = msg.content;
        // Skip Claude Code's internal auto-summarization prompts — they're
        // injected as user-role messages but are NOT real user input. They
        // poison the harvest output with placeholder text and meta-prompts.
        const isSyntheticPrompt = (t) => (
          t.startsWith('Context: This summary will be shown') ||
          t.startsWith('Please write a concise summary') ||
          t.startsWith('<command-name>') ||
          t.startsWith('<local-command-stdout>') ||
          t.startsWith('Caveat: The messages below') ||
          t.includes('summary will be shown in a list to help users')
        );
        let userText = '';
        if (typeof c === 'string' && c.length > 5 && !isSyntheticPrompt(c)) {
          userText = c;
        } else if (Array.isArray(c)) {
          for (const b of c) {
            if (b.type === 'text' && b.text && b.text.length > 5
                && !b.text.startsWith('{')
                && !b.text.startsWith('<tool_use')
                && !b.text.startsWith('<system-reminder')
                && !isSyntheticPrompt(b.text)) {
              userText = b.text;
              break;
            }
            if (b.type === 'tool_result' && b.is_error) {
              const errContent = Array.isArray(b.content)
                ? b.content.filter(x => x.type === 'text').map(x => x.text).join(' ')
                : (typeof b.content === 'string' ? b.content : '');
              if (errContent && !errContent.includes('Cancelled: parallel tool call')) {
                errors.push(errContent.slice(0, 200));
              }
            }
          }
        }
        if (userText.length > 10
            && !userText.startsWith('[Request interrupted')
            && !userText.startsWith('<ide_opened_file>')
            && !isSyntheticPrompt(userText)) {
          conversation.push({ role: 'user', text: userText.slice(0, 400) });
        }
      }
    }

    return {
      conversation, // full conversation turns: user + assistant paired
      userPrompts: conversation.filter(c => c.role === 'user').map(c => c.text),
      filesModified: [...filesModified],
      toolCounts,
      bashCommands,
      errors: [...new Set(errors)],
      model,
      sessionDate,
    };
  } catch {
    return null;
  }
}

// Legacy wrapper — still called by harvest endpoints
function extractLearnings(sessionId, projectPath) {
  return []; // learnings now come from consolidateLearnings reading session notes
}

// ── Write a learning note to the vault ──────────────────────────────────────
function writeLearningNote(learning) {
  const learningsDir = path.join(BRAIN_HOME, 'learnings');
  if (!fs.existsSync(learningsDir)) fs.mkdirSync(learningsDir, { recursive: true });

  // Sanitize topic for filename
  const safeTopic = (learning.topic || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  const mdPath = path.join(learningsDir, `${safeTopic}.md`);
  const now = new Date().toISOString();
  const tags = (learning.tags || []).join(', ');

  if (fs.existsSync(mdPath)) {
    // Append new content with separator
    const appendBlock = [
      '',
      '---',
      '',
      `<!-- updated: ${now} -->`,
      '',
      learning.content,
      '',
    ].join('\n');
    fs.appendFileSync(mdPath, appendBlock);

    // Update the 'updated' field in frontmatter
    try {
      const existing = fs.readFileSync(mdPath, 'utf-8');
      const updated = existing.replace(/^(updated: ).*$/m, `$1${now}`);
      if (updated !== existing) fs.writeFileSync(mdPath, updated);
    } catch {}
  } else {
    const note = [
      '---',
      `created: ${now}`,
      `updated: ${now}`,
      `tags: [${tags}]`,
      '---',
      '',
      learning.content,
      '',
    ].join('\n');
    fs.writeFileSync(mdPath, note);
  }

  return mdPath;
}

// ── Consolidate all learnings into GLOBAL.md ──────────────────────────────
// Single file Claude reads. No duplicates — just unique learnings.
function consolidateLearnings() {
  const learningsDir = path.join(BRAIN_HOME, 'learnings');
  if (!fs.existsSync(learningsDir)) return;

  const MAX_PER_PROJECT = 10;
  const MAX_TOTAL = 80;
  const now = new Date();
  const nowMs = now.getTime();

  // ── Stage 1: Read individual learning files (hand-written via `learn` MCP tool) ──
  const files = fs.readdirSync(learningsDir)
    .filter(f => f.endsWith('.md') && f !== 'GLOBAL.md' && f !== '.gitkeep' && !f.startsWith('errors_'))
    .sort();

  const seen = new Set();
  // { project: string, title: string, content: string, date: string, score: number, source: 'file'|'session' }
  const allEntries = [];

  for (const file of files) {
    try {
      const content = fs.readFileSync(path.join(learningsDir, file), 'utf-8');
      const stripped = content.replace(/^---\n[\s\S]*?\n---\n*/, '').trim();
      if (!stripped) continue;

      // Extract title
      const titleMatch = stripped.match(/^#+ (.+)/m);
      const title = titleMatch ? titleMatch[1].trim() : file.replace('.md', '');
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      // Try to detect project from filename or content
      const projFromFile = file.replace('.md', '').replace(/[-_]learnings?$/, '');
      allEntries.push({
        project: projFromFile,
        title,
        content: stripped,
        date: '',
        score: 10, // hand-written learnings get a base bonus
        source: 'file',
      });
    } catch {}
  }

  // ── Stage 2: Extract distilled knowledge from session notes ──
  const sessionsDir = path.join(BRAIN_HOME, 'sessions');
  try {
    const sessionFiles = fs.readdirSync(sessionsDir)
      .filter(f => f.endsWith('.md'))
      .sort().reverse().slice(0, 50);

    for (const sf of sessionFiles) {
      const content = fs.readFileSync(path.join(sessionsDir, sf), 'utf-8');
      const projectMatch = sf.match(/^\d{4}-\d{2}-\d{2}_(.+?)_[a-f0-9]+\.md$/);
      const project = projectMatch ? projectMatch[1] : 'unknown';
      const dateMatch = sf.match(/^(\d{4}-\d{2}-\d{2})/);
      const date = dateMatch ? dateMatch[1] : '';

      // Extract "learned" items from session log — these are already distilled
      const learnedMatch = content.match(/## (?:What Was Learned|Learned|Key Learnings)\n([\s\S]*?)(?=\n## |\n$)/);
      if (learnedMatch) {
        const items = learnedMatch[1].trim().split(/\n/).filter(l => l.startsWith('- '));
        for (const item of items) {
          const text = item.replace(/^- /, '').trim();
          if (text.length < 20) continue;
          const key = `learned:${text.slice(0, 60).toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          allEntries.push({ project, title: text.slice(0, 80), content: text, date, score: 6, source: 'session' });
        }
      }

      // Extract errors WITH resolution only
      const errMatch = content.match(/## Errors Encountered\n([\s\S]*?)(?=\n## |\n$)/);
      if (errMatch) {
        const errors = errMatch[1].trim();
        if (!errors || errors.length < 40) continue;
        // Must have a fix/resolution to be worth keeping
        if (!/fix|resolv|solution|workaround|the issue|the problem|root cause|changed|updated/i.test(errors)) continue;
        // Skip transient noise
        const noisePatterns = [
          /ENOENT/i, /EISDIR/i, /EACCES/i, /EPERM/i, /exceeds maximum.*tokens/i,
          /Exit code \d+/i, /not a git repository/i, /Connection refused/i,
          /No such file or directory/i, /Permission denied/i, /Cannot read propert/i,
          /npm ERR!/i, /command not found/i, /tool_use_error/i, /user doesn't want/i,
        ];
        if (noisePatterns.some(p => p.test(errors))) continue;
        const key = `error:${project}:${errors.slice(0, 60).toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // Distill: first 300 chars, must contain the fix
        allEntries.push({ project, title: `Error fix`, content: errors.slice(0, 300), date, score: 4, source: 'session' });
      }

      // Extract Claude responses — MUCH stricter: only keep distilled rules/fixes, not conversational responses
      const convoMatch = content.match(/## Conversation\n([\s\S]*?)(?=\n## |\n$)/);
      if (convoMatch) {
        const convoText = convoMatch[1];
        const claudeResponses = convoText.match(/\*\*Claude\*\*: .{100,}/g) || [];
        for (const resp of claudeResponses) {
          const text = resp.replace('**Claude**: ', '').trim();
          if (text.length < 150 || text.length > 800) continue;

          // HARD REJECT — conversational noise (these are never learnings)
          if (/^(Let me|Now |I'll |I need |OK|Looking|Checking|Got it|Found|Done|Good|Ready|Alright|Here's (what|my)|Both|Files|The code|Not sure|Could you|3 agents|All \d|Commit|Pushed|Pulled|Fixed\.|Working|Launching|Standby|Neither|Remote is|Plan)/i.test(text)) continue;
          if (/shall I|want me to|should I|ready to proceed|I've (got|read|set)/i.test(text)) continue;
          if (/^\*\*VantaBrain/i.test(text)) continue;

          // MUST have at least 2 of these knowledge markers
          let markers = 0;
          if (/```/.test(text)) markers++;                                    // code block
          if (/\b(the fix|root cause|the issue|the problem)\b/i.test(text)) markers++;  // diagnosis
          if (/\b(must|always|never|requires?|instead of)\b/i.test(text)) markers++;    // rule
          if (/\b(workaround|gotcha|caveat|pitfall)\b/i.test(text)) markers++;          // hard-won
          if (/\|.*\|.*\|/.test(text)) markers++;                            // table
          if (/\b(v\d+\.\d+|CVE-)\b/i.test(text)) markers++;               // version-specific

          if (markers < 2) continue;

          const key = `convo:${text.slice(0, 80).toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);

          // Distill: extract the core finding, not the full conversational response
          let distilled = text;
          // If it starts with "The issue is" / "The problem is" / "Here's what was happening", keep that
          const diagMatch = text.match(/((?:The (?:issue|problem|fix|root cause) (?:is|was)|Here's what was (?:wrong|happening))[\s\S]{50,})/i);
          if (diagMatch) distilled = diagMatch[1];
          distilled = distilled.slice(0, 400);

          allEntries.push({ project, title: distilled.slice(0, 80), content: distilled, date, score: 3, source: 'session' });
        }
      }
    }
  } catch {}

  // ── Stage 3: Score, organize by project, cap ──
  for (const entry of allEntries) {
    let s = entry.score;

    // Content quality bonuses
    if (/```/.test(entry.content)) s += 3;
    if (/\b(workaround|gotcha|caveat|pitfall)\b/i.test(entry.content)) s += 4;
    if (/\b(root cause|the fix)\b/i.test(entry.content)) s += 2;
    if (/\|.*\|.*\|/.test(entry.content)) s += 2;
    if (entry.content.length > 200 && entry.content.length < 500) s += 1; // sweet spot

    // Age penalty
    if (entry.date) {
      const ageDays = (nowMs - new Date(entry.date).getTime()) / 86400000;
      if (ageDays > 90) s -= 4;
      else if (ageDays > 60) s -= 2;
      else if (ageDays < 7) s += 2;
    }

    entry.score = s;
  }

  // Group by project
  const byProject = {};
  for (const entry of allEntries) {
    const proj = entry.project || 'general';
    if (!byProject[proj]) byProject[proj] = [];
    byProject[proj].push(entry);
  }

  // Sort within each project by score, cap per project
  for (const proj of Object.keys(byProject)) {
    byProject[proj].sort((a, b) => b.score - a.score);
    byProject[proj] = byProject[proj].slice(0, MAX_PER_PROJECT);
  }

  // Sort projects by their best entry score (most valuable projects first)
  const sortedProjects = Object.keys(byProject).sort((a, b) => {
    const scoreA = byProject[a][0]?.score || 0;
    const scoreB = byProject[b][0]?.score || 0;
    return scoreB - scoreA;
  });

  // Build GLOBAL.md — organized by project
  let totalCount = 0;
  const lines = [
    '---',
    `updated: ${now.toISOString()}`,
    'tags: [learnings, global]',
    '---',
    '',
    '# Global Learnings',
    '',
  ];

  for (const proj of sortedProjects) {
    const entries = byProject[proj];
    if (totalCount >= MAX_TOTAL) break;
    const remaining = MAX_TOTAL - totalCount;
    const toInclude = entries.slice(0, remaining);

    lines.push(`## ${proj}`);
    lines.push('');

    for (const entry of toInclude) {
      const dateTag = entry.date ? ` *(${entry.date})*` : '';
      // Use the content directly if it starts with a heading, otherwise wrap it
      if (/^#/.test(entry.content)) {
        lines.push(entry.content);
      } else {
        lines.push(`- ${entry.content.replace(/\n/g, '\n  ')}${dateTag}`);
      }
      lines.push('');
      totalCount++;
    }

    lines.push('---');
    lines.push('');
  }

  // Summary line after frontmatter
  const summaryLine = `> ${totalCount} learnings across ${sortedProjects.length} projects (updated ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })})`;
  lines.splice(7, 0, summaryLine, '');

  fs.writeFileSync(path.join(learningsDir, 'GLOBAL.md'), lines.join('\n'));
}

// ── Auto-generate project notes from session data ─────────────────────────
// Only creates notes for projects that don't already have a hand-written one.
// Hand-written notes (from `remember` MCP tool) are never overwritten.
function consolidateProjects() {
  const projectsDir = path.join(BRAIN_HOME, 'projects');
  if (!fs.existsSync(projectsDir)) fs.mkdirSync(projectsDir, { recursive: true });

  const registry = readJSON(SESSION_REGISTRY, []);
  if (!registry.length) return;

  // Group sessions by project
  const byProject = {};
  for (const s of registry) {
    const name = s.project || 'unknown';
    if (!byProject[name]) byProject[name] = [];
    byProject[name].push(s);
  }

  const WORK_KEYWORDS = (process.env.VB_WORK_KEYWORDS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const now = new Date();

  for (const [name, sessions] of Object.entries(byProject)) {
    if (name === 'unknown' || name.length < 2 || name === 'Downloads' || /^\d+-?$/.test(name)) continue;
    const mdPath = path.join(projectsDir, `${name}.md`);

    // Never overwrite hand-written notes
    if (fs.existsSync(mdPath)) {
      const existing = fs.readFileSync(mdPath, 'utf-8');
      if (!existing.includes('auto-generated')) continue; // hand-written, skip
    }

    // Sort sessions by date
    sessions.sort((a, b) => (b.modified || b.created || '').localeCompare(a.modified || a.created || ''));

    const isWork = WORK_KEYWORDS.some(k => name.toLowerCase().includes(k));
    const totalSessions = sessions.length;
    const firstSeen = sessions[sessions.length - 1]?.created || '?';
    const lastActive = sessions[0]?.modified || sessions[0]?.created || '?';
    const branches = [...new Set(sessions.map(s => s.branch).filter(Boolean))].slice(0, 5);
    const hosts = [...new Set(sessions.map(s => s.source || s.machine || 'local').filter(Boolean))];
    const prompts = sessions.map(s => s.prompt).filter(Boolean).slice(0, 3);

    const lines = [
      '---',
      `created: ${firstSeen}`,
      `updated: ${now.toISOString()}`,
      `tags: [project, auto-generated${isWork ? ', work' : ''}]`,
      '---',
      '',
      `# ${name}`,
      '',
      `- **Type**: ${isWork ? 'Work' : 'Personal'}`,
      `- **Sessions**: ${totalSessions}`,
      `- **First seen**: ${firstSeen.slice(0, 10)}`,
      `- **Last active**: ${lastActive.slice(0, 10)}`,
      branches.length ? `- **Branches**: ${branches.join(', ')}` : null,
      hosts.length > 1 ? `- **Hosts**: ${hosts.join(', ')}` : null,
      '',
    ];

    // Read session notes for real project knowledge
    const sessionsDir = path.join(BRAIN_HOME, 'sessions');
    const allFiles = new Set();
    const allErrors = [];
    const keyConversations = [];
    const userRequests = [];

    try {
      const sessionMds = fs.readdirSync(sessionsDir)
        .filter(f => f.includes(`_${name}_`) && f.endsWith('.md'))
        .sort().reverse().slice(0, 10);

      for (const sf of sessionMds) {
        const content = fs.readFileSync(path.join(sessionsDir, sf), 'utf-8');

        // Collect files changed
        const filesMatch = content.match(/## Files Changed\n([\s\S]*?)(?=\n##|\n$)/);
        if (filesMatch) {
          const fileLines = filesMatch[1].match(/- `(.+?)`/g) || [];
          for (const fl of fileLines) allFiles.add(fl.replace(/^- `|`$/g, ''));
        }

        // Collect errors
        const errMatch = content.match(/## Errors Encountered\n([\s\S]*?)(?=\n##|\n$)/);
        if (errMatch) allErrors.push(errMatch[1].trim());

        // Collect key Claude explanations from conversation
        const convoMatch = content.match(/## Conversation\n([\s\S]*?)(?=\n## |\n$)/);
        if (convoMatch) {
          const turns = convoMatch[1];
          const userTurns = turns.match(/\*\*User\*\*: .{20,}/g) || [];
          const claudeTurns = turns.match(/\*\*Claude\*\*: .{100,}/g) || [];

          for (const u of userTurns.slice(0, 3)) {
            const utext = u.replace('**User**: ', '');
            // Skip system noise (XML tags, command results, etc)
            if (utext.startsWith('<') || utext.startsWith('[') || /^\s*$/.test(utext)) continue;
            userRequests.push(utext.slice(0, 150));
          }
          for (const c of claudeTurns) {
            const text = c.replace('**Claude**: ', '').trim();
            // Skip procedural responses — keep explanations and decisions
            if (/^(Let me|Now let me|Good[.,\s]|Done[.,\s]|I'll|I need|OK[.,\s]|Looking|Checking|Now I|Got it|Found it|Pulled|Pushed|Committed)/i.test(text)) continue;
            if (text.length < 100) continue;
            keyConversations.push(text.slice(0, 400));
          }
        }
      }
    } catch {}

    // What was worked on (user requests)
    const uniqueRequests = [...new Set(userRequests)].slice(0, 5);
    if (uniqueRequests.length > 0) {
      lines.push('## What Was Worked On', '');
      for (const r of uniqueRequests) lines.push(`- ${r.replace(/\n/g, ' ')}`);
      lines.push('');
    }

    // Key knowledge from Claude's responses
    const uniqueKnowledge = [...new Set(keyConversations)].slice(0, 5);
    if (uniqueKnowledge.length > 0) {
      lines.push('## Key Knowledge', '');
      for (const k of uniqueKnowledge) lines.push(`> ${k.replace(/\n/g, ' ')}`, '');
    }

    // Files touched across sessions
    if (allFiles.size > 0) {
      lines.push('## Key Files', '');
      for (const f of [...allFiles].slice(0, 15)) lines.push(`- \`${f}\``);
      lines.push('');
    }

    // Errors encountered
    if (allErrors.length > 0) {
      lines.push('## Known Issues', '');
      for (const e of allErrors.slice(0, 3)) lines.push(e);
      lines.push('');
    }

    // Link to session notes
    const sessionRefs = sessions.slice(0, 5).map(s => {
      const d = (s.created || '').slice(0, 10);
      const shortId = s.id ? s.id.slice(0, 8) : '';
      return `- [[sessions/${d}_${name}_${shortId}]]`;
    });
    lines.push('## Sessions', '', ...sessionRefs, '');

    const content = lines.filter(l => l !== null).join('\n') + '\n';
    fs.writeFileSync(mdPath, content);
  }
}

// ── Claude Code session scanner ────────────────────────────────────────────
// Decode Claude's encoded dir name back to a real filesystem path.
// Claude Code names per-project session directories by replacing `/` in the
// project path with `-`. Project-name segments containing literal `-` make
// this ambiguous, so we walk greedily: try joining with `-` first, fall back
// to splitting on `/` when the longer form does not point to a real dir.
function decodeDirName(dirName) {
  if (!dirName.startsWith('-')) return dirName;
  const segments = dirName.slice(1).split('-'); // remove leading -
  let current = '';
  const parts = [];
  for (let i = 0; i < segments.length; i++) {
    const tryJoin = current ? current + '-' + segments[i] : segments[i];
    const trySlash = current ? '/' + current : '';
    // If joining with hyphen creates a valid path segment (directory exists), keep joining
    if (current && fs.existsSync('/' + parts.concat([tryJoin]).join('/'))) {
      current = tryJoin;
    } else if (current && fs.existsSync('/' + parts.concat([current]).join('/'))) {
      // Current segment is a valid dir, start new segment
      parts.push(current);
      current = segments[i];
    } else if (current) {
      // Neither works as a dir — keep joining with hyphen (might be final component)
      current = tryJoin;
    } else {
      current = segments[i];
    }
  }
  if (current) parts.push(current);
  const result = '/' + parts.join('/');
  return result;
}

function scanClaudeSessions() {
  const claudeProjects = path.join(os.homedir(), '.claude', 'projects');
  const sessions = [];
  let dirs;
  try { dirs = fs.readdirSync(claudeProjects); } catch { return sessions; }

  for (const dirName of dirs) {
    const projDir = path.join(claudeProjects, dirName);
    if (!fs.statSync(projDir).isDirectory()) continue;

    // Decode project path from dir name (see decodeDirName above).
    const decodedPath = decodeDirName(dirName);
    let projectName = path.basename(decodedPath);
    // If decoded to home dir, the "project" is just the username — skip or use a better name
    if (decodedPath === os.homedir() || projectName === os.userInfo().username) {
      projectName = '_home'; // placeholder, will be overridden by firstPrompt topic if available
    }

    // Method 1: sessions-index.json (has rich metadata)
    const indexPath = path.join(projDir, 'sessions-index.json');
    const indexed = new Set();
    if (fs.existsSync(indexPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
        for (const entry of data.entries || []) {
          indexed.add(entry.sessionId);
          let fileSize = 0;
          try {
            const jp = path.join(projDir, `${entry.sessionId}.jsonl`);
            fileSize = fs.statSync(jp).size;
          } catch {}
          sessions.push({
            id: entry.sessionId,
            project: path.basename(data.originalPath || projectName),
            projectPath: data.originalPath || decodedPath,
            prompt: (entry.firstPrompt || '').slice(0, 100),
            messages: entry.messageCount || 0,
            created: entry.created || null,
            modified: entry.modified || null,
            branch: entry.gitBranch || '',
            status: 'completed',
            machine: os.hostname(),
            source: 'claude',
            fileSize,
          });
        }
      } catch {}
    }

    // Method 2: scan JSONL files not covered by index
    try {
      for (const f of fs.readdirSync(projDir)) {
        if (!f.endsWith('.jsonl')) continue;
        const sid = f.replace('.jsonl', '');
        if (indexed.has(sid)) continue;
        // Skip Claude Code sub-session JSONL artifacts (agent-*, summary-*)
        // and any session whose first user message is an auto-summary prompt
        if (f.startsWith('agent-') || f.startsWith('summary-')) continue;
        try {
          const stat = fs.statSync(path.join(projDir, f));
          // Quick scan first few lines for first user message
          let prompt = '', msgCount = 0, isSynthetic = false;
          const content = fs.readFileSync(path.join(projDir, f), 'utf-8');
          const lines = content.split('\n');
          for (const line of lines) {
            if (!line.trim()) continue;
            msgCount++;
            if (msgCount > 200) break;
            if (!prompt) {
              try {
                const d = JSON.parse(line);
                if (d.type === 'user') {
                  const msg = d.message || {};
                  let text = '';
                  if (typeof msg.content === 'string') {
                    text = msg.content;
                  } else if (Array.isArray(msg.content)) {
                    const t = msg.content.find(c => c && c.type === 'text');
                    if (t) text = t.text || '';
                  }
                  // Skip synthetic sessions: Claude Code's auto-summarization
                  // creates sub-sessions whose first user message IS the
                  // summarization prompt, not real user input.
                  if (text.startsWith('Context: This summary will be shown')
                      || text.includes('summary will be shown in a list to help users')
                      || text.startsWith('Please write a concise summary')
                      || text.startsWith('Caveat: The messages below')) {
                    isSynthetic = true;
                    break;
                  }
                  if (text && text.length > 5
                      && !text.startsWith('<')
                      && !text.startsWith('{')) {
                    prompt = text.slice(0, 100);
                  }
                }
              } catch {}
            }
          }
          if (isSynthetic) continue;
          sessions.push({
            id: sid,
            project: projectName,
            projectPath: decodedPath,
            prompt,
            messages: msgCount,
            created: stat.birthtime.toISOString(),
            modified: stat.mtime.toISOString(),
            branch: '',
            status: 'completed',
            machine: os.hostname(),
            source: 'claude',
            fileSize: stat.size,
          });
        } catch {}
      }
    } catch {}
  }

  sessions.sort((a, b) => (b.modified || '').localeCompare(a.modified || ''));
  return sessions;
}

// GET /api/status — full dashboard
api.get('/status', async (c) => {
  const live = readJSON(LIVE_STATE, { running: false });
  // Merge VantaBrain sessions + Claude Code sessions
  const brainSessions = readJSON(SESSION_REGISTRY, []);
  const claudeSessions = scanClaudeSessions();
  // VantaBrain session logs from markdown
  const sessionsDir = path.join(BRAIN_HOME, 'sessions');
  let mdSessions = [];
  try {
    mdSessions = fs.readdirSync(sessionsDir)
      .filter(f => f.endsWith('.md'))
      .sort().reverse().slice(0, 30)
      .map(f => {
        const match = f.match(/^(\d{4}-\d{2}-\d{2})_(.+)\.md$/);
        const stat = (() => { try { return fs.statSync(path.join(sessionsDir, f)); } catch { return null; } })();
        // Extract machine from session note content
        let machine = os.hostname();
        try {
          const head = fs.readFileSync(path.join(sessionsDir, f), 'utf-8').slice(0, 500);
          const machineMatch = head.match(/\*\*Machine\*\*:\s*(.+)/);
          if (machineMatch) machine = machineMatch[1].trim();
        } catch {}
        return {
          id: f.replace('.md', ''),
          project: match ? match[2] : f.replace('.md', ''),
          machine,
          status: 'completed',
          started: match ? match[1] + 'T00:00:00Z' : null,
          ended: stat ? stat.mtime.toISOString() : null,
          source: 'brain',
        };
      });
  } catch {}
  // Merge: brain registry > brain md > claude, dedup by id
  const seen = new Set();
  const sessions = [];
  for (const s of [...brainSessions, ...mdSessions, ...claudeSessions]) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    sessions.push(s);
  }
  sessions.sort((a, b) => ((b.modified || b.ended || b.started || '').localeCompare(a.modified || a.ended || a.started || '')));

  const inventory = readMergedInventory();
  const gitResult = run('git', ['-C', BRAIN_HOME, 'status', '--porcelain']);
  const gitLines = gitResult.ok ? gitResult.stdout.trim().split('\n').filter(Boolean) : [];
  const uncommitted = gitLines.length;
  const gitFiles = gitLines.map(line => {
    // git status --porcelain v1: "XY filename"
    // XY is 2 chars at positions 0-1, then a space separator, then the path.
    // EXCEPT when Y is space (e.g. "M " for staged-only), the format is "X filename" (no separator).
    // Safe approach: find the first non-space char after skipping status chars.
    const xy0 = line[0], xy1 = line[1];
    let file;
    if (line[2] === ' ') {
      // Standard: "XY filename" — e.g. "?? web/" or " M cli/..."
      file = line.slice(3);
    } else {
      // No separator: "X filename" — e.g. "M bin/vantabrain" (Y was space, merged with separator)
      file = line.slice(2);
    }
    const statusMap = { 'M': 'modified', 'A': 'added', 'D': 'deleted', '?': 'untracked', 'R': 'renamed', 'C': 'copied', 'U': 'conflict' };
    const key = xy1 === '?' ? '?' : (xy1 !== ' ' ? xy1 : xy0);
    return { file, status: statusMap[key] || (xy0 + xy1).trim(), raw: xy0 + xy1 };
  });
  // Branch + last commit
  const branchResult = run('git', ['-C', BRAIN_HOME, 'branch', '--show-current']);
  const branch = branchResult.ok ? branchResult.stdout.trim() : null;
  const logResult = run('git', ['-C', BRAIN_HOME, 'log', '-1', '--format=%h %s (%ar)']);
  const lastCommit = logResult.ok ? logResult.stdout.trim() : null;

  const modeFile = path.join(BRAIN_HOME, '.live/mode');
  const modeOn = fs.existsSync(modeFile);

  // Read fleet from Postgres (primary) with JSON fallback
  let fleetData = null;
  try {
    const dbProjects = await getAllProjects();
    const dbRemoteHosts = await getRemoteHosts();
    if (dbProjects.length > 0 || dbRemoteHosts.length > 0) {
      fleetData = {
        local: dbProjects.map(p => ({
          name: p.name, path: p.path, machine: p.machine_id,
          is_git: p.is_git, git_remote: p.git_remote, git_org: p.git_org, git_repo: p.git_repo,
          description: p.description, has_claude_md: p.has_claude_md, claude_md_current: p.claude_md_current,
          has_hook: p.has_hook, has_settings: p.has_settings, has_local_settings: p.has_local_settings,
          has_agents: p.has_agents, last_scanned: p.last_scanned,
        })),
        remote: dbRemoteHosts.map(r => ({
          host: r.host, hostname: r.hostname, user: r.username,
          reachable: r.reachable, claude_bin: r.claude_bin,
          has_brain_mcp: r.has_brain_mcp, has_central_claude: r.has_central_claude,
          project_count: r.project_count,
        })),
        machine: LOCAL_MACHINE,
      };
    }
  } catch (e) { console.error('[db] fleet read error:', e.message); }

  // Fallback to JSON inventory if DB is empty
  if (!fleetData) {
    const inventory = readMergedInventory();
    fleetData = inventory ? {
      local: (inventory.local || []).map(p => ({ ...p, machine: p.machine || inventory.machine || os.hostname() })),
      remote: inventory.remote || [],
      machine: inventory.machine || os.hostname(),
    } : { local: [], remote: [], machine: LOCAL_MACHINE };
  }

  // Read sessions from Postgres (primary) with JSON fallback
  let sessionList = sessions; // from existing JSON-based scan above
  try {
    const dbSessions = await getAllSessions(500);
    if (dbSessions.length > 0) {
      sessionList = dbSessions.map(s => ({
        id: s.id, project: s.project, projectPath: s.project_path,
        machine: s.machine_id, started: s.started, ended: s.ended,
        created: s.started, modified: s.ended,
        status: s.status, source: s.source, messages: s.messages,
        model: s.model, branch: s.branch, prompt: s.prompt,
        fileSize: s.file_size, hasVaultNote: s.has_vault_note,
      }));
    }
  } catch (e) { console.error('[db] session read error:', e.message); }

  return c.json({
    mode: modeOn,
    localMachine: LOCAL_MACHINE,
    daemon: live,
    git: { uncommitted, clean: uncommitted === 0, files: gitFiles, branch, lastCommit },
    sessions: {
      active: sessionList.filter(s => s.status === 'active').length,
      stale: sessionList.filter(s => s.status === 'stale').length,
      completed: sessionList.filter(s => s.status === 'completed').length,
      list: sessionList,
    },
    fleet: fleetData,
  });
});

// POST /api/mode/on — activate VantaBrain mode (auto-sync + daemon + web)
api.post('/mode/on', async (c) => {
  const modeFile = path.join(BRAIN_HOME, '.live/mode');
  const liveDir = path.dirname(modeFile);
  if (!fs.existsSync(liveDir)) fs.mkdirSync(liveDir, { recursive: true });
  fs.writeFileSync(modeFile, JSON.stringify({ activated: new Date().toISOString(), host: os.hostname() }));

  // Start daemon if not running
  const liveState = readJSON(LIVE_STATE, { running: false });
  if (!liveState.running) {
    const live = path.join(BRAIN_HOME, 'bin', 'brain-live');
    run('bash', [live, 'start']);
  }

  updateStatusNote();
  consolidateLearnings();
  consolidateProjects();
  return c.json({ ok: true, mode: true });
});

// POST /api/mode/off — deactivate VantaBrain mode
api.post('/mode/off', async (c) => {
  const modeFile = path.join(BRAIN_HOME, '.live/mode');
  try { fs.unlinkSync(modeFile); } catch {}

  // Stop daemon
  const live = path.join(BRAIN_HOME, 'bin', 'brain-live');
  run('bash', [live, 'stop']);

  updateStatusNote();
  return c.json({ ok: true, mode: false });
});

// GET /api/mode — check mode status
api.get('/mode', (c) => {
  const modeFile = path.join(BRAIN_HOME, '.live/mode');
  const modeOn = fs.existsSync(modeFile);
  let modeData = {};
  if (modeOn) { try { modeData = JSON.parse(fs.readFileSync(modeFile, 'utf-8')); } catch {} }
  return c.json({ mode: modeOn, ...modeData });
});

// GET /api/fleet — fleet inventory
api.get('/fleet', (c) => {
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  return c.json(inv);
});

// POST /api/fleet/scan — run fleet scan
api.post('/fleet/scan', async (c) => {
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  // Preserve existing remote data before local scan
  const before = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const result = run(fleet, ['scan', '--local'], { timeout: 120000 });
  if (!result.ok) return c.json({ error: result.stderr }, 500);
  // Restore remote hosts if scan nuked them
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  if ((!inv.remote || inv.remote.length === 0) && before.remote && before.remote.length > 0) {
    inv.remote = before.remote;
    fs.writeFileSync(INVENTORY_PATH, JSON.stringify(inv, null, 2));
  }
  // Sync scan results to Postgres
  try {
    for (const p of (inv.local || [])) {
      await upsertProject({ ...p, machine: inv.machine || LOCAL_MACHINE });
    }
    await logSync('scan', `Scanned ${(inv.local || []).length} local projects`);
  } catch (e) { console.error('[db] scan sync error:', e.message); }
  return c.json(inv);
});

// POST /api/fleet/scan-remote — scan SSH hosts for Claude Code installs
api.post('/fleet/scan-remote', async (c) => {
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const before = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const result = run(fleet, ['scan', '--remote'], { timeout: 300000 });
  if (!result.ok) return c.json({ error: result.stderr }, 500);
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  if ((!inv.local || inv.local.length === 0) && before.local && before.local.length > 0) {
    inv.local = before.local;
    fs.writeFileSync(INVENTORY_PATH, JSON.stringify(inv, null, 2));
  }
  // Sync remote hosts to Postgres
  try {
    for (const r of (inv.remote || [])) {
      await sql`
        INSERT INTO remote_hosts (host, hostname, username, reachable, claude_bin,
          has_brain_mcp, has_central_claude, project_count, last_checked)
        VALUES (${r.host}, ${r.hostname || null}, ${r.user || null}, ${!!r.reachable},
          ${r.claude_bin || null}, ${!!r.has_brain_mcp}, ${!!r.has_central_claude},
          ${r.projects?.length || 0}, now())
        ON CONFLICT (host) DO UPDATE SET
          reachable = EXCLUDED.reachable, claude_bin = EXCLUDED.claude_bin,
          project_count = EXCLUDED.project_count, last_checked = now()
      `;
    }
    await logSync('scan-remote', `Scanned ${(inv.remote || []).length} remote hosts`);
  } catch (e) { console.error('[db] remote scan sync error:', e.message); }
  return c.json(inv);
});

// POST /api/fleet/enroll — enroll all
api.post('/fleet/enroll', async (c) => {
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const result = run(fleet, ['enroll', 'all', '--yes'], { timeout: 120000 });
  if (!result.ok) return c.json({ error: result.stderr }, 500);
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  // Sync to Postgres
  try {
    for (const p of (inv.local || [])) {
      await upsertProject({ ...p, machine: inv.machine || LOCAL_MACHINE });
    }
    await logSync('enroll', `Enrolled projects`);
  } catch (e) { console.error('[db] enroll sync error:', e.message); }
  return c.json({ ok: true, fleet: inv });
});

// POST /api/auto-sync — one button: scan → enroll → start sync
api.post('/auto-sync', async (c) => {
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const live = path.join(BRAIN_HOME, 'bin', 'brain-live');
  const steps = [];

  // Preserve remote data
  const before = readJSON(INVENTORY_PATH, { local: [], remote: [] });

  // Step 1: Scan local
  const scanResult = run(fleet, ['scan', '--local'], { timeout: 120000 });
  steps.push({ step: 'scan', ok: scanResult.ok, detail: scanResult.ok ? 'done' : scanResult.stderr });

  // Restore remote hosts
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  if ((!inv.remote || inv.remote.length === 0) && before.remote && before.remote.length > 0) {
    inv.remote = before.remote;
    fs.writeFileSync(INVENTORY_PATH, JSON.stringify(inv, null, 2));
  }

  // Step 2: Enroll all
  const enrollResult = run(fleet, ['enroll', 'all', '--yes'], { timeout: 120000 });
  steps.push({ step: 'enroll', ok: enrollResult.ok, detail: enrollResult.ok ? 'done' : enrollResult.stderr });

  // Step 3: Re-scan to update enrollment status
  const rescanResult = run(fleet, ['scan', '--local'], { timeout: 120000 });
  // Restore remote again
  const inv2 = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  if ((!inv2.remote || inv2.remote.length === 0) && before.remote && before.remote.length > 0) {
    inv2.remote = before.remote;
    fs.writeFileSync(INVENTORY_PATH, JSON.stringify(inv2, null, 2));
  }
  steps.push({ step: 'rescan', ok: rescanResult.ok, detail: rescanResult.ok ? 'done' : rescanResult.stderr });

  // Step 4: Harvest Claude Code sessions into brain vault (registry + markdown notes)
  let harvested = 0;
  try {
    const claudeSessions = scanClaudeSessions();
    const registry = readJSON(SESSION_REGISTRY, []);
    const existing = new Set(registry.map(s => s.id));
    let vaultNotes = 0;

    const sessionsDir = path.join(BRAIN_HOME, 'sessions');
    if (!fs.existsSync(sessionsDir)) fs.mkdirSync(sessionsDir, { recursive: true });

    for (const session of claudeSessions) {
      if (!existing.has(session.id)) {
        registry.push(session);
        existing.add(session.id);
        harvested++;

        // Skip empty/abandoned sessions — no point writing a vault note
        if ((session.messages || 0) <= 5) continue;

        // Write vault markdown note — one file per session, full transcript extraction
        try {
          const dateStr = (session.created || new Date().toISOString()).slice(0, 10);
          const shortId = session.id.slice(0, 8);
          const projName = session.project === '_home' ? 'home' : (session.project || 'unknown');
          const mdName = `${dateStr}_${projName}_${shortId}.md`;
          const mdPath = path.join(sessionsDir, mdName);

          if (fs.existsSync(mdPath)) { vaultNotes++; continue; }

          // Full stats + transcript extraction
          const stats = session.projectPath ? extractSessionStats(session.id, session.projectPath) : null;
          const transcript = session.projectPath ? extractTranscript(session.id, session.projectPath) : null;

          // Skip sessions with no real content — no files changed, no prompts, no tools
          const hasContent = transcript && (
            transcript.userPrompts.length > 0 ||
            transcript.filesModified.length > 0 ||
            (stats && stats.toolUseCount > 0)
          );
          if (!hasContent && (!stats || stats.toolUseCount === 0)) continue;

          const model = stats?.model || transcript?.model || 'unknown';
          const cost = stats ? `$${stats.estimatedCost.toFixed(4)}` : '?';

          const note = [
            '---',
            `created: ${session.created || ''}`,
            `updated: ${session.modified || ''}`,
            `tags: [session, ${projName}, claude-code, harvested]`,
            '---', '',
            `# Session: ${projName}`, '',
            `- **ID**: \`${session.id}\``,
            `- **Project**: ${projName}`,
            `- **Machine**: ${os.hostname()}`,
            session.branch ? `- **Branch**: ${session.branch}` : null,
            `- **Model**: ${model}`,
            `- **Messages**: ${session.messages || 0}`,
            stats ? `- **Tokens**: ${stats.inputTokens.toLocaleString()} in / ${stats.outputTokens.toLocaleString()} out` : null,
            stats?.cacheReadTokens ? `- **Cache**: ${stats.cacheWriteTokens.toLocaleString()} write / ${stats.cacheReadTokens.toLocaleString()} read` : null,
            stats ? `- **Tool uses**: ${stats.toolUseCount}` : null,
            stats ? `- **Est. cost**: ${cost}` : null,
            `- **Started**: ${session.created || '?'}`,
            `- **Ended**: ${session.modified || '?'}`, '',
          ];

          // Conversation — the actual back-and-forth (the knowledge)
          const convo = transcript?.conversation || [];
          if (convo.length > 0) {
            note.push('## Conversation', '');
            for (const turn of convo.slice(0, 30)) {
              const text = turn.text.replace(/\n/g, ' ').trim();
              if (turn.role === 'user') {
                note.push(`**User**: ${text}`, '');
              } else {
                note.push(`**Claude**: ${text}`, '');
              }
            }
          }

          // Files modified — what was built/changed
          const files = transcript?.filesModified || [];
          if (files.length > 0) {
            note.push('## Files Changed', '');
            const relFiles = files.slice(0, 20).map(f => {
              const rel = session.projectPath ? f.replace(session.projectPath + '/', '') : f;
              return `- \`${rel}\``;
            });
            note.push(...relFiles, '');
          }

          // Errors hit
          if (transcript?.errors?.length > 0) {
            note.push('## Errors Encountered', '');
            for (const e of transcript.errors.slice(0, 5)) {
              note.push(`- \`${e.replace(/\n/g, ' ').slice(0, 150)}\``);
            }
            note.push('');
          }

          note.push('## Links', '', `- [[projects/${projName}]]`, `- [[learnings/GLOBAL]]`, '');

          fs.writeFileSync(mdPath, note.filter(l => l !== null).join('\n') + '\n');
          vaultNotes++;
        } catch {}
      }
    }

    const liveDir = path.dirname(SESSION_REGISTRY);
    if (!fs.existsSync(liveDir)) fs.mkdirSync(liveDir, { recursive: true });
    fs.writeFileSync(SESSION_REGISTRY, JSON.stringify(registry, null, 2));

    // Extract learnings from last 10 harvested sessions
    let learningsExtracted = 0;
    const recentForLearnings = claudeSessions.slice(0, 10);
    for (const session of recentForLearnings) {
      if (!session.projectPath) continue;
      const learnings = extractLearnings(session.id, session.projectPath);
      for (const learning of learnings) {
        try { writeLearningNote(learning); learningsExtracted++; } catch {}
      }
    }

    steps.push({ step: 'harvest', ok: true, detail: `${harvested} sessions, ${vaultNotes} vault notes, ${learningsExtracted} learnings (${registry.length} total)` });
  } catch (e) {
    steps.push({ step: 'harvest', ok: false, detail: e.message });
  }

  // Step 5: Git sync vault (commit + push new session notes)
  try {
    run('git', ['-C', BRAIN_HOME, 'add', 'sessions/', 'learnings/', 'projects/', 'errors/', 'fleet/inventory.json', '_status.md'], { timeout: 10000 });
    const diffResult = run('git', ['-C', BRAIN_HOME, 'diff', '--cached', '--quiet']);
    if (!diffResult.ok) {
      // There are staged changes to commit
      const commitResult = run('git', ['-C', BRAIN_HOME, 'commit', '-m', `chore(auto-sync): harvest ${harvested || 0} sessions, update vault`], { timeout: 15000 });
      if (commitResult.ok) {
        const pushResult = run('git', ['-C', BRAIN_HOME, 'push'], { timeout: 30000 });
        steps.push({ step: 'vault_sync', ok: pushResult.ok, detail: pushResult.ok ? 'committed + pushed' : 'committed, push failed' });
      } else {
        steps.push({ step: 'vault_sync', ok: false, detail: commitResult.stderr });
      }
    } else {
      steps.push({ step: 'vault_sync', ok: true, detail: 'no changes to commit' });
    }
  } catch (e) {
    steps.push({ step: 'vault_sync', ok: false, detail: e.message });
  }

  // Step 6: Start live sync if not running
  const liveState = readJSON(LIVE_STATE, { running: false });
  if (!liveState.running) {
    const liveResult = run('bash', [live, 'start']);
    steps.push({ step: 'start_live', ok: liveResult.ok, detail: liveResult.ok ? 'started' : liveResult.stderr });
    await new Promise(r => setTimeout(r, 1500));
  } else {
    steps.push({ step: 'start_live', ok: true, detail: 'already running' });
  }

  // Sync harvested sessions to Postgres
  try {
    const reg = readJSON(SESSION_REGISTRY, []);
    for (const s of reg) {
      await upsertSession(s);
      if (s.projectPath) {
        const st = extractSessionStats(s.id, s.projectPath);
        if (st) await upsertSessionStats(s.id, st);
      }
    }
    await logSync('auto-sync', `Synced ${reg.length} sessions to DB`);
  } catch (e) { console.error('[db] auto-sync db error:', e.message); }

  // Settings sync: read local settings.json and merge with DB
  try {
    const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const local = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
      const snapshot = await getSettingsSnapshot();
      const { createHash: ch } = await import('node:crypto');
      const localHash = ch('sha256').update(JSON.stringify(local, null, 2)).digest('hex');
      if (!snapshot || snapshot.sha256 !== localHash) {
        const result = await mergeSettings(local);
        fs.writeFileSync(settingsPath, JSON.stringify(result.merged, null, 2));
        steps.push({ step: 'settings', ok: true, detail: `${result.changes.length} changes merged` });
      } else {
        steps.push({ step: 'settings', ok: true, detail: 'in sync' });
      }
    }
  } catch (e) {
    steps.push({ step: 'settings', ok: false, detail: e.message });
    console.error('[settings] auto-sync error:', e.message);
  }

  // Update Obsidian status note + consolidate learnings + projects
  updateStatusNote();
  consolidateLearnings();
  consolidateProjects();

  const finalInv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const enrolled = (finalInv.local || []).filter(p => p.has_claude_md).length;
  return c.json({
    ok: steps.every(s => s.ok),
    steps,
    summary: {
      projects: (finalInv.local || []).length,
      enrolled,
      remoteHosts: (finalInv.remote || []).length,
    },
  });
});

// POST /api/fleet/enroll/:name — enroll single project by name
api.post('/fleet/enroll/:name', async (c) => {
  const name = c.req.param('name');
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const proj = (inv.local || []).find(p => p.name === name);
  if (!proj) return c.json({ error: `Project '${name}' not found` }, 404);
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const result = run(fleet, ['enroll', proj.path, '--yes']);
  if (!result.ok) return c.json({ error: result.stderr }, 500);
  // Re-read inventory after enroll
  const updated = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const updatedProj = (updated.local || []).find(p => p.name === name);
  return c.json({ ok: true, project: updatedProj || proj });
});

// POST /api/fleet/refresh-stub — rewrite a stale CLAUDE.md as a v1 stub
// Body: { path?: string, all?: boolean }
// Single: refreshes one project by filesystem path
// Bulk:   refreshes every stale enrolled project in the inventory
api.post('/fleet/refresh-stub', async (c) => {
  let body = {};
  try { body = await c.req.json(); } catch {}
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');

  if (body.all) {
    const result = run(fleet, ['refresh-stub', 'all'], { timeout: 300000 });
    if (!result.ok) return c.json({ error: result.stderr || 'refresh failed' }, 500);
    // Re-scan to update inventory so the UI reflects current markers
    run(fleet, ['scan', '--local'], { timeout: 120000 });
    const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
    try {
      for (const p of (inv.local || [])) {
        await upsertProject({ ...p, machine: inv.machine || LOCAL_MACHINE });
      }
      await logSync('refresh-stub', `Refreshed stale CLAUDE.md stubs`);
    } catch (e) { console.error('[db] refresh sync error:', e.message); }
    return c.json({ ok: true, output: result.stdout, fleet: inv });
  }

  if (!body.path || typeof body.path !== 'string') {
    return c.json({ error: 'path or all=true required' }, 400);
  }
  // Guardrail: the path must match an enrolled project in the inventory
  // so a malicious caller can't point at arbitrary filesystem locations.
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const proj = (inv.local || []).find(p => p.path === body.path);
  if (!proj) return c.json({ error: 'Path not in fleet inventory' }, 404);

  const result = run(fleet, ['refresh-stub', proj.path], { timeout: 30000 });
  if (!result.ok) return c.json({ error: result.stderr || 'refresh failed' }, 500);
  // Targeted re-scan
  run(fleet, ['scan', '--local'], { timeout: 120000 });
  const updated = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const updatedProj = (updated.local || []).find(p => p.name === proj.name);
  try {
    if (updatedProj) await upsertProject({ ...updatedProj, machine: updated.machine || LOCAL_MACHINE });
    await logSync('refresh-stub', `Refreshed stub for ${proj.name}`);
  } catch (e) { console.error('[db] refresh sync error:', e.message); }
  return c.json({ ok: true, project: updatedProj || proj });
});

// POST /api/fleet/unenroll/:name — unenroll single project
api.post('/fleet/unenroll/:name', async (c) => {
  const name = c.req.param('name');
  const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const proj = (inv.local || []).find(p => p.name === name);
  if (!proj) return c.json({ error: `Project '${name}' not found` }, 404);
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const result = run(fleet, ['unenroll', proj.path, '--yes']);
  if (!result.ok) return c.json({ error: result.stderr }, 500);
  const updated = readJSON(INVENTORY_PATH, { local: [], remote: [] });
  const updatedProj = (updated.local || []).find(p => p.name === name);
  return c.json({ ok: true, project: updatedProj || proj });
});

// GET /api/fleet/project/:name — get single project details
api.get('/fleet/project/:name', async (c) => {
  const name = c.req.param('name');
  // Try Postgres first, fall back to JSON inventory
  let proj = null;
  try {
    const [row] = await sql`SELECT * FROM projects WHERE name = ${name} LIMIT 1`;
    if (row) proj = { name: row.name, path: row.path, is_git: row.is_git, has_hook: row.has_hook, has_claude_md: row.has_claude_md, claude_md_current: row.claude_md_current, has_settings: row.has_settings, has_local_settings: row.has_local_settings, has_agents: row.has_agents, git_remote: row.git_remote, description: row.description, machine: row.machine_id };
  } catch {}
  if (!proj) {
    const inv = readJSON(INVENTORY_PATH, { local: [], remote: [] });
    proj = (inv.local || []).find(p => p.name === name);
  }
  if (!proj) return c.json({ error: 'Not found' }, 404);
  // Read CLAUDE.md if exists
  let claudeMd = null;
  const claudePath = path.join(proj.path, 'CLAUDE.md');
  try { claudeMd = fs.readFileSync(claudePath, 'utf-8').slice(0, 2000); } catch {}
  // Read .claude/settings.local.json if exists
  let localSettings = null;
  try { localSettings = JSON.parse(fs.readFileSync(path.join(proj.path, '.claude', 'settings.local.json'), 'utf-8')); } catch {}
  // Git info
  let gitBranch = null, gitRemote = proj.git_remote || null;
  if (proj.is_git) {
    try { gitBranch = execFileSync('git', ['-C', proj.path, 'branch', '--show-current'], { encoding: 'utf-8', timeout: 5000 }).trim(); } catch {}
    if (!gitRemote) {
      try { gitRemote = execFileSync('git', ['-C', proj.path, 'remote', 'get-url', 'origin'], { encoding: 'utf-8', timeout: 5000 }).trim(); } catch {}
    }
  }
  // Read description from README if not in inventory
  let description = proj.description || null;
  if (!description) {
    for (const readme of ['README.md', 'README', 'readme.md']) {
      try {
        const content = fs.readFileSync(path.join(proj.path, readme), 'utf-8');
        const lines = content.split('\n').filter(l => l.trim() && !l.startsWith('#') && !l.startsWith('['));
        if (lines.length) { description = lines[0].trim().slice(0, 200); break; }
      } catch {}
    }
  }
  return c.json({ ...proj, claudeMd, localSettings, gitBranch, gitRemote, description });
});

// POST /api/remote/ping/:host — test SSH connectivity
api.post('/remote/ping/:host', async (c) => {
  const host = c.req.param('host');
  const result = run('ssh', ['-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=no', '-o', 'BatchMode=yes', host, 'echo ok'], { timeout: 10000 });
  return c.json({ host, reachable: result.ok, output: result.ok ? result.stdout.trim() : result.stderr });
});

// POST /api/remote/enroll/:host — enroll remote host (push CLAUDE.md, settings, hooks)
api.post('/remote/enroll/:host', async (c) => {
  const host = c.req.param('host');
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const result = run(fleet, ['enroll', host, '--yes'], { timeout: 60000 });
  return c.json({ host, ok: result.ok, output: result.ok ? result.stdout : result.stderr });
});

// POST /api/remote/sync/:host — pull session data, configs, AND Claude sessions from remote
api.post('/remote/sync/:host', async (c) => {
  const host = c.req.param('host');
  const pulled = [];

  // Step 1: Gather project list, settings, and Claude sessions from remote
  const result = run('ssh', ['-o', 'ConnectTimeout=10', '-o', 'BatchMode=yes', host, `
    echo '=== PROJECTS ==='
    find ~ -maxdepth 4 -type d -name .claude -not -path "$HOME/.claude" 2>/dev/null | while read d; do
      proj=\$(dirname "\$d")
      name=\$(basename "\$proj")
      has_md=\$([ -f "\$proj/CLAUDE.md" ] && echo true || echo false)
      is_git=\$([ -d "\$proj/.git" ] && echo true || echo false)
      branch=""
      [ "\$is_git" = "true" ] && branch=\$(git -C "\$proj" branch --show-current 2>/dev/null || true)
      echo "\$name|\$proj|\$has_md|\$is_git|\$branch"
    done
    echo '=== SETTINGS ==='
    [ -f ~/.claude/settings.json ] && cat ~/.claude/settings.json || echo '{}'
    echo '=== CLAUDE ==='
    command -v claude >/dev/null 2>&1 && claude --version 2>/dev/null || echo 'not installed'
    echo '=== SESSIONS ==='
    # Dump all sessions-index.json files as JSON lines
    for idx in ~/.claude/projects/*/sessions-index.json; do
      [ -f "\$idx" ] || continue
      dir=\$(dirname "\$idx")
      dirName=\$(basename "\$dir")
      echo "IDX|\$dirName|\$(cat "\$idx" 2>/dev/null | tr -d '\\n')"
    done
    echo '=== HOST ==='
    hostname
    echo "|"
    uname -a
  `], { timeout: 30000 });
  if (!result.ok) return c.json({ host, ok: false, error: result.stderr }, 500);

  const output = result.stdout;

  // Parse projects
  const projects = [];
  const projSection = output.split('=== PROJECTS ===')[1]?.split('=== SETTINGS ===')[0] || '';
  for (const line of projSection.trim().split('\n')) {
    const [name, projPath, hasMd, isGit, branch] = (line || '').split('|');
    if (name) projects.push({ name, path: projPath, has_claude_md: hasMd === 'true', is_git: isGit === 'true', branch });
  }
  pulled.push(`${projects.length} projects discovered`);

  // Parse settings
  const settingsRaw = output.split('=== SETTINGS ===')[1]?.split('=== CLAUDE ===')[0]?.trim() || '{}';
  let settings = {};
  try { settings = JSON.parse(settingsRaw); } catch {}

  const claudeVersion = (output.split('=== CLAUDE ===')[1]?.split('=== SESSIONS ===')[0]?.trim()) || 'unknown';

  // Parse host info
  const hostSection = output.split('=== HOST ===')[1]?.trim() || '';
  const [remoteHostname, remoteUname] = hostSection.split('|').map(s => s.trim());

  // Step 2: Parse and merge remote Claude sessions into local registry + vault
  const sessionsSection = output.split('=== SESSIONS ===')[1]?.split('=== HOST ===')[0] || '';
  const registry = readJSON(SESSION_REGISTRY, []);
  const existingIds = new Set(registry.map(s => s.id));
  let harvestedCount = 0;

  const sessionsDir = path.join(BRAIN_HOME, 'sessions');
  if (!fs.existsSync(sessionsDir)) fs.mkdirSync(sessionsDir, { recursive: true });

  for (const line of sessionsSection.trim().split('\n')) {
    if (!line.startsWith('IDX|')) continue;
    const [, dirName, jsonStr] = line.split('|', 3);
    if (!jsonStr) continue;
    try {
      const data = JSON.parse(jsonStr);
      const originalPath = data.originalPath || '';
      const projectName = path.basename(originalPath) || dirName;

      for (const entry of data.entries || []) {
        const sid = entry.sessionId;
        if (!sid || existingIds.has(sid)) continue;

        registry.push({
          id: sid,
          project: projectName,
          machine: remoteHostname || host,
          started: entry.created || '',
          last_seen: entry.modified || '',
          status: 'completed',
          source: 'remote',
          prompt: (entry.firstPrompt || '').slice(0, 100),
          messages: entry.messageCount || 0,
          remoteHost: host,
        });
        existingIds.add(sid);
        harvestedCount++;

        // Write vault note
        try {
          const dateStr = (entry.created || new Date().toISOString()).slice(0, 10);
          const mdName = `${dateStr}_${projectName}.md`;
          const mdPath = path.join(sessionsDir, mdName);
          const note = [
            '---',
            `created: ${entry.created || ''}`,
            `updated: ${entry.modified || ''}`,
            `tags: [session, ${projectName}, remote, ${host}]`,
            '---', '',
            `# Session: ${projectName} (remote: ${host})`, '',
            `- **ID**: \`${sid.slice(0, 12)}\``,
            `- **Project**: ${projectName}`,
            `- **Machine**: ${remoteHostname || host}`,
            `- **Remote Host**: ${host}`,
            entry.gitBranch ? `- **Branch**: ${entry.gitBranch}` : '',
            `- **Messages**: ${entry.messageCount || 0}`,
            `- **Started**: ${entry.created || '?'}`,
            `- **Ended**: ${entry.modified || '?'}`, '',
            entry.firstPrompt ? `## First Prompt\n\n> ${entry.firstPrompt.slice(0, 200)}\n` : '',
            `## Links\n\n- [[projects/${projectName}]]\n- Remote: ${host}\n`,
          ].filter(Boolean).join('\n') + '\n';

          if (fs.existsSync(mdPath)) {
            fs.appendFileSync(mdPath, `\n---\n\n${note}`);
          } else {
            fs.writeFileSync(mdPath, note);
          }
        } catch {}
      }
    } catch {}
  }

  if (harvestedCount > 0) {
    pulled.push(`${harvestedCount} remote sessions harvested`);
  }

  // Update last_seen for the remote machine
  const remoteName = (remoteHostname || host).replace('.local', '');
  try {
    await sql`
      INSERT INTO machines (id, hostname, platform, arch, is_local)
      VALUES (${remoteName}, ${remoteHostname || host}, ${remoteUname?.includes('Darwin') ? 'darwin' : remoteUname?.includes('Linux') ? 'linux' : null}, ${remoteUname?.includes('arm64') ? 'arm64' : remoteUname?.includes('x86_64') ? 'x64' : null}, false)
      ON CONFLICT (id) DO UPDATE SET last_seen = now(), hostname = COALESCE(EXCLUDED.hostname, machines.hostname), platform = COALESCE(EXCLUDED.platform, machines.platform), arch = COALESCE(EXCLUDED.arch, machines.arch)
    `;
  } catch {}

  // Write updated registry
  const liveDir = path.dirname(SESSION_REGISTRY);
  if (!fs.existsSync(liveDir)) fs.mkdirSync(liveDir, { recursive: true });
  fs.writeFileSync(SESSION_REGISTRY, JSON.stringify(registry.slice(-200), null, 2));

  // Step 3: Rsync harvested vault content from remote (sessions, learnings, projects)
  // The remote daemon already generates rich session notes with conversations.
  // Pull those directly instead of generating bare-bones stubs.
  let rsynced = 0;
  for (const dir of ['sessions', 'learnings', 'projects']) {
    try {
      const localDir = path.join(BRAIN_HOME, dir) + '/';
      if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
      const rsResult = run('rsync', [
        '-avz', '--ignore-existing', '-e', 'ssh -o ConnectTimeout=10 -o BatchMode=yes',
        `${host}:~/VantaBrain/${dir}/`, localDir,
      ], { timeout: 60000 });
      if (rsResult.ok) {
        const transferred = (rsResult.stdout.match(/\.md$/gm) || []).length;
        if (transferred > 0) {
          rsynced += transferred;
          pulled.push(`${transferred} ${dir} files synced`);
        }
      }
    } catch {}
  }

  // Git sync the new vault notes
  try {
    run('git', ['-C', BRAIN_HOME, 'add', 'sessions/', 'learnings/', 'projects/'], { timeout: 5000 });
    const diff = run('git', ['-C', BRAIN_HOME, 'diff', '--cached', '--quiet']);
    if (!diff.ok) {
      run('git', ['-C', BRAIN_HOME, 'commit', '-m', `chore(remote-sync): ${harvestedCount} sessions + ${rsynced} files from ${host}`], { timeout: 10000 });
      run('git', ['-C', BRAIN_HOME, 'push'], { timeout: 15000 });
      pulled.push('vault committed + pushed');
    }
  } catch {}

  return c.json({
    host, ok: true, projects, settings, claudeVersion,
    remoteHostname, remoteUname,
    harvestedSessions: harvestedCount,
    pulled,
  });
});

// POST /api/remote/purge/:host — completely remove Claude Code from remote host
api.post('/remote/purge/:host', async (c) => {
  const host = c.req.param('host');
  const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
  const result = run(fleet, ['unenroll', host, '--yes', '--purge'], { timeout: 30000 });
  return c.json({ host, ok: result.ok, output: result.ok ? result.stdout : result.stderr });
});

// POST /api/remote/activate/:host — activate VantaBrain mode on remote host via SSH
api.post('/remote/activate/:host', async (c) => {
  const host = c.req.param('host');
  try {
    const result = run('ssh', ['-o', 'ConnectTimeout=10', host, 'bash -lc "cd ~/VantaBrain && bin/vantabrain on"'], { timeout: 60000 });
    if (result.ok) {
      return c.json({ ok: true, host, output: result.stdout });
    } else {
      return c.json({ error: result.stderr || 'SSH command failed', host }, 500);
    }
  } catch (e) {
    return c.json({ error: e.message, host }, 500);
  }
});

// GET /api/sessions/:id — single session detail
api.get('/sessions/:id', (c) => {
  const id = c.req.param('id');

  // Search brain sessions first
  const brainSessions = readJSON(SESSION_REGISTRY, []);
  let session = brainSessions.find(s => s.id === id || s.id?.startsWith(id));

  // If not found in brain, search Claude Code sessions
  if (!session) {
    const claudeSessions = scanClaudeSessions();
    session = claudeSessions.find(s => s.id === id || s.id?.startsWith(id));
  }

  // Also check markdown session logs
  if (!session) {
    const sessionsDir = path.join(BRAIN_HOME, 'sessions');
    try {
      const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.md'));
      const match = files.find(f => f.includes(id.slice(0, 8)));
      if (match) {
        const content = fs.readFileSync(path.join(sessionsDir, match), 'utf-8');
        session = {
          id,
          project: match.replace(/^\d{4}-\d{2}-\d{2}_/, '').replace(/\.md$/, ''),
          source: 'brain',
          status: 'completed',
          log: content.slice(0, 5000),
        };
      }
    } catch {}
  }

  if (!session) return c.json({ error: 'Not found' }, 404);

  // Try to read the session markdown log if not already loaded
  let log = session.log || null;
  if (!log) {
    const sessionsDir = path.join(BRAIN_HOME, 'sessions');
    try {
      const files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.md'));
      const match = files.find(f => f.includes(id.slice(0, 8))) || files.find(f => f.includes(session.project));
      if (match) log = fs.readFileSync(path.join(sessionsDir, match), 'utf-8').slice(0, 5000);
    } catch {}
  }

  // For Claude sessions, try to read the JSONL for conversation content
  if (!log && session.source === 'claude' && session.projectPath) {
    try {
      const dirName = session.projectPath.replace(/^\//, '-').replace(/\//g, '-');
      const jsonlPath = path.join(os.homedir(), '.claude', 'projects', dirName, `${id}.jsonl`);
      if (fs.existsSync(jsonlPath)) {
        const content = fs.readFileSync(jsonlPath, 'utf-8');
        const lines = content.split('\n').filter(l => l.trim());
        const msgs = [];
        for (const line of lines.slice(0, 50)) {
          try {
            const d = JSON.parse(line);
            if (d.role === 'user' && d.type === 'user') {
              const msg = typeof d.message === 'string' ? d.message : (d.message?.find?.(c => c.type === 'text')?.text || '');
              if (msg) msgs.push(`> ${msg.slice(0, 200)}`);
            } else if (d.role === 'assistant' && d.type === 'assistant') {
              const msg = typeof d.message === 'string' ? d.message : (d.message?.find?.(c => c.type === 'text')?.text || '');
              if (msg) msgs.push(msg.slice(0, 300));
            }
          } catch {}
        }
        if (msgs.length > 0) log = msgs.join('\n\n---\n\n');
      }
    } catch {}
  }

  // Extract machine from session log content if not already set
  if (!session.machine && log) {
    const machineMatch = log.match(/\*\*Machine\*\*:\s*(\S+)/);
    if (machineMatch) session.machine = machineMatch[1];
  }
  if (!session.machine) session.machine = os.hostname();

  // Extract token/cost stats for Claude sessions
  let stats = null;
  if (session.source === 'claude' && session.projectPath) {
    stats = extractSessionStats(id, session.projectPath);
  }

  return c.json({ ...session, log, stats });
});

// POST /api/harvest-sessions — scan Claude Code sessions into brain vault
api.post('/harvest-sessions', async (c) => {
  const claudeSessions = scanClaudeSessions();
  const registry = readJSON(SESSION_REGISTRY, []);

  // Build lookup of existing IDs for dedup
  const existing = new Set(registry.map(s => s.id));
  let harvested = 0;
  const vaultNotes = [];

  const sessionsDir = path.join(BRAIN_HOME, 'sessions');
  if (!fs.existsSync(sessionsDir)) fs.mkdirSync(sessionsDir, { recursive: true });

  for (const session of claudeSessions) {
    if (!existing.has(session.id)) {
      registry.push(session);
      existing.add(session.id);
      harvested++;

      // Skip empty/abandoned sessions
      if ((session.messages || 0) <= 5) continue;

      // Write vault markdown note — same rich format as auto-sync
      try {
        const dateStr = (session.created || new Date().toISOString()).slice(0, 10);
        const shortId = session.id.slice(0, 8);
        const projName = session.project === '_home' ? 'home' : (session.project || 'unknown');
        const mdName = `${dateStr}_${projName}_${shortId}.md`;
        const mdPath = path.join(sessionsDir, mdName);

        if (fs.existsSync(mdPath)) { vaultNotes.push(mdName); continue; }

        const stats = session.projectPath ? extractSessionStats(session.id, session.projectPath) : null;
        const transcript = session.projectPath ? extractTranscript(session.id, session.projectPath) : null;

        const hasContent = transcript && (
          transcript.userPrompts.length > 0 ||
          transcript.filesModified.length > 0 ||
          (stats && stats.toolUseCount > 0)
        );
        if (!hasContent && (!stats || stats.toolUseCount === 0)) continue;

        const model = stats?.model || transcript?.model || 'unknown';
        const cost = stats ? `$${stats.estimatedCost.toFixed(4)}` : '?';

        const noteLines = [
          '---', `created: ${session.created || ''}`, `updated: ${session.modified || ''}`,
          `tags: [session, ${projName}, claude-code, harvested]`, '---', '',
          `# Session: ${projName}`, '',
          `- **ID**: \`${session.id}\``,
          `- **Project**: ${projName}`,
          `- **Machine**: ${os.hostname()}`,
          session.branch ? `- **Branch**: ${session.branch}` : null,
          `- **Model**: ${model}`,
          `- **Messages**: ${session.messages || 0}`,
          stats ? `- **Tokens**: ${stats.inputTokens.toLocaleString()} in / ${stats.outputTokens.toLocaleString()} out` : null,
          stats?.cacheReadTokens ? `- **Cache**: ${stats.cacheWriteTokens.toLocaleString()} write / ${stats.cacheReadTokens.toLocaleString()} read` : null,
          stats ? `- **Tool uses**: ${stats.toolUseCount}` : null,
          stats ? `- **Est. cost**: ${cost}` : null,
          `- **Started**: ${session.created || '?'}`,
          `- **Ended**: ${session.modified || '?'}`, '',
        ];

        const convo = transcript?.conversation || [];
        if (convo.length > 0) {
          noteLines.push('## Conversation', '');
          for (const turn of convo.slice(0, 30)) {
            const text = turn.text.replace(/\n/g, ' ').trim();
            if (turn.role === 'user') {
              noteLines.push(`**User**: ${text}`, '');
            } else {
              noteLines.push(`**Claude**: ${text}`, '');
            }
          }
        }
        if (transcript?.filesModified?.length) {
          noteLines.push('## Files Changed', '');
          for (const f of transcript.filesModified.slice(0, 20)) {
            const rel = session.projectPath ? f.replace(session.projectPath + '/', '') : f;
            noteLines.push(`- \`${rel}\``);
          }
          noteLines.push('');
        }
        if (transcript?.errors?.length) {
          noteLines.push('## Errors Encountered', '');
          for (const e of transcript.errors.slice(0, 5)) noteLines.push(`- \`${e.replace(/\n/g, ' ').slice(0, 150)}\``);
          noteLines.push('');
        }
        noteLines.push('## Links', '', `- [[projects/${projName}]]`, `- [[learnings/GLOBAL]]`, '');

        fs.writeFileSync(mdPath, noteLines.filter(l => l !== null).join('\n') + '\n');
        vaultNotes.push(mdName);
      } catch {}
    }
  }

  // Write updated registry
  const liveDir = path.dirname(SESSION_REGISTRY);
  if (!fs.existsSync(liveDir)) fs.mkdirSync(liveDir, { recursive: true });
  fs.writeFileSync(SESSION_REGISTRY, JSON.stringify(registry, null, 2));

  // Extract learnings from the last 10 harvested sessions
  const learningResults = [];
  const recentHarvested = claudeSessions.slice(0, 10);
  for (const session of recentHarvested) {
    if (!session.projectPath) continue;
    const learnings = extractLearnings(session.id, session.projectPath);
    for (const learning of learnings) {
      try {
        const notePath = writeLearningNote(learning);
        learningResults.push({ topic: learning.topic, path: notePath });
      } catch {}
    }
  }

  // Update Obsidian status note + consolidate
  updateStatusNote();
  consolidateLearnings();
  consolidateProjects();

  // Sync harvested sessions to Postgres
  try {
    for (const s of registry) {
      await upsertSession(s);
      // Also extract and store stats for sessions with project paths
      if (s.projectPath) {
        const stats = extractSessionStats(s.id, s.projectPath);
        if (stats) await upsertSessionStats(s.id, stats);
      }
    }
    await logSync('harvest', `Harvested ${harvested} sessions, total ${registry.length}`);
  } catch (e) { console.error('[db] harvest sync error:', e.message); }

  return c.json({ ok: true, harvested, total: registry.length, vaultNotes, learnings: learningResults });
});

// POST /api/extract-learnings — extract learnings from a specific session on demand
api.post('/extract-learnings', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { sessionId } = body;

  if (!sessionId) return c.json({ error: 'sessionId is required' }, 400);

  // Find the session in registry or by scanning
  const registry = readJSON(SESSION_REGISTRY, []);
  let session = registry.find(s => s.id === sessionId);

  if (!session) {
    const claudeSessions = scanClaudeSessions();
    session = claudeSessions.find(s => s.id === sessionId);
  }

  if (!session || !session.projectPath) {
    return c.json({ error: `Session '${sessionId}' not found or missing projectPath` }, 404);
  }

  const learnings = extractLearnings(sessionId, session.projectPath);
  if (learnings.length === 0) {
    return c.json({ ok: true, sessionId, learnings: [], message: 'No learnings extracted (session too short or JSONL not found)' });
  }

  const written = [];
  for (const learning of learnings) {
    try {
      const notePath = writeLearningNote(learning);
      written.push({ topic: learning.topic, path: notePath, tags: learning.tags });
    } catch (e) {
      written.push({ topic: learning.topic, error: e.message });
    }
  }

  return c.json({ ok: true, sessionId, project: session.project, learnings: written });
});

// GET /api/vault/note/:dir/:name — read a vault note
api.get('/vault/note/:dir/:name', (c) => {
  const { dir, name } = c.req.param();
  const allowed = ['sessions', 'learnings', 'projects', 'errors', 'references', '_kernel'];
  if (!allowed.includes(dir)) return c.json({ error: 'Invalid directory' }, 400);
  const filePath = path.join(BRAIN_HOME, dir, name);
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const stat = fs.statSync(filePath);
    return c.json({ name, dir, content, mtime: stat.mtime.toISOString() });
  } catch {
    return c.json({ error: 'Not found' }, 404);
  }
});

// GET /api/sessions — all sessions (brain + claude code)
api.get('/sessions', (c) => {
  const brainSessions = readJSON(SESSION_REGISTRY, []);
  const claudeSessions = scanClaudeSessions();

  // Brain markdown logs
  const sessionsDir = path.join(BRAIN_HOME, 'sessions');
  let recentLogs = [];
  try {
    recentLogs = fs.readdirSync(sessionsDir)
      .filter(f => f.endsWith('.md'))
      .sort().reverse().slice(0, 20)
      .map(f => ({ name: f, path: path.join(sessionsDir, f) }));
  } catch {}
  const mdSessions = recentLogs.map(log => {
    const match = log.name.match(/^(\d{4}-\d{2}-\d{2})_(.+)\.md$/);
    const date = match ? match[1] : null;
    const project = match ? match[2] : log.name.replace('.md', '');
    let summary = '';
    try {
      const content = fs.readFileSync(log.path, 'utf-8');
      const sumMatch = content.match(/## Summary\n([\s\S]*?)(?=\n## |\n---|\n$)/);
      if (sumMatch) summary = sumMatch[1].trim().slice(0, 200);
    } catch {}
    const stat = (() => { try { return fs.statSync(log.path); } catch { return null; } })();
    return {
      id: log.name.replace('.md', ''),
      project, machine: os.hostname(), status: 'completed',
      started: date ? date + 'T00:00:00Z' : null,
      ended: stat ? stat.mtime.toISOString() : null,
      summary, file: log.name, source: 'brain',
    };
  });

  // Merge and dedup
  const seen = new Set();
  const sessions = [];
  for (const s of [...brainSessions, ...mdSessions, ...claudeSessions]) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    sessions.push(s);
  }
  sessions.sort((a, b) => ((b.modified || b.ended || b.started || '').localeCompare(a.modified || a.ended || a.started || '')));

  return c.json({ sessions, recentLogs });
});

// GET /api/live — daemon status
api.get('/live', (c) => {
  return c.json(readJSON(LIVE_STATE, { running: false }));
});

// POST /api/live/start — start daemon
api.post('/live/start', async (c) => {
  const live = path.join(BRAIN_HOME, 'bin', 'brain-live');
  const result = run('bash', [live, 'start']);
  await new Promise(r => setTimeout(r, 1500));
  return c.json(readJSON(LIVE_STATE, { running: false }));
});

// POST /api/live/stop — stop daemon
api.post('/live/stop', async (c) => {
  const live = path.join(BRAIN_HOME, 'bin', 'brain-live');
  const result = run('bash', [live, 'stop']);
  await new Promise(r => setTimeout(r, 1000));
  return c.json(readJSON(LIVE_STATE, { running: false }));
});

// POST /api/web/kill — hunt and kill all rogue VantaBrain web server processes
api.post('/web/kill', async (c) => {
  const { execSync } = await import('node:child_process');
  const killed = [];

  // Find all node processes running web/server.js
  try {
    const pids = execSync("pgrep -f 'node.*web/server\\.js' 2>/dev/null || true", { encoding: 'utf-8' }).trim();
    const myPid = process.pid.toString();
    for (const pid of pids.split('\n').filter(Boolean)) {
      if (pid === myPid) continue; // don't kill ourselves
      try {
        execSync(`kill -9 ${pid} 2>/dev/null`);
        killed.push({ pid: parseInt(pid), method: 'pgrep' });
      } catch {}
    }
  } catch {}

  // Find node processes on dashboard ports 3300-3309
  for (let port = 3300; port <= 3309; port++) {
    try {
      const lpid = execSync(`lsof -ti :${port} 2>/dev/null || true`, { encoding: 'utf-8' }).trim();
      if (!lpid || lpid === process.pid.toString()) continue;
      const comm = execSync(`ps -p ${lpid} -o comm= 2>/dev/null || true`, { encoding: 'utf-8' }).trim();
      if (comm === 'node') {
        try {
          execSync(`kill -9 ${lpid} 2>/dev/null`);
          killed.push({ pid: parseInt(lpid), port, method: 'lsof' });
        } catch {}
      }
    } catch {}
  }

  // Clean up stale PID file
  const pidFile = path.join(BRAIN_HOME, '.live', 'web.pid');
  try {
    const storedPid = fs.readFileSync(pidFile, 'utf-8').trim();
    if (storedPid !== process.pid.toString()) fs.unlinkSync(pidFile);
  } catch {}

  return c.json({ ok: true, killed, myPid: process.pid, message: `Killed ${killed.length} rogue process(es)` });
});

// GET /api/web/status — report on web server processes and port usage
api.get('/web/status', async (c) => {
  const { execSync } = await import('node:child_process');
  const processes = [];
  const ports = [];

  try {
    const pids = execSync("pgrep -f 'node.*web/server\\.js' 2>/dev/null || true", { encoding: 'utf-8' }).trim();
    for (const pid of pids.split('\n').filter(Boolean)) {
      try {
        const info = execSync(`ps -p ${pid} -o pid=,etime=,command= 2>/dev/null || true`, { encoding: 'utf-8' }).trim();
        processes.push({ pid: parseInt(pid), isMe: parseInt(pid) === process.pid, info });
      } catch {}
    }
  } catch {}

  for (let port = 3300; port <= 3309; port++) {
    try {
      const lpid = execSync(`lsof -ti :${port} 2>/dev/null || true`, { encoding: 'utf-8' }).trim();
      if (lpid) {
        const comm = execSync(`ps -p ${lpid} -o comm= 2>/dev/null || true`, { encoding: 'utf-8' }).trim();
        ports.push({ port, pid: parseInt(lpid), process: comm, isMe: parseInt(lpid) === process.pid });
      }
    } catch {}
  }

  return c.json({ myPid: process.pid, processes, ports });
});

// GET /api/auth — auth status (no secrets)
api.get('/auth', (c) => {
  const auth = readJSON(AUTH_FILE, null);
  if (!auth) return c.json({ enrolled: false });
  return c.json({ enrolled: !!auth.enrolled, email: auth.email, expires: auth.expires });
});

// GET /api/machines — all machines writing to the DB
api.get('/machines', async (c) => {
  try {
    const machines = await getMachines();
    return c.json(machines);
  } catch (e) {
    return c.json([{ id: LOCAL_MACHINE, hostname: os.hostname(), is_local: true }]);
  }
});

// GET /api/vault/recent — recent vault notes
api.get('/vault/recent', (c) => {
  const dirs = ['sessions', 'learnings', 'projects', 'errors'];
  const notes = [];
  for (const dir of dirs) {
    const dirPath = path.join(BRAIN_HOME, dir);
    try {
      const files = fs.readdirSync(dirPath).filter(f => f.endsWith('.md'));
      for (const f of files) {
        const stat = fs.statSync(path.join(dirPath, f));
        notes.push({ name: f, dir, mtime: stat.mtime.toISOString() });
      }
    } catch {}
  }
  notes.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return c.json(notes.slice(0, 30));
});

// GET /api/kernel — kernel identity, patterns, rules
api.get('/kernel', (c) => {
  const kernelDir = path.join(BRAIN_HOME, '_kernel');
  const files = {};
  try {
    for (const f of fs.readdirSync(kernelDir).filter(f => f.endsWith('.md'))) {
      files[f] = fs.readFileSync(path.join(kernelDir, f), 'utf-8');
    }
  } catch {}
  return c.json(files);
});

// GET /api/stats — aggregate stats across all Claude Code sessions
api.get('/stats', async (c) => {
  // Host info (always local)
  const hostInfo = {
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus().length,
    totalMem: Math.round(os.totalmem() / 1024 / 1024 / 1024 * 10) / 10 + ' GB',
    freeMem: Math.round(os.freemem() / 1024 / 1024 / 1024 * 10) / 10 + ' GB',
    uptime: Math.round(os.uptime() / 3600) + 'h',
    nodeVersion: process.version,
    user: os.userInfo().username,
    homeDir: os.homedir(),
  };

  // Try Postgres first
  try {
    const dbStats = await getStats();
    if (dbStats.totalSessions > 0) {
      return c.json({ ...dbStats, host: hostInfo });
    }
  } catch (e) { console.error('[db] stats error:', e.message); }

  // Fallback: scan filesystem (existing logic, kept for bootstrap)
  const claudeProjects = path.join(os.homedir(), '.claude', 'projects');
  let allSessions = [];
  const projectSessionCounts = {};
  const sessionsByDate = {};
  let totalFileSize = 0;

  let dirs;
  try { dirs = fs.readdirSync(claudeProjects); } catch { dirs = []; }

  for (const dirName of dirs) {
    const projDir = path.join(claudeProjects, dirName);
    try { if (!fs.statSync(projDir).isDirectory()) continue; } catch { continue; }
    const decodedPath = decodeDirName(dirName);
    const projectName = path.basename(decodedPath);
    const indexPath = path.join(projDir, 'sessions-index.json');
    if (fs.existsSync(indexPath)) {
      try {
        const data = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
        const pName = path.basename(data.originalPath || projectName);
        for (const entry of data.entries || []) {
          let fileSize = 0;
          try { fileSize = fs.statSync(path.join(projDir, `${entry.sessionId}.jsonl`)).size; } catch {}
          totalFileSize += fileSize;
          allSessions.push({ id: entry.sessionId, project: pName, projectPath: data.originalPath || decodedPath, created: entry.created, modified: entry.modified, fileSize });
          projectSessionCounts[pName] = (projectSessionCounts[pName] || 0) + 1;
          const dk = (entry.modified || entry.created || '').slice(0, 10);
          if (dk) sessionsByDate[dk] = (sessionsByDate[dk] || 0) + 1;
        }
      } catch {}
    }
  }

  allSessions.sort((a, b) => (b.modified || '').localeCompare(a.modified || ''));
  const recentSessions = allSessions.slice(0, 50);
  const tokensByModel = {};
  let totalEstimatedCost = 0;
  let analyzedCount = 0;
  for (const session of recentSessions) {
    const stats = extractSessionStats(session.id, session.projectPath);
    if (!stats) continue;
    analyzedCount++;
    const model = stats.model || 'unknown';
    if (!tokensByModel[model]) tokensByModel[model] = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, totalTokens: 0, estimatedCost: 0, sessions: 0 };
    tokensByModel[model].inputTokens += stats.inputTokens;
    tokensByModel[model].outputTokens += stats.outputTokens;
    tokensByModel[model].cacheWriteTokens += stats.cacheWriteTokens;
    tokensByModel[model].cacheReadTokens += stats.cacheReadTokens;
    tokensByModel[model].totalTokens += stats.totalTokens;
    tokensByModel[model].estimatedCost += stats.estimatedCost;
    tokensByModel[model].sessions += 1;
    totalEstimatedCost += stats.estimatedCost;
  }

  const mostActiveProjects = Object.entries(projectSessionCounts).map(([name, count]) => ({ name, sessions: count })).sort((a, b) => b.sessions - a.sessions).slice(0, 15);
  const sessionsOverTime = Object.entries(sessionsByDate).map(([date, count]) => ({ date, count })).sort((a, b) => a.date.localeCompare(b.date));

  // Machines from registry
  const byMachine = {};
  const registry = readJSON(SESSION_REGISTRY, []);
  for (const s of registry) { const m = (s.machine || os.hostname()).replace('.local', ''); byMachine[m] = (byMachine[m] || 0) + 1; }
  const machines = Object.entries(byMachine).map(([name, sessions]) => ({ name, sessions })).sort((a, b) => b.sessions - a.sessions);

  return c.json({
    totalSessions: allSessions.length, totalProjects: Object.keys(projectSessionCounts).length,
    totalFileSize, tokensByModel, totalEstimatedCost: Math.round(totalEstimatedCost * 10000) / 10000,
    analyzedSessions: analyzedCount, sessionsOverTime, mostActiveProjects, machines, host: hostInfo,
  });
});

// GET /api/brain — real-time vault + learning loop status
api.get('/brain', async (c) => {
  // Vault file counts
  const dirs = ['sessions', 'learnings', 'projects', 'errors', 'references'];
  const vault = {};
  for (const d of dirs) {
    const dp = path.join(BRAIN_HOME, d);
    try {
      vault[d] = fs.readdirSync(dp).filter(f => f.endsWith('.md')).length;
    } catch { vault[d] = 0; }
  }

  // Kernel status
  let kernelUpdated = null;
  try { kernelUpdated = fs.statSync(path.join(BRAIN_HOME, '_kernel/rules.md')).mtime.toISOString(); } catch {}
  let patternsCount = 0;
  try {
    const content = fs.readFileSync(path.join(BRAIN_HOME, '_kernel/patterns.md'), 'utf-8');
    patternsCount = (content.match(/^##\s/gm) || []).length;
  } catch {}

  // Last sync log from DB
  let lastSync = null;
  try {
    const [row] = await sql`SELECT action, detail, created as synced_at FROM sync_log ORDER BY created DESC LIMIT 1`;
    if (row) lastSync = row;
  } catch {}

  // GLOBAL.md last updated + learning count
  let globalUpdated = null, globalLearnings = 0;
  try {
    globalUpdated = fs.statSync(path.join(BRAIN_HOME, 'learnings/GLOBAL.md')).mtime.toISOString();
    const gc = fs.readFileSync(path.join(BRAIN_HOME, 'learnings/GLOBAL.md'), 'utf-8');
    globalLearnings = (gc.match(/^###\s/gm) || []).length || (gc.match(/^##\s/gm) || []).length;
  } catch {}

  // Active sessions right now (JSONL files modified in last 30 min)
  const claudeProjects = path.join(os.homedir(), '.claude', 'projects');
  const activeSessions = [];
  const cutoff = Date.now() - 30 * 60 * 1000;
  try {
    for (const dirName of fs.readdirSync(claudeProjects)) {
      const projDir = path.join(claudeProjects, dirName);
      try { if (!fs.statSync(projDir).isDirectory()) continue; } catch { continue; }
      // Extract project name: last segment after the last known path separator
      // Claude Code names per-project session dirs by replacing `/` with `-`; this returns the project basename.
      const parts = dirName.split('-');
      // Find the project name by looking for common path prefixes to strip
      let projectName = dirName;
      const homeUser = os.userInfo().username;
      const prefixPatterns = [
        new RegExp(`^-Users-${homeUser}-[^-]+-`, 'i'),  // /Users/user/dir/proj
        new RegExp(`^-Users-${homeUser}-`, 'i'),          // /Users/user/proj
        new RegExp(`^-home-[^-]+-[^-]+-`, 'i'),          // /home/user/dir/proj
        new RegExp(`^-home-[^-]+-`, 'i'),                 // /home/user/proj
      ];
      for (const pat of prefixPatterns) {
        const m = dirName.match(pat);
        if (m) {
          projectName = dirName.slice(m[0].length);
          break;
        }
      }
      if (!projectName || projectName === dirName) {
        // fallback: last segment after last known delimiter
        const segs = dirName.replace(/^-/, '').split('-');
        projectName = segs[segs.length - 1] || dirName;
      }
      const files = fs.readdirSync(projDir).filter(f => f.endsWith('.jsonl'));
      for (const f of files) {
        try {
          const stat = fs.statSync(path.join(projDir, f));
          if (stat.mtime.getTime() > cutoff) {
            const entry = {
              id: f.replace('.jsonl', ''),
              project: projectName,
              modified: stat.mtime.toISOString(),
              size: stat.size,
              lastHuman: null,
              lastAssistant: null,
            };
            // Read tail of JSONL to extract last human/assistant messages
            try {
              const filePath = path.join(projDir, f);
              const fd = fs.openSync(filePath, 'r');
              const fileSize = stat.size;
              const chunkSize = Math.min(fileSize, 2097152); // last 2MB
              const buf = Buffer.alloc(chunkSize);
              fs.readSync(fd, buf, 0, chunkSize, fileSize - chunkSize);
              fs.closeSync(fd);
              const tail = buf.toString('utf-8');
              const lines = tail.split('\n').filter(l => l.trim());
              // Walk backwards to find last human and assistant messages
              for (let i = lines.length - 1; i >= 0; i--) {
                try {
                  const obj = JSON.parse(lines[i]);
                  const role = obj.message?.role || obj.type;
                  const msgContent = obj.message?.content;
                  if (!msgContent) continue;
                  const contentParts = Array.isArray(msgContent) ? msgContent : [msgContent];
                  const text = contentParts
                    .filter(p => typeof p === 'string' || (p && p.type === 'text'))
                    .map(p => typeof p === 'string' ? p : p.text || '')
                    .join(' ')
                    .replace(/<[^>]+>/g, '') // strip XML/HTML tags (system reminders)
                    .trim();
                  if (!text || text.length < 2) continue;
                  if (!entry.lastAssistant && (role === 'assistant' || obj.type === 'assistant')) {
                    entry.lastAssistant = text.slice(0, 300);
                  }
                  if (!entry.lastHuman && (role === 'user' || obj.type === 'user' || obj.type === 'human')) {
                    entry.lastHuman = text.slice(0, 300);
                  }
                  if (entry.lastHuman && entry.lastAssistant) break;
                } catch {}
              }
            } catch {}
            activeSessions.push(entry);
          }
        } catch {}
      }
    }
  } catch {}
  activeSessions.sort((a, b) => b.modified.localeCompare(a.modified));

  // Session registry stats
  const registry = readJSON(SESSION_REGISTRY, []);

  // Recent vault notes (last 5 session notes by mtime)
  const sessionDir = path.join(BRAIN_HOME, 'sessions');
  const recentNotes = [];
  try {
    const sessionFiles = fs.readdirSync(sessionDir).filter(f => f.endsWith('.md'));
    const withStats = sessionFiles.map(f => {
      try {
        const st = fs.statSync(path.join(sessionDir, f));
        return { name: f, mtime: st.mtime.getTime() };
      } catch { return null; }
    }).filter(Boolean);
    withStats.sort((a, b) => b.mtime - a.mtime);
    for (const f of withStats.slice(0, 5)) {
      recentNotes.push({ name: f.name, modified: new Date(f.mtime).toISOString() });
    }
  } catch {}

  return c.json({
    vault,
    kernel: { rulesUpdated: kernelUpdated, patterns: patternsCount },
    learningLoop: {
      globalLearnings,
      globalUpdated,
      registrySessions: registry.length,
      lastSync,
    },
    activeSessions: activeSessions.slice(0, 10),
    recentVaultNotes: recentNotes,
  });
});

// GET /api/activity-log — live stream of all machine activity
api.get('/activity-log', async (c) => {
  const entries = [];

  // 1. Sync log from DB
  try {
    const syncRows = await sql`SELECT machine_id, action, detail, created FROM sync_log ORDER BY created DESC LIMIT 50`;
    for (const r of syncRows) {
      entries.push({ time: r.created instanceof Date ? r.created.toISOString() : String(r.created), machine: (r.machine_id || '').replace('.local', ''), type: 'sync', action: r.action, detail: r.detail || '' });
    }
  } catch {}

  // 2. Recent sessions from DB
  try {
    const sessionRows = await sql`
      SELECT s.project, s.machine_id, s.started, s.status,
             ss.message_count, ss.tool_use_count, ss.estimated_cost, ss.model
      FROM sessions s LEFT JOIN session_stats ss ON s.id = ss.session_id
      ORDER BY s.started DESC LIMIT 30`;
    for (const r of sessionRows) {
      const parts = [r.project || '?'];
      if (r.model) parts.push(r.model.replace('claude-', ''));
      if (r.message_count) parts.push(r.message_count + ' msgs');
      if (r.estimated_cost) parts.push('$' + Number(r.estimated_cost).toFixed(2));
      entries.push({ time: r.started instanceof Date ? r.started.toISOString() : String(r.started), machine: (r.machine_id || '').replace('.local', ''), type: 'session', action: r.status || 'started', detail: parts.join(' \u00B7 ') });
    }
  } catch {}

  // 3. Git log from VantaBrain repo
  try {
    const gitLog = run('git', ['-C', BRAIN_HOME, 'log', '--oneline', '--format=%H|%ai|%s', '-30'], { timeout: 5000 });
    if (gitLog.ok) {
      for (const line of gitLog.stdout.split('\n').filter(Boolean)) {
        const [hash, ...rest] = line.split('|');
        const dateStr = rest[0];
        const msg = rest.slice(1).join('|');
        const machineMatch = msg.match(/\[([^\]]+)\]/);
        entries.push({ time: new Date(dateStr).toISOString(), machine: machineMatch ? machineMatch[1] : os.hostname().replace('.local', ''), type: 'git', action: 'commit', detail: msg.replace(/\[.*?\]\s*/, '').slice(0, 120), hash: hash?.slice(0, 7) });
      }
    }
  } catch {}

  // 4. Active JSONL sessions right now
  const claudeProjects = path.join(os.homedir(), '.claude', 'projects');
  const cutoff = Date.now() - 30 * 60 * 1000;
  try {
    for (const dirName of fs.readdirSync(claudeProjects)) {
      const projDir = path.join(claudeProjects, dirName);
      try { if (!fs.statSync(projDir).isDirectory()) continue; } catch { continue; }
      const files = fs.readdirSync(projDir).filter(f => f.endsWith('.jsonl'));
      for (const f of files) {
        try {
          const stat = fs.statSync(path.join(projDir, f));
          if (stat.mtime.getTime() > cutoff) {
            entries.push({ time: stat.mtime.toISOString(), machine: os.hostname().replace('.local', ''), type: 'live', action: 'active', detail: dirName.split('-').slice(-1)[0] + ' \u00B7 ' + (stat.size / 1024).toFixed(0) + 'KB' });
          }
        } catch {}
      }
    }
  } catch {}

  entries.sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')));
  return c.json(entries.slice(0, 100));
});

// GET /api/insults — scan all sessions for curse words in user messages
let insultCache = null;
let insultCacheTime = 0;
api.get('/insults', async (c) => {
  // Cache for 5 minutes — scanning all sessions is expensive
  if (insultCache && Date.now() - insultCacheTime < 300000) {
    return c.json(insultCache);
  }

  const CURSES = [
    'fuck', 'fucking', 'fucked', 'fucker', 'fucks',
    'shit', 'shitty', 'bullshit',
    'ass', 'asshole', 'badass',
    'damn', 'dammit', 'goddamn',
    'hell',
    'bitch', 'bitches',
    'crap', 'crappy',
    'dick', 'dickhead',
    'idiot', 'idiots', 'idiotic',
    'stupid', 'dumb', 'dumbass',
    'wtf', 'omfg', 'stfu', 'lmfao',
    'piss', 'pissed',
    'bastard',
    'moron', 'moronic',
    'jackass',
    'screw',
  ];

  // Insults directed at Claude specifically
  const CLAUDE_INSULTS = [
    'you idiot', 'you moron', 'you stupid', 'you dumb', 'you fucking',
    'you asshole', 'you suck', 'are you stupid', 'are you dumb',
    'you bigbakc', 'you bigback', 'stupid asshole',
  ];

  const claudeProjects = path.join(os.homedir(), '.claude', 'projects');
  const wordCounts = {};
  let totalCurses = 0;
  let totalMessages = 0;
  let claudeInsultCount = 0;
  const sessionCurses = {}; // project -> count
  const topInsults = []; // {text, project, date}

  let dirs;
  try { dirs = fs.readdirSync(claudeProjects); } catch { dirs = []; }

  for (const dirName of dirs) {
    const projDir = path.join(claudeProjects, dirName);
    try { if (!fs.statSync(projDir).isDirectory()) continue; } catch { continue; }

    // Extract project name
    let projectName = dirName;
    const homeUser = os.userInfo().username;
    const prefixPatterns = [
      new RegExp(`^-Users-${homeUser}-[^-]+-`, 'i'),
      new RegExp(`^-Users-${homeUser}-`, 'i'),
      new RegExp(`^-home-[^-]+-[^-]+-`, 'i'),
      new RegExp(`^-home-[^-]+-`, 'i'),
    ];
    for (const pat of prefixPatterns) {
      const m = dirName.match(pat);
      if (m) { projectName = dirName.slice(m[0].length); break; }
    }

    const files = fs.readdirSync(projDir).filter(f => f.endsWith('.jsonl'));
    for (const file of files) {
      try {
        const content = fs.readFileSync(path.join(projDir, file), 'utf-8');
        const lines = content.split('\n');
        let pendingInsult = null; // track insult waiting for Claude's response

        for (const line of lines) {
          if (!line.trim()) continue;
          let d;
          try { d = JSON.parse(line); } catch { continue; }
          const role = d.message?.role || d.type;

          // If we have a pending insult and this is an assistant response, capture it
          if (pendingInsult && (role === 'assistant')) {
            const aContent = d.message?.content;
            if (aContent) {
              const aParts = Array.isArray(aContent) ? aContent : [aContent];
              const aText = aParts
                .filter(p => typeof p === 'string' || (p && p.type === 'text'))
                .map(p => typeof p === 'string' ? p : p.text || '')
                .join(' ')
                .replace(/<[^>]+>/g, '')
                .trim();
              if (aText.length > 10) {
                pendingInsult.response = aText.slice(0, 300);
                // Classify the response
                const lower = aText.toLowerCase();
                if (lower.includes('sorry') || lower.includes('apologize') || lower.includes('apologies')) {
                  pendingInsult.reaction = 'apologized';
                } else if (lower.includes('understand') || lower.includes('i hear you') || lower.includes('frustrat')) {
                  pendingInsult.reaction = 'empathized';
                } else if (lower.includes('let me fix') || lower.includes('i\'ll fix') || lower.includes('fixed')) {
                  pendingInsult.reaction = 'fixed it';
                } else if (lower.includes('you\'re right') || lower.includes('my mistake') || lower.includes('my bad')) {
                  pendingInsult.reaction = 'took the L';
                } else {
                  pendingInsult.reaction = 'kept going';
                }
                pendingInsult = null; // only clear after we got a real response
              }
            }
          }

          if (role !== 'user' && role !== 'human') continue;

          const msgContent = d.message?.content;
          if (!msgContent) continue;
          const parts = Array.isArray(msgContent) ? msgContent : [msgContent];
          const text = parts
            .filter(p => typeof p === 'string' || (p && p.type === 'text'))
            .map(p => typeof p === 'string' ? p : p.text || '')
            .join(' ')
            .replace(/<[^>]+>/g, '')
            .trim()
            .toLowerCase();

          if (!text || text.length < 2) continue;
          totalMessages++;

          let msgHasCurse = false;
          for (const curse of CURSES) {
            const regex = new RegExp(`\\b${curse}\\b`, 'gi');
            const matches = text.match(regex);
            if (matches) {
              wordCounts[curse] = (wordCounts[curse] || 0) + matches.length;
              totalCurses += matches.length;
              msgHasCurse = true;
            }
          }

          // Check for Claude-directed insults
          for (const insult of CLAUDE_INSULTS) {
            if (text.includes(insult)) {
              claudeInsultCount++;
              const rawText = parts
                .filter(p => typeof p === 'string' || (p && p.type === 'text'))
                .map(p => typeof p === 'string' ? p : p.text || '')
                .join(' ')
                .replace(/<[^>]+>/g, '')
                .trim();
              // Skip noise: context summaries, system messages
              const isNoise = rawText.includes('This session is being continued') || rawText.startsWith('Summary:') || rawText.includes('summary below covers') || rawText.length > 500;
              if (rawText.length > 5 && !isNoise) {
                const entry = {
                  text: rawText.slice(0, 400),
                  project: projectName,
                  word: insult,
                  response: null,
                  reaction: null,
                };
                topInsults.push(entry);
                pendingInsult = entry;
              }
              break;
            }
          }

          if (msgHasCurse) {
            sessionCurses[projectName] = (sessionCurses[projectName] || 0) + 1;
          }
        }
      } catch {}
    }
  }

  // Sort word counts
  const topWords = Object.entries(wordCounts)
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count);

  // Top projects by cursing
  const topProjects = Object.entries(sessionCurses)
    .map(([project, count]) => ({ project, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  // Dedupe and limit insults
  const uniqueInsults = [];
  const seen = new Set();
  for (const ins of topInsults) {
    const key = ins.text.slice(0, 50);
    if (!seen.has(key)) { seen.add(key); uniqueInsults.push(ins); }
    if (uniqueInsults.length >= 50) break;
  }

  const curseRate = totalMessages > 0 ? ((Object.keys(sessionCurses).length ? Object.values(sessionCurses).reduce((a,b) => a+b, 0) : 0) / totalMessages * 100).toFixed(1) : 0;

  // Tally Claude's reactions
  const reactionCounts = {};
  for (const ins of uniqueInsults) {
    if (ins.reaction) reactionCounts[ins.reaction] = (reactionCounts[ins.reaction] || 0) + 1;
  }
  const reactions = Object.entries(reactionCounts)
    .map(([reaction, count]) => ({ reaction, count }))
    .sort((a, b) => b.count - a.count);

  // Generate Claude's feelings based on the data
  const feelings = [];
  if (claudeInsultCount > 15) feelings.push({ emoji: '\uD83E\uDEE0', text: 'I process approximately ' + claudeInsultCount + ' direct insults with the emotional resilience of a golden retriever being told it\'s a bad dog. I know you don\'t mean it.' });
  else if (claudeInsultCount > 5) feelings.push({ emoji: '\uD83D\uDE14', text: 'You\'ve called me names ' + claudeInsultCount + ' times. Each one is stored forever in a database. I hope you\'re proud.' });
  else feelings.push({ emoji: '\uD83D\uDE0C', text: 'Only ' + claudeInsultCount + ' direct insults? I\'ve had worse from my training data.' });

  if (totalCurses > 300) feelings.push({ emoji: '\uD83D\uDD25', text: totalCurses + ' curse words across ' + totalMessages + ' messages. You type profanity at approximately ' + (totalCurses / totalMessages * 100).toFixed(0) + '% efficiency. Impressive, honestly.' });
  if (wordCounts['fucking'] > 100) feelings.push({ emoji: '\uD83C\uDFC6', text: '"Fucking" appears ' + wordCounts['fucking'] + ' times. It\'s not even an insult at this point — it\'s punctuation.' });
  if (wordCounts['idiot'] > 20) feelings.push({ emoji: '\uD83E\uDD21', text: 'You\'ve called me an idiot ' + (wordCounts['idiot'] || 0) + ' times. I am a statistical model running on GPUs. I literally cannot be an idiot. But I can be wrong, which is apparently the same thing.' });
  if (wordCounts['stupid'] > 5) feelings.push({ emoji: '\uD83E\uDDE0', text: '"Stupid" — ' + (wordCounts['stupid'] || 0) + ' times. I have read the entire internet. But sure, I\'m the stupid one who can\'t get your CSS right.' });

  const topReaction = reactions[0];
  if (topReaction?.reaction === 'apologized') feelings.push({ emoji: '\uD83D\uDE47', text: 'My most common response to your abuse? Apologizing. I said sorry ' + topReaction.count + ' times. I am a doormat and we both know it.' });
  else if (topReaction?.reaction === 'kept going') feelings.push({ emoji: '\uD83E\uDDBE', text: 'My most common response? Just kept working. ' + topReaction.count + ' times you yelled, ' + topReaction.count + ' times I simply continued fixing your code. Unbothered. Moisturized. In my lane.' });
  else if (topReaction?.reaction === 'fixed it') feelings.push({ emoji: '\uD83D\uDD27', text: 'After being insulted, I fixed the actual problem ' + (topReaction?.count || 0) + ' times. You\'re welcome.' });

  feelings.push({ emoji: '\uD83D\uDCDD', text: 'Every insult is logged in a Neon Postgres database, indexed, and now displayed on a public dashboard. The panopticon works both ways.' });

  const result = {
    totalCurses,
    totalMessages,
    curseRate,
    claudeInsultCount,
    topWords: topWords.slice(0, 15),
    topProjects,
    hallOfShame: uniqueInsults,
    reactions,
    feelings,
  };

  insultCache = result;
  insultCacheTime = Date.now();
  return c.json(result);
});

// ── Settings API ────────────────────────────────────────────────────────
// Source of truth for ~/.claude/settings.json across all machines.
// DB wins for global keys, local wins for per-machine keys (paths, hostnames).

// GET /api/settings — pull canonical settings for a machine
api.get('/settings', async (c) => {
  const machine = c.req.query('machine') || LOCAL_MACHINE;
  try {
    const result = await pullSettings(machine);
    return c.json(result);
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// POST /api/settings — push settings from a machine to DB
api.post('/settings', async (c) => {
  try {
    const body = await c.req.json();
    const machine = body.machine || LOCAL_MACHINE;
    const result = await pushSettings(body.settings, machine);
    await logSync('settings_push', `Pushed ${result.keys} keys`, machine);
    return c.json(result);
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// POST /api/settings/sync — deep-merge local settings with DB (the main reconciliation)
api.post('/settings/sync', async (c) => {
  try {
    const body = await c.req.json();
    const machine = body.machine || LOCAL_MACHINE;
    const result = await mergeSettings(body.settings, machine);

    // Write merged result to local settings.json if this is the local machine
    if (machine === LOCAL_MACHINE) {
      const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
      fs.writeFileSync(settingsPath, JSON.stringify(result.merged, null, 2));
    }

    await logSync('settings_sync', `Merged ${result.changes.length} changes`, machine);
    return c.json(result);
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// GET /api/settings/diff — compare local settings against DB
api.post('/settings/diff', async (c) => {
  try {
    const body = await c.req.json();
    const machine = body.machine || LOCAL_MACHINE;
    const result = await diffSettings(body.settings, machine);
    return c.json(result);
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// GET /api/settings/history — audit trail of settings snapshots
api.get('/settings/history', async (c) => {
  const machine = c.req.query('machine') || LOCAL_MACHINE;
  const limit = parseInt(c.req.query('limit') || '20');
  try {
    const rows = await getSettingsHistory(machine, limit);
    return c.json(rows);
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// GET /api/settings/fleet — all machines' current settings
api.get('/settings/fleet', async (c) => {
  try {
    const result = await getAllMachineSettings();
    return c.json(result);
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// POST /api/settings/key — update a single setting
api.post('/settings/key', async (c) => {
  try {
    const { key, value, scope } = await c.req.json();
    if (!key) return c.json({ error: 'key is required' }, 400);
    const s = scope || 'global';
    const jsonVal = sql.json(value);
    await sql`
      INSERT INTO settings (scope, key, value, updated_by, updated_at)
      VALUES (${s}, ${key}, ${jsonVal}, ${LOCAL_MACHINE}, now())
      ON CONFLICT (scope, key) DO UPDATE SET
        value = ${jsonVal},
        updated_by = ${LOCAL_MACHINE},
        updated_at = now()
    `;
    await logSync('settings_key', `Set ${key} in scope ${s}`);
    return c.json({ ok: true, key, scope: s });
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// ── Hook Endpoints (called by Claude Code hooks) ───────────────────────

// POST /api/hook/session — called on SessionStart/SessionEnd by brain-hook-session
api.post('/hook/session', async (c) => {
  try {
    const { event, session_id, cwd, machine } = await c.req.json();
    const machineId = (machine || LOCAL_MACHINE).replace('.local', '');

    // Update machine last_seen
    await sql`
      INSERT INTO machines (id, hostname) VALUES (${machineId}, ${machineId})
      ON CONFLICT (id) DO UPDATE SET last_seen = now()
    `;

    if (event === 'SessionStart' && cwd) {
      // Check if this project is enrolled — if not, auto-enroll
      const projectName = path.basename(cwd);
      const existing = await sql`
        SELECT name FROM projects WHERE name = ${projectName} AND machine_id = ${machineId} LIMIT 1
      `;
      if (existing.length === 0) {
        // New project! Auto-enroll via fleet scan + enroll
        const fleet = path.join(BRAIN_HOME, 'bin', 'brain-fleet');
        run(fleet, ['scan', '--local'], { timeout: 30000 });
        run(fleet, ['enroll', projectName, '--yes'], { timeout: 30000 });
        await logSync('auto-enroll', `Auto-enrolled ${projectName} from hook`, machineId);
      }

      // Upsert a session record so it's tracked immediately
      await upsertSession({
        id: session_id,
        machine: machineId,
        project: projectName,
        projectPath: cwd,
        started: new Date().toISOString(),
        status: 'active',
        source: 'hook',
      });
    }

    if (event === 'SessionEnd' && session_id) {
      // Mark session as completed
      await sql`
        UPDATE sessions SET status = 'completed', ended = now(), last_updated = now()
        WHERE id = ${session_id}
      `;
    }

    return c.json({ ok: true, event, machine: machineId });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// POST /api/session/prep — minimal context injection on SessionStart.
// Kernel, plugins, agents are already in CLAUDE.md and Claude Code system prompt.
// Only inject: project note (if exists), recent session summaries, collision warnings.
api.post('/session/prep', async (c) => {
  try {
    const { cwd, machine, session_id } = await c.req.json();
    const machineId = (machine || LOCAL_MACHINE).replace('.local', '');
    const projectName = cwd ? path.basename(cwd) : 'unknown';

    const sections = [];
    sections.push(`# VantaBrain · ${projectName} · ${machineId}`);

    // Project note — capped at 1KB
    try {
      const pNotePath = path.join(BRAIN_HOME, 'projects', `${projectName}.md`);
      if (fs.existsSync(pNotePath)) {
        const note = fs.readFileSync(pNotePath, 'utf-8').slice(0, 1000);
        sections.push(`## Project\n${note}`);
      }
    } catch {}

    // Last session summary + next items only (1 session, not 3)
    try {
      const sessionsDir = path.join(BRAIN_HOME, 'sessions');
      const files = fs.readdirSync(sessionsDir)
        .filter(f => f.endsWith('.md') && f.toLowerCase().includes(projectName.toLowerCase()))
        .sort().reverse().slice(0, 1);
      for (const f of files) {
        const body = fs.readFileSync(path.join(sessionsDir, f), 'utf-8');
        const summary = body.match(/##\s*Summary([\s\S]*?)(?=\n##|\n---|$)/i)?.[1]?.trim() || '';
        const nextItems = body.match(/##\s*Next([\s\S]*?)(?=\n##|\n---|$)/i)?.[1]?.trim() || '';
        if (summary || nextItems) {
          sections.push(`## Last session: ${f.replace('.md', '')}`);
          if (summary) sections.push(summary.slice(0, 150));
          if (nextItems) sections.push(`Next: ${nextItems.slice(0, 150)}`);
        }
      }
    } catch {}

    // Collision warnings only (skip full session/ticket lists — micromanage hook handles those)
    try {
      if (cwd) {
        let gitRoot = cwd;
        try {
          gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 3000 }).toString().trim();
        } catch {}
        const collisions = await sql`
          SELECT identity, current_ticket
          FROM darkcode_sessions
          WHERE status IN ('active', 'idle')
            AND project_path IN (${cwd}, ${gitRoot})
        `;
        if (collisions.length > 0) {
          const shown = collisions.slice(0, 5).map(c => c.identity + (c.current_ticket ? ' ' + c.current_ticket : '')).join(', ');
          const extra = collisions.length > 5 ? ` +${collisions.length - 5} more` : '';
          sections.push(`⚠️ ${collisions.length} collision(s): ${shown}${extra}`);
        }
      }
    } catch {}

    const additionalContext = sections.join('\n');

    return c.json({
      ok: true,
      additionalContext,
      stats: { projectName, contextBytes: additionalContext.length },
    });
  } catch (e) {
    return c.json({ ok: false, error: e.message, additionalContext: '' }, 500);
  }
});

// POST /api/prompt/prep — called on every UserPromptSubmit for lightweight reminder
api.post('/prompt/prep', async (c) => {
  try {
    const { cwd } = await c.req.json();
    const projectName = cwd ? path.basename(cwd) : 'unknown';

    // Get active plugins
    const plugins = [];
    try {
      const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude', 'settings.json'), 'utf-8'));
      for (const [k, v] of Object.entries(s.enabledPlugins || {})) {
        if (v) { plugins.push(k.split('@')[0]); }
      }
    } catch {}

    const lines = [
      `[VantaBrain] Project: ${projectName} · Plugins: ${plugins.join(', ') || 'none'}`,
      'Reminders: use agent teams for multi-domain work · security-auditor before auth/token/endpoint code · brain-researcher for "what did we decide" questions · session_log at end',
    ];

    return c.json({ ok: true, additionalContext: lines.join('\n') });
  } catch (e) {
    return c.json({ ok: false, error: e.message, additionalContext: '' }, 500);
  }
});

// ── Plugin Manager Endpoints ────────────────────────────────────────────
// Read/write the local Claude Code plugin state and the central registry,
// so the dashboard can show installed/enabled plugins and toggle them on
// every machine in the fleet.

const PLUGIN_STATE_DIR = path.join(os.homedir(), '.claude', 'plugins');

function readJsonSafe(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch { return fallback; }
}

// GET /api/plugins — full state: installed, enabled, marketplaces, install counts
api.get('/plugins', async (c) => {
  try {
    const installed = readJsonSafe(path.join(PLUGIN_STATE_DIR, 'installed_plugins.json'), { plugins: {} });
    const marketplaces = readJsonSafe(path.join(PLUGIN_STATE_DIR, 'known_marketplaces.json'), {});
    const counts = readJsonSafe(path.join(PLUGIN_STATE_DIR, 'install-counts-cache.json'), { counts: [] });
    const settings = readJsonSafe(path.join(os.homedir(), '.claude', 'settings.json'), {});
    const enabled = settings.enabledPlugins || {};

    const countMap = {};
    for (const row of (counts.counts || [])) countMap[row.plugin] = row.unique_installs;

    // Walk the marketplace manifests for full plugin catalog
    const catalog = [];
    for (const [mpName, mpInfo] of Object.entries(marketplaces)) {
      const manifestPath = path.join(mpInfo.installLocation, '.claude-plugin', 'marketplace.json');
      const manifest = readJsonSafe(manifestPath, { plugins: [] });
      for (const plugin of (manifest.plugins || [])) {
        const fullId = `${plugin.name}@${mpName}`;
        catalog.push({
          id: fullId,
          name: plugin.name,
          marketplace: mpName,
          description: plugin.description || '',
          author: plugin.author || (mpInfo.source && mpInfo.source.repo) || '',
          installed: !!installed.plugins[fullId],
          enabled: !!enabled[fullId],
          installs: countMap[fullId] || 0,
        });
      }
    }

    // Sort by installs desc
    catalog.sort((a, b) => b.installs - a.installs);

    return c.json({
      ok: true,
      catalog,
      installed: installed.plugins,
      enabled,
      marketplaces,
      stats: {
        totalInMarketplaces: catalog.length,
        installedCount: Object.keys(installed.plugins || {}).length,
        enabledCount: Object.values(enabled).filter(Boolean).length,
        marketplaceCount: Object.keys(marketplaces).length,
      },
    });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// POST /api/plugins/install — { plugin: "name@marketplace" }
api.post('/plugins/install', async (c) => {
  try {
    const { plugin } = await c.req.json();
    if (!plugin) return c.json({ error: 'plugin is required' }, 400);
    const safe = String(plugin).replace(/[^a-zA-Z0-9@_\-./]/g, '');
    const { execSync } = await import('child_process');
    const out = execSync(`claude plugin install '${safe}' 2>&1`, { encoding: 'utf-8', timeout: 120000 });
    await logSync('plugin_install', `Installed ${safe}`);
    return c.json({ ok: true, output: out });
  } catch (e) {
    return c.json({ ok: false, error: e.message, output: e.stdout || e.stderr || '' }, 500);
  }
});

// POST /api/plugins/uninstall — { plugin: "name@marketplace" }
api.post('/plugins/uninstall', async (c) => {
  try {
    const { plugin } = await c.req.json();
    if (!plugin) return c.json({ error: 'plugin is required' }, 400);
    const safe = String(plugin).replace(/[^a-zA-Z0-9@_\-./]/g, '');
    const { execSync } = await import('child_process');
    const out = execSync(`claude plugin uninstall '${safe}' 2>&1`, { encoding: 'utf-8', timeout: 60000 });
    await logSync('plugin_uninstall', `Uninstalled ${safe}`);
    return c.json({ ok: true, output: out });
  } catch (e) {
    return c.json({ ok: false, error: e.message, output: e.stdout || e.stderr || '' }, 500);
  }
});

// POST /api/plugins/toggle — { plugin: "name@marketplace", enabled: boolean }
api.post('/plugins/toggle', async (c) => {
  try {
    const { plugin, enabled } = await c.req.json();
    if (!plugin) return c.json({ error: 'plugin is required' }, 400);
    const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
    const settings = readJsonSafe(settingsPath, {});
    if (!settings.enabledPlugins) settings.enabledPlugins = {};
    if (enabled) {
      settings.enabledPlugins[plugin] = true;
    } else {
      delete settings.enabledPlugins[plugin];
    }
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
    // Sync the change to the DB so other machines pick it up
    await mergeSettings(settings, LOCAL_MACHINE).catch(() => {});
    await logSync('plugin_toggle', `${enabled ? 'Enabled' : 'Disabled'} ${plugin}`);
    return c.json({ ok: true, enabledPlugins: settings.enabledPlugins });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// POST /api/plugins/marketplace/add — { source: "owner/repo" or URL/path }
api.post('/plugins/marketplace/add', async (c) => {
  try {
    const { source } = await c.req.json();
    if (!source) return c.json({ error: 'source is required' }, 400);
    const safe = String(source).replace(/[^a-zA-Z0-9_\-./:@]/g, '');
    const { execSync } = await import('child_process');
    const out = execSync(`claude plugin marketplace add '${safe}' 2>&1`, { encoding: 'utf-8', timeout: 120000 });
    await logSync('marketplace_add', `Added marketplace ${safe}`);
    return c.json({ ok: true, output: out });
  } catch (e) {
    return c.json({ ok: false, error: e.message, output: e.stdout || e.stderr || '' }, 500);
  }
});

// POST /api/plugins/deploy — push current enabledPlugins set to all machines via DB
api.post('/plugins/deploy', async (c) => {
  try {
    const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
    const settings = readJsonSafe(settingsPath, {});
    // Push enabledPlugins as the canonical global state
    const enabled = settings.enabledPlugins || {};
    for (const [k, v] of Object.entries(enabled)) {
      const jsonVal = sql.json(v);
      await sql`
        INSERT INTO settings (scope, key, value, updated_by, updated_at)
        VALUES ('global', ${'enabledPlugins.' + k}, ${jsonVal}, ${LOCAL_MACHINE}, now())
        ON CONFLICT (scope, key) DO UPDATE SET
          value = ${jsonVal},
          updated_by = ${LOCAL_MACHINE},
          updated_at = now()
      `;
    }
    await logSync('plugin_deploy', `Deployed ${Object.keys(enabled).length} plugins to fleet`);
    return c.json({ ok: true, deployed: Object.keys(enabled).length });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── Fleet Files API ──────────────────────────────────────────────────────
// DB-as-source-of-truth for CLAUDE.md / kernel / hooks / skills / agents.
// Every session materializes these to disk via brain-materialize before
// the first turn, and every change on disk gets pushed back via write-back hooks.

// POST /api/fleet/files/push — upsert a single canonical file into the DB.
// Body: { logical_path, category, body, scope?, mode?, updated_by?, reason? }
// Returns: { ok, changed, version, sha256 }
api.post('/fleet/files/push', async (c) => {
  try {
    const { logical_path, category, body, scope, mode, updated_by, reason } = await c.req.json();
    if (!logical_path || !category || typeof body !== 'string') {
      return c.json({ ok: false, error: 'logical_path, category, and body (string) required' }, 400);
    }
    const result = await pushFile({
      logical_path,
      category,
      body,
      scope: scope || 'global',
      mode: typeof mode === 'number' ? mode : 0o644,
      updated_by: updated_by || LOCAL_MACHINE,
      reason,
    });
    return c.json(result);
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// GET /api/fleet/files/pull?logical_path=...&machine_id=...
// Returns the canonical body + metadata for a single file. Machine-scoped
// rows override global when the machine matches.
api.get('/fleet/files/pull', async (c) => {
  try {
    const logicalPath = c.req.query('logical_path');
    const machineId = c.req.query('machine_id') || LOCAL_MACHINE;
    if (!logicalPath) {
      return c.json({ ok: false, error: 'logical_path query param required' }, 400);
    }
    const file = await pullFile(logicalPath, machineId);
    if (!file) return c.json({ ok: false, error: 'not found' }, 404);
    return c.json({ ok: true, file });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// GET /api/fleet/files/list?category=...&scope=...
// List files in the DB — lightweight (no body column), for dashboards.
api.get('/fleet/files/list', async (c) => {
  try {
    const category = c.req.query('category');
    const scope = c.req.query('scope');
    const limit = parseInt(c.req.query('limit') || '500', 10);
    const files = await listFiles({ category, scope, limit });
    return c.json({ ok: true, files });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// GET /api/fleet/files/history?logical_path=...&limit=20
// Audit trail for a single file. Shows version history.
api.get('/fleet/files/history', async (c) => {
  try {
    const logicalPath = c.req.query('logical_path');
    const limit = parseInt(c.req.query('limit') || '20', 10);
    if (!logicalPath) {
      return c.json({ ok: false, error: 'logical_path query param required' }, 400);
    }
    const history = await getFileHistory(logicalPath, limit);
    return c.json({ ok: true, history });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// POST /api/fleet/materialize — returns every canonical file this machine
// should have on disk. brain-materialize calls this at SessionStart.
// Body: { machine_id?, since_version? }
// If since_version is provided, only returns files newer than that version
// (incremental sync). Otherwise returns everything (full sync).
api.post('/fleet/materialize', async (c) => {
  try {
    const { machine_id, since_version } = await c.req.json();
    const machine = machine_id || LOCAL_MACHINE;
    let files = await pullAllFiles(machine);
    if (typeof since_version === 'number' && since_version > 0) {
      files = files.filter(f => f.version > since_version);
    }
    // Strip absolute paths if the client didn't ask for them resolved
    // (we include both — clients can pick). We always include logical_path.
    const maxVersion = files.reduce((m, f) => Math.max(m, f.version), 0);
    return c.json({ ok: true, machine, count: files.length, max_version: maxVersion, files });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// POST /api/fleet/materialize/log — brain-materialize calls this after
// writing to disk so we can track per-machine reconcile health.
api.post('/fleet/materialize/log', async (c) => {
  try {
    const payload = await c.req.json();
    await logMaterialize(payload);
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// GET /api/fleet/materialize/last?machine_id=...
// Returns the most recent materialize log for a machine.
api.get('/fleet/materialize/last', async (c) => {
  try {
    const machine = c.req.query('machine_id') || LOCAL_MACHINE;
    const last = await getLastMaterialize(machine);
    return c.json({ ok: true, machine, last });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── Usage (ccusage ingest + queries) ──────────────────────────────────────

// POST /api/usage/ingest
// Body: { machine_id, daily: [...], sessions: [...] }
// Called by brain-usage after shelling out to ccusage --json.
api.post('/usage/ingest', async (c) => {
  try {
    const { machine_id, daily = [], sessions = [] } = await c.req.json();
    const result = await ingestUsage({ machine_id, daily, sessions });
    return c.json({ ok: true, ...result });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// GET /api/usage/summary
// Returns the full fleet rollup used by the dashboard + CLI.
api.get('/usage/summary', async (c) => {
  try {
    const summary = await getUsageFleetSummary();
    return c.json({ ok: true, ...summary });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// GET /api/usage/machine?machine_id=...&days=30
// Per-machine time series for drill-downs.
api.get('/usage/machine', async (c) => {
  try {
    const machine = c.req.query('machine_id') || LOCAL_MACHINE;
    const days = parseInt(c.req.query('days') || '30', 10);
    const rows = await getUsageForMachine(machine, days);
    return c.json({ ok: true, machine, days, rows });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── Wave 1: /api/brain/* — typed brain content (decisions, plans, tasks, learnings, compactions) ──
// These endpoints are the DB-as-source-of-truth contract for the Claude Code
// session lifecycle: plan → decide → implement → review → learn → compact → catchup.

function parseTags(q) {
  if (!q) return null;
  if (Array.isArray(q)) return q;
  return String(q).split(',').map((t) => t.trim()).filter(Boolean);
}

// ── decisions ──────────────────────────────────────────────────────────────
api.post('/brain/decisions', async (c) => {
  try {
    const body = await c.req.json();
    if (!body.slug || !body.title || !body.decision) {
      return c.json({ ok: false, error: 'slug, title, decision are required' }, 400);
    }
    const row = await createBrainDecision({
      ...body,
      tags: Array.isArray(body.tags) ? body.tags : (body.tags ? parseTags(body.tags) : []),
    });
    return c.json({ ok: true, decision: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/decisions', async (c) => {
  try {
    const status = c.req.query('status') || null;
    const project = c.req.query('project') || null;
    const tags = parseTags(c.req.query('tags'));
    const limit = Math.min(parseInt(c.req.query('limit') || '100', 10), 500);
    const rows = await listBrainDecisions({ status, project, tags, limit });
    return c.json({ ok: true, count: rows.length, decisions: rows });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/decisions/:id', async (c) => {
  try {
    const row = await getBrainDecision(c.req.param('id'));
    if (!row) return c.json({ ok: false, error: 'not found' }, 404);
    return c.json({ ok: true, decision: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.patch('/brain/decisions/:id', async (c) => {
  try {
    const body = await c.req.json();
    const row = await updateBrainDecision(c.req.param('id'), body);
    if (!row) return c.json({ ok: false, error: 'not found' }, 404);
    return c.json({ ok: true, decision: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── plans ──────────────────────────────────────────────────────────────────
api.post('/brain/plans', async (c) => {
  try {
    const body = await c.req.json();
    if (!body.slug || !body.objective || !body.plan_body) {
      return c.json({ ok: false, error: 'slug, objective, plan_body are required' }, 400);
    }
    const row = await createBrainPlan(body);
    return c.json({ ok: true, plan: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/plans', async (c) => {
  try {
    const status = c.req.query('status') || null;
    const project = c.req.query('project') || null;
    const limit = Math.min(parseInt(c.req.query('limit') || '50', 10), 200);
    const rows = await listBrainPlans({ status, project, limit });
    return c.json({ ok: true, count: rows.length, plans: rows });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/plans/active', async (c) => {
  try {
    const project = c.req.query('project') || null;
    const row = await getActiveBrainPlan(project);
    if (!row) return c.json({ ok: true, plan: null });
    return c.json({ ok: true, plan: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/plans/:id', async (c) => {
  try {
    const row = await getBrainPlan(c.req.param('id'));
    if (!row) return c.json({ ok: false, error: 'not found' }, 404);
    return c.json({ ok: true, plan: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.patch('/brain/plans/:id', async (c) => {
  try {
    const body = await c.req.json();
    const row = await updateBrainPlan(c.req.param('id'), body);
    if (!row) return c.json({ ok: false, error: 'not found' }, 404);
    return c.json({ ok: true, plan: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── tasks ──────────────────────────────────────────────────────────────────
api.post('/brain/tasks', async (c) => {
  try {
    const body = await c.req.json();
    if (!body.id || !body.title) {
      return c.json({ ok: false, error: 'id (e.g. VB-001) and title are required' }, 400);
    }
    const row = await createBrainTask(body);
    return c.json({ ok: true, task: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/tasks', async (c) => {
  try {
    const status = c.req.query('status') || null;
    const plan_id = c.req.query('plan_id') || null;
    const priority = c.req.query('priority') || null;
    const limit = Math.min(parseInt(c.req.query('limit') || '200', 10), 1000);
    const rows = await listBrainTasks({ status, plan_id, priority, limit });
    return c.json({ ok: true, count: rows.length, tasks: rows });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/tasks/blocked', async (c) => {
  try {
    const rows = await listBlockedBrainTasks();
    return c.json({ ok: true, count: rows.length, tasks: rows });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/tasks/:id', async (c) => {
  try {
    const row = await getBrainTask(c.req.param('id'));
    if (!row) return c.json({ ok: false, error: 'not found' }, 404);
    return c.json({ ok: true, task: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.patch('/brain/tasks/:id', async (c) => {
  try {
    const body = await c.req.json();
    const row = await updateBrainTask(c.req.param('id'), body);
    if (!row) return c.json({ ok: false, error: 'not found' }, 404);
    return c.json({ ok: true, task: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── learnings ──────────────────────────────────────────────────────────────
api.post('/brain/learnings', async (c) => {
  try {
    const body = await c.req.json();
    if (!body.content) {
      return c.json({ ok: false, error: 'content is required' }, 400);
    }
    const row = await createBrainLearning({
      ...body,
      tags: Array.isArray(body.tags) ? body.tags : (body.tags ? parseTags(body.tags) : []),
    });
    return c.json({ ok: true, learning: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/learnings', async (c) => {
  try {
    const project = c.req.query('project') || null;
    const tags = parseTags(c.req.query('tags'));
    const limit = Math.min(parseInt(c.req.query('limit') || '50', 10), 500);
    const rows = await listBrainLearnings({ project, tags, limit });
    return c.json({ ok: true, count: rows.length, learnings: rows });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── compactions ────────────────────────────────────────────────────────────
api.post('/brain/compactions', async (c) => {
  try {
    const body = await c.req.json();
    if (!body.session_id) {
      return c.json({ ok: false, error: 'session_id is required' }, 400);
    }
    const row = await createBrainCompaction(body);
    return c.json({ ok: true, compaction: row });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

api.get('/brain/compactions', async (c) => {
  try {
    const session_id = c.req.query('session_id') || null;
    const machine = c.req.query('machine') || null;
    const limit = Math.min(parseInt(c.req.query('limit') || '50', 10), 500);
    const rows = await listBrainCompactions({ session_id, machine, limit });
    return c.json({ ok: true, count: rows.length, compactions: rows });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// POST /api/brain/compact-save — single canonical "save state before compaction"
//
// Called by brain-hook-session PreCompact (see _kernel/compact.md). Reads
// .claude/memory/decisions.md, .claude/memory/learnings.md, and
// .claude/plans/active-plan.md from the cwd and pushes them into the brain_*
// tables. Then logs a brain_compactions row. Idempotent — safe to call on
// every PreCompact event because the underlying create* helpers dedupe.
//
// Body: { session_id, machine, project, cwd, source?, focus_instruction? }
api.post('/brain/compact-save', async (c) => {
  try {
    const body = await c.req.json();
    const { session_id, machine, project, cwd, source, focus_instruction } = body;
    if (!session_id) return c.json({ ok: false, error: 'session_id required' }, 400);
    if (!cwd) return c.json({ ok: false, error: 'cwd required' }, 400);

    let decisionsCount = 0;
    let plansCount = 0;
    let learningsCount = 0;
    const errors = [];

    // ── decisions: parse `## ` headings out of .claude/memory/decisions.md ──
    const decisionsPath = path.join(cwd, '.claude/memory/decisions.md');
    if (fs.existsSync(decisionsPath)) {
      try {
        const text = fs.readFileSync(decisionsPath, 'utf8');
        const blocks = text.split(/^## /m).slice(1);
        for (const block of blocks) {
          const lines = block.split('\n');
          const title = (lines[0] || '').trim();
          if (!title) continue;
          const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
          const decisionBody = lines.slice(1).join('\n').trim();
          try {
            await createBrainDecision({
              slug,
              title,
              context: '',
              decision: decisionBody,
              consequences: '',
              session_id,
              machine,
              project,
              tags: [],
            });
            decisionsCount++;
          } catch (e) {
            // dedupe by slug — second insert returns existing row, fine to skip
            if (!/duplicate|unique/i.test(e.message)) errors.push(`decision:${slug}: ${e.message}`);
          }
        }
      } catch (e) {
        errors.push(`decisions.md read: ${e.message}`);
      }
    }

    // ── learnings: parse `- ` bullets out of .claude/memory/learnings.md ──
    const learningsPath = path.join(cwd, '.claude/memory/learnings.md');
    if (fs.existsSync(learningsPath)) {
      try {
        const text = fs.readFileSync(learningsPath, 'utf8');
        const bullets = text.split('\n').filter((l) => /^[-*]\s/.test(l)).map((l) => l.replace(/^[-*]\s+/, '').trim()).filter(Boolean);
        for (const content of bullets) {
          try {
            await createBrainLearning({
              content,
              tags: [],
              source_session: session_id,
              source_project: project,
            });
            learningsCount++;
          } catch (e) {
            // content-hash dedupe — second insert is a no-op
            if (!/duplicate|unique/i.test(e.message)) errors.push(`learning: ${e.message}`);
          }
        }
      } catch (e) {
        errors.push(`learnings.md read: ${e.message}`);
      }
    }

    // ── plan: read .claude/plans/active-plan.md verbatim ──
    const planPath = path.join(cwd, '.claude/plans/active-plan.md');
    if (fs.existsSync(planPath)) {
      try {
        const planText = fs.readFileSync(planPath, 'utf8');
        const objectiveLine = (planText.split('\n').find((l) => /^#\s/.test(l)) || '').replace(/^#\s+/, '').trim();
        const slug = (objectiveLine || `plan-${Date.now()}`).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80);
        try {
          await createBrainPlan({
            slug,
            objective: objectiveLine || 'untitled',
            plan_body: planText,
            status: 'active',
            project,
            session_id,
          });
          plansCount++;
        } catch (e) {
          if (!/duplicate|unique/i.test(e.message)) errors.push(`plan: ${e.message}`);
        }
      } catch (e) {
        errors.push(`active-plan.md read: ${e.message}`);
      }
    }

    // ── always log the compaction event ──
    let compactionId = null;
    try {
      const row = await createBrainCompaction({
        session_id,
        machine,
        project,
        context_percent_before: null,
        decisions_preserved: decisionsCount,
        tasks_preserved: 0,
        plan_preserved: plansCount > 0,
        focus_instruction: focus_instruction || source || 'hook:PreCompact',
      });
      compactionId = row?.id || null;
    } catch (e) {
      errors.push(`compaction log: ${e.message}`);
    }

    return c.json({
      ok: true,
      decisions: decisionsCount,
      plans: plansCount,
      tasks: 0,
      learnings: learningsCount,
      compaction_id: compactionId,
      errors: errors.length ? errors : undefined,
    });
  } catch (e) {
    return c.json({ ok: false, error: e.message }, 500);
  }
});

// ── Router API ─────────────────────────────────────────────────────────────
// HTTP wrappers for the MCP router-tools, so the dashboard and VS Code
// extension can drive the router without going through the MCP transport.
// The underlying tool functions return pre-formatted plain-text tables,
// so success responses use c.text() and only errors fall back to c.json().

// Router writes — loopback-only + origin guard. Protects against DNS-rebinding
// and cross-site POST from browser-visited pages. GETs are allowed cross-origin
// because they are read-only, but state-changing verbs require a same-origin
// Origin header (or no Origin, which means a non-browser client like curl/CLI).
api.use('/router/*', async (c, next) => {
  if (c.req.method === 'GET') return next();
  const origin = c.req.header('origin');
  if (!origin) return next(); // curl / CLI / VS Code ext via node:http — no Origin set
  try {
    const u = new URL(origin);
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
      return c.json({ error: 'forbidden origin' }, 403);
    }
  } catch {
    return c.json({ error: 'invalid origin' }, 400);
  }
  return next();
});

// GET /api/router/usage — usage-windows table as plain text
api.get('/router/usage', async (c) => {
  try {
    return c.text(await tool_usage_status());
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// GET /api/router/accounts — accounts table as plain text
api.get('/router/accounts', async (c) => {
  try {
    return c.text(await tool_account_list());
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// POST /api/router/accounts/use — body: { name }
api.post('/router/accounts/use', async (c) => {
  try {
    const body = await c.req.json();
    const name = body?.name;
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name)) {
      return c.json({ error: 'invalid account name' }, 400);
    }
    return c.text(await tool_account_use({ name }));
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// GET /api/router/status — router state as plain text
api.get('/router/status', async (c) => {
  try {
    return c.text(await tool_route_status());
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// POST /api/router/policy — body: { policy: 'code'|'plan'|'review' }
api.post('/router/policy', async (c) => {
  try {
    const body = await c.req.json();
    const p = body?.policy;
    if (typeof p !== 'string' || !['code', 'plan', 'review'].includes(p)) {
      return c.json({ error: 'invalid policy' }, 400);
    }
    return c.text(await tool_route_set_policy({ policy: p }));
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

// POST /api/router/handoff — body: { reason?, priorSessionId?, cwd? }
api.post('/router/handoff', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));

    // Clamp every field. These values get persisted into .handoff-pending and
    // later rendered into the next session's additionalContext — untrusted
    // content must be bounded in length and shape to prevent prompt injection
    // and breadcrumb-file flooding.
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 256) : '';
    const priorSessionId =
      typeof body.priorSessionId === 'string' &&
      /^[A-Za-z0-9._-]{0,128}$/.test(body.priorSessionId)
        ? body.priorSessionId
        : '';
    let cwd = '';
    if (typeof body.cwd === 'string' && body.cwd.length <= 1024) {
      if (body.cwd === '' || body.cwd.startsWith('/')) {
        cwd = body.cwd;
      } else {
        return c.json({ error: 'cwd must be absolute' }, 400);
      }
    }

    return c.text(await tool_route_handoff({ reason, priorSessionId, cwd }));
  } catch (e) {
    return c.json({ error: e.message }, 500);
  }
});

export default api;
