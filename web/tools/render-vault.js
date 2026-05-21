#!/usr/bin/env node
// render-vault.js — DB → Obsidian markdown vault renderer
//
// Reads the canonical brain_* tables from Neon and writes markdown files
// into $BRAIN_HOME/{decisions,plans,tasks,learnings}. Disk files are a cache;
// the DB always wins on conflict.
//
// Usage:
//   node render-vault.js                 # render everything
//   node render-vault.js --since 2h      # only items updated in the last 2h
//   node render-vault.js --quiet         # suppress per-file logging
//
// Idempotent: only rewrites files whose content actually changed.

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {
  listBrainDecisions,
  listBrainPlans,
  getBrainPlan,
  listBrainTasks,
  listBrainLearnings,
} from '../db.js';

const BRAIN_HOME = process.env.BRAIN_HOME || path.join(os.homedir(), 'VantaBrain');

// ── arg parsing ──────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const QUIET = args.includes('--quiet');
let SINCE = null;

const sinceIdx = args.indexOf('--since');
if (sinceIdx !== -1 && args[sinceIdx + 1]) {
  SINCE = parseSince(args[sinceIdx + 1]);
}

function parseSince(spec) {
  // Accept ISO timestamp or relative shorthand like 30m / 2h / 1d
  const m = String(spec).match(/^(\d+)([smhd])$/);
  if (m) {
    const n = parseInt(m[1], 10);
    const unit = m[2];
    const ms =
      unit === 's' ? n * 1000 :
      unit === 'm' ? n * 60_000 :
      unit === 'h' ? n * 3_600_000 :
      n * 86_400_000;
    return new Date(Date.now() - ms);
  }
  const d = new Date(spec);
  if (isNaN(d.getTime())) return null;
  return d;
}

function log(msg) {
  if (!QUIET) console.log(msg);
}

// ── filesystem helpers ───────────────────────────────────────────────────────

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeWrite(filePath, body) {
  // Idempotent: only write if content differs.
  ensureDir(path.dirname(filePath));
  let existing = null;
  try {
    existing = fs.readFileSync(filePath, 'utf8');
  } catch {
    /* missing — fall through */
  }
  if (existing === body) return false;
  fs.writeFileSync(filePath, body);
  return true;
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * Build a content-derived slug for a learning. The previous scheme used
 * `${date}-${tag}-${hashShort}` which was unique-by-construction but
 * unlinkable: no project page can ever spell `2026-04-07-brain-live-3d5c9449`.
 *
 * Strategy: take the first line of content (which is almost always the
 * topic), strip markdown decoration, slugify, cap to 8 words. Fall back to
 * the first tag if the content is empty or unsluggable. Collision handling
 * is done by the caller (counter suffix per render run).
 */
function learningSlug(content, tags) {
  // Strip just enough markdown that slugify gets clean text. We keep the
  // content INSIDE backticks and emphasis (those usually carry the key
  // identifier), and let slugify collapse all remaining punctuation —
  // including `_` — into single dashes.
  const first = String(content || '').trim().split('\n')[0]
    .replace(/`([^`]+)`/g, '$1')              // unwrap inline code spans
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'); // unwrap md links, keep label
  let slug = slugify(first);
  const words = slug.split('-').filter(Boolean);
  if (words.length > 8) slug = words.slice(0, 8).join('-');
  if (!slug || slug.length < 4) {
    slug = (tags && tags[0]) ? slugify(tags[0]) : 'learning';
  }
  return slug;
}

function isoDateOnly(d) {
  if (!d) return '';
  const date = d instanceof Date ? d : new Date(d);
  return date.toISOString().slice(0, 10);
}

function frontmatter(obj) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push(`${k}: []`);
      } else {
        lines.push(`${k}:`);
        for (const item of v) lines.push(`  - ${item}`);
      }
    } else if (v instanceof Date) {
      lines.push(`${k}: ${v.toISOString()}`);
    } else {
      lines.push(`${k}: ${String(v).replace(/\n/g, ' ')}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

function passesSince(row) {
  if (!SINCE) return true;
  const updated = row.updated_at || row.created_at;
  if (!updated) return true;
  return new Date(updated) >= SINCE;
}

// ── renderers ────────────────────────────────────────────────────────────────

async function renderDecisions() {
  const rows = await listBrainDecisions({ limit: 500 });
  const dir = path.join(BRAIN_HOME, 'decisions');
  let written = 0;

  for (const row of rows) {
    if (!passesSince(row)) continue;
    const fname = `${slugify(row.slug || row.title || row.id)}.md`;
    const fpath = path.join(dir, fname);
    const body =
      frontmatter({
        id: row.id,
        slug: row.slug,
        title: row.title,
        status: row.status,
        project: row.project,
        machine: row.machine,
        session_id: row.session_id,
        tags: row.tags || [],
        created_at: row.created_at,
        updated_at: row.updated_at,
      }) +
      `# ${row.title}\n\n` +
      (row.context ? `## Context\n\n${row.context}\n\n` : '') +
      `## Decision\n\n${row.decision}\n\n` +
      (row.consequences ? `## Consequences\n\n${row.consequences}\n` : '');
    if (safeWrite(fpath, body)) {
      written++;
      log(`  decision: ${fname}`);
    }
  }
  return written;
}

async function renderPlans() {
  const rows = await listBrainPlans({ limit: 200 });
  const dir = path.join(BRAIN_HOME, 'plans');
  let written = 0;

  for (const summary of rows) {
    if (!passesSince(summary)) continue;
    // listBrainPlans returns a summary projection — fetch the full row for plan_body.
    const row = await getBrainPlan(summary.id);
    if (!row) continue;
    const fname = `${slugify(row.slug || row.id)}.md`;
    const fpath = path.join(dir, fname);
    const heading = row.objective ? row.objective.split('\n')[0] : row.slug;
    const body =
      frontmatter({
        id: row.id,
        slug: row.slug,
        status: row.status,
        project: row.project,
        machine: row.machine,
        session_id: row.session_id,
        created_at: row.created_at,
        updated_at: row.updated_at,
        completed_at: row.completed_at,
      }) +
      `# ${heading}\n\n` +
      (row.objective ? `**Objective:** ${row.objective}\n\n` : '') +
      (row.plan_body || '');
    if (safeWrite(fpath, body)) {
      written++;
      log(`  plan: ${fname}`);
    }
  }
  return written;
}

async function renderTasks() {
  const rows = await listBrainTasks({ limit: 1000 });
  const dir = path.join(BRAIN_HOME, 'tasks');

  // Kanban-style aggregate views
  const byStatus = { todo: [], 'in-progress': [], blocked: [], done: [] };
  for (const row of rows) {
    const bucket = byStatus[row.status] || (byStatus[row.status] = []);
    bucket.push(row);
  }

  function fmtRow(row) {
    // brain_tasks.id is a TEXT primary key, e.g. "VB-001" — already the human handle.
    const tag = `[${row.id}]`;
    const pri = row.priority ? ` (${row.priority})` : '';
    const proj = row.project ? ` · ${row.project}` : '';
    return `- ${tag}${pri} ${row.title}${proj}`;
  }

  const active = [
    '# Active Tasks',
    '',
    '## In Progress',
    ...((byStatus['in-progress'] || []).map(fmtRow)),
    '',
    '## Todo',
    ...((byStatus.todo || []).map(fmtRow)),
    '',
    '## Blocked',
    ...((byStatus.blocked || []).map(fmtRow)),
    '',
  ].join('\n');

  const done = [
    '# Done (last 50)',
    '',
    ...((byStatus.done || []).slice(0, 50).map(fmtRow)),
    '',
  ].join('\n');

  let written = 0;
  if (safeWrite(path.join(dir, 'active.md'), active)) {
    written++;
    log('  tasks: active.md');
  }
  if (safeWrite(path.join(dir, 'done.md'), done)) {
    written++;
    log('  tasks: done.md');
  }
  return written;
}

async function renderLearnings() {
  const rows = await listBrainLearnings({ limit: 500 });
  const dir = path.join(BRAIN_HOME, 'learnings');
  let written = 0;

  // Track slug usage within this render run to suffix duplicates (-2, -3…).
  const usedSlugs = new Map();
  // content_hash -> new filename, used by the migration step below to know
  // which old hash-suffixed files have been re-rendered under a new name.
  const newFilenames = new Map();

  for (const row of rows) {
    if (!passesSince(row)) continue;
    const baseSlug = learningSlug(row.content, row.tags);
    const used = usedSlugs.get(baseSlug) || 0;
    const finalSlug = used === 0 ? baseSlug : `${baseSlug}-${used + 1}`;
    usedSlugs.set(baseSlug, used + 1);

    const fname = `${finalSlug}.md`;
    const fpath = path.join(dir, fname);
    const body =
      frontmatter({
        id: row.id,
        source_project: row.source_project,
        source_machine: row.source_machine,
        source_session: row.source_session,
        tags: row.tags || [],
        content_hash: row.content_hash,
        created_at: row.created_at,
      }) +
      `${row.content}\n`;
    if (safeWrite(fpath, body)) {
      written++;
      log(`  learning: ${fname}`);
    }
    if (row.content_hash) newFilenames.set(row.content_hash, fname);
  }

  // ── Migrate old hash-suffixed files ────────────────────────────────────────
  // Files like `2026-04-07-brain-live-3d5c9449.md` were generated by an
  // earlier version of this script. They're stale duplicate cache once we've
  // re-rendered the same DB row under a new linkable slug. Strict match on
  // the OLD filename pattern AND content_hash equality before we delete.
  const OLD_HASH_PATTERN = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+-[a-f0-9]{8}\.md$/;
  let migrated = 0;
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir)) {
      if (!OLD_HASH_PATTERN.test(entry)) continue;
      const fpath = path.join(dir, entry);
      let oldHash = null;
      try {
        const raw = fs.readFileSync(fpath, 'utf8');
        const m = raw.match(/^content_hash:\s*([a-f0-9]+)/m);
        oldHash = m ? m[1] : null;
      } catch {
        continue;
      }
      if (!oldHash) continue;
      const newName = newFilenames.get(oldHash);
      if (!newName || newName === entry) continue;
      try {
        fs.unlinkSync(fpath);
        migrated++;
        log(`  migrated: ${entry} -> ${newName}`);
      } catch (e) {
        log(`  migrate-fail: ${entry}: ${e.message}`);
      }
    }
  }
  if (migrated > 0) log(`  migrated ${migrated} legacy hash-slug files`);

  return written;
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const t0 = Date.now();
  const [d, p, t, l] = await Promise.all([
    renderDecisions(),
    renderPlans(),
    renderTasks(),
    renderLearnings(),
  ]);
  const dt = Date.now() - t0;
  log(`render-vault: decisions=${d} plans=${p} tasks=${t} learnings=${l} (${dt}ms)`);
  // Postgres client keeps the event loop alive — exit explicitly.
  process.exit(0);
}

main().catch((err) => {
  console.error('render-vault failed:', err.message);
  process.exit(1);
});
