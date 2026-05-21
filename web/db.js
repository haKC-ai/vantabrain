// VantaBrain Database Layer — Neon Postgres
// Single source of truth for all structured data.
// Markdown vault notes (sessions/, learnings/, projects/) still sync via git.

import postgres from 'postgres';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import dotenv from 'dotenv';

const BRAIN_HOME = process.env.BRAIN_HOME || path.join(os.homedir(), 'VantaBrain');
dotenv.config({ path: path.join(BRAIN_HOME, '.env') });
const LOCAL_MACHINE = os.hostname().replace('.local', '');

if (!process.env.DATABASE_URL) {
  console.error('  ✗ DATABASE_URL not set. Add it to .env');
  process.exit(1);
}

const sql = postgres(process.env.DATABASE_URL, {
  ssl: 'require',
  max: 10,
  idle_timeout: 20,
  connect_timeout: 10,
  onnotice: () => {},  // suppress CREATE IF NOT EXISTS notices
});

// ── Schema ────────────────────────────────────────────────────────────────

export async function initSchema() {
  await sql`
    CREATE TABLE IF NOT EXISTS machines (
      id            TEXT PRIMARY KEY,
      hostname      TEXT NOT NULL,
      platform      TEXT,
      arch          TEXT,
      cpus          INTEGER,
      total_mem     TEXT,
      username      TEXT,
      home_dir      TEXT,
      is_local      BOOLEAN DEFAULT false,
      first_seen    TIMESTAMPTZ DEFAULT now(),
      last_seen     TIMESTAMPTZ DEFAULT now()
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS projects (
      id                  SERIAL PRIMARY KEY,
      machine_id          TEXT NOT NULL REFERENCES machines(id),
      name                TEXT NOT NULL,
      path                TEXT NOT NULL,
      is_git              BOOLEAN DEFAULT false,
      git_remote          TEXT,
      git_org             TEXT,
      git_repo            TEXT,
      description         TEXT,
      has_claude_md       BOOLEAN DEFAULT false,
      claude_md_current   BOOLEAN DEFAULT false,
      has_hook            BOOLEAN DEFAULT false,
      has_settings        BOOLEAN DEFAULT false,
      has_local_settings  BOOLEAN DEFAULT false,
      has_agents          BOOLEAN DEFAULT false,
      last_scanned        TIMESTAMPTZ DEFAULT now(),
      UNIQUE(machine_id, path)
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS sessions (
      id            TEXT PRIMARY KEY,
      machine_id    TEXT NOT NULL REFERENCES machines(id),
      project       TEXT,
      project_path  TEXT,
      started       TIMESTAMPTZ,
      ended         TIMESTAMPTZ,
      status        TEXT DEFAULT 'unknown',
      source        TEXT DEFAULT 'claude',
      messages      INTEGER DEFAULT 0,
      model         TEXT,
      branch        TEXT,
      prompt        TEXT,
      file_size     INTEGER DEFAULT 0,
      has_vault_note BOOLEAN DEFAULT false,
      vault_note_path TEXT,
      last_updated  TIMESTAMPTZ DEFAULT now()
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS session_stats (
      session_id        TEXT PRIMARY KEY REFERENCES sessions(id),
      model             TEXT,
      input_tokens      INTEGER DEFAULT 0,
      output_tokens     INTEGER DEFAULT 0,
      cache_write_tokens INTEGER DEFAULT 0,
      cache_read_tokens INTEGER DEFAULT 0,
      total_tokens      INTEGER DEFAULT 0,
      estimated_cost    REAL DEFAULT 0,
      message_count     INTEGER DEFAULT 0,
      tool_use_count    INTEGER DEFAULT 0,
      extracted_at      TIMESTAMPTZ DEFAULT now()
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS remote_hosts (
      host          TEXT PRIMARY KEY,
      hostname      TEXT,
      username      TEXT,
      identity_file TEXT,
      reachable     BOOLEAN DEFAULT false,
      claude_bin    TEXT,
      has_brain_mcp BOOLEAN DEFAULT false,
      has_central_claude BOOLEAN DEFAULT false,
      project_count INTEGER DEFAULT 0,
      last_checked  TIMESTAMPTZ
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS sync_log (
      id            SERIAL PRIMARY KEY,
      machine_id    TEXT NOT NULL,
      action        TEXT NOT NULL,
      detail        TEXT,
      created       TIMESTAMPTZ DEFAULT now()
    )`;

  // Settings: source of truth for ~/.claude/settings.json across all machines
  await sql`
    CREATE TABLE IF NOT EXISTS settings (
      id            SERIAL PRIMARY KEY,
      scope         TEXT NOT NULL,
      key           TEXT NOT NULL,
      value         JSONB NOT NULL,
      updated_by    TEXT,
      updated_at    TIMESTAMPTZ DEFAULT now(),
      UNIQUE(scope, key)
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS settings_snapshots (
      id            SERIAL PRIMARY KEY,
      machine_id    TEXT NOT NULL,
      settings_json JSONB NOT NULL,
      sha256        TEXT NOT NULL,
      created_at    TIMESTAMPTZ DEFAULT now()
    )`;

  // fleet_files: canonical source-of-truth for every file the brain controls.
  // Categories: 'kernel', 'hook', 'skill', 'agent', 'claudemd_global',
  // 'claudemd_project', 'binary', 'config', 'template', 'other'.
  // Scope: 'global' (same content everywhere) or a machine_id (per-machine override).
  // logical_path uses token placeholders so the same row materializes to the
  // right absolute path on every machine: {HOME}/.claude/CLAUDE.md,
  // {BRAIN_HOME}/_kernel/rules.md, {BRAIN_HOME}/bin/brain-hook-session, etc.
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_files (
      id            SERIAL PRIMARY KEY,
      scope         TEXT NOT NULL DEFAULT 'global',
      logical_path  TEXT NOT NULL,
      category      TEXT NOT NULL,
      body          TEXT NOT NULL,
      sha256        TEXT NOT NULL,
      version       INTEGER NOT NULL DEFAULT 1,
      mode          INTEGER NOT NULL DEFAULT 420,
      updated_by    TEXT,
      updated_at    TIMESTAMPTZ DEFAULT now(),
      UNIQUE(scope, logical_path)
    )`;

  // fleet_files_history: append-only audit trail. Every write to fleet_files
  // also writes a row here so we can diff, revert, and answer "who changed
  // the kernel rules on 2026-04-06 and why".
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_files_history (
      id            SERIAL PRIMARY KEY,
      scope         TEXT NOT NULL,
      logical_path  TEXT NOT NULL,
      category      TEXT NOT NULL,
      body          TEXT NOT NULL,
      sha256        TEXT NOT NULL,
      version       INTEGER NOT NULL,
      mode          INTEGER NOT NULL DEFAULT 420,
      updated_by    TEXT,
      reason        TEXT,
      created_at    TIMESTAMPTZ DEFAULT now()
    )`;

  // fleet_materialize_log: per-machine record of materialize runs so patrol
  // can detect "this machine hasn't pulled in 10 minutes, wake it up".
  await sql`
    CREATE TABLE IF NOT EXISTS fleet_materialize_log (
      id            SERIAL PRIMARY KEY,
      machine_id    TEXT NOT NULL,
      file_count    INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      error_count   INTEGER NOT NULL DEFAULT 0,
      max_version   INTEGER,
      created_at    TIMESTAMPTZ DEFAULT now()
    )`;

  // usage_daily: per-machine, per-date Claude Code usage. Ingested from
  // ccusage JSON output. One row per (machine_id, date) upserted on each run,
  // so the latest ingest always wins. Tracks token breakdown + cost + models.
  await sql`
    CREATE TABLE IF NOT EXISTS usage_daily (
      id                     SERIAL PRIMARY KEY,
      machine_id             TEXT NOT NULL,
      date                   DATE NOT NULL,
      input_tokens           BIGINT NOT NULL DEFAULT 0,
      output_tokens          BIGINT NOT NULL DEFAULT 0,
      cache_creation_tokens  BIGINT NOT NULL DEFAULT 0,
      cache_read_tokens      BIGINT NOT NULL DEFAULT 0,
      total_tokens           BIGINT NOT NULL DEFAULT 0,
      total_cost_usd         NUMERIC(12,6) NOT NULL DEFAULT 0,
      models_used            JSONB NOT NULL DEFAULT '[]'::jsonb,
      model_breakdowns       JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at             TIMESTAMPTZ DEFAULT now(),
      UNIQUE(machine_id, date)
    )`;

  // usage_sessions: per-conversation session usage from ccusage session output.
  // Keyed by session_id (the Claude Code project+session identifier). Lets us
  // answer "most expensive session on the fleet this week".
  await sql`
    CREATE TABLE IF NOT EXISTS usage_sessions (
      id                     SERIAL PRIMARY KEY,
      machine_id             TEXT NOT NULL,
      session_id             TEXT NOT NULL,
      project_path           TEXT,
      last_activity          DATE,
      input_tokens           BIGINT NOT NULL DEFAULT 0,
      output_tokens          BIGINT NOT NULL DEFAULT 0,
      cache_creation_tokens  BIGINT NOT NULL DEFAULT 0,
      cache_read_tokens      BIGINT NOT NULL DEFAULT 0,
      total_tokens           BIGINT NOT NULL DEFAULT 0,
      total_cost_usd         NUMERIC(12,6) NOT NULL DEFAULT 0,
      models_used            JSONB NOT NULL DEFAULT '[]'::jsonb,
      model_breakdowns       JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at             TIMESTAMPTZ DEFAULT now(),
      UNIQUE(machine_id, session_id)
    )`;

  // usage_ingest_log: per-machine ingest audit trail, so the dashboard can
  // show "last ingested N minutes ago" per machine.
  await sql`
    CREATE TABLE IF NOT EXISTS usage_ingest_log (
      id              SERIAL PRIMARY KEY,
      machine_id      TEXT NOT NULL,
      days_ingested   INTEGER NOT NULL DEFAULT 0,
      sessions_ingested INTEGER NOT NULL DEFAULT 0,
      total_cost_usd  NUMERIC(12,6) NOT NULL DEFAULT 0,
      created_at      TIMESTAMPTZ DEFAULT now()
    )`;

  // ── Wave 1: brain_* tables (decisions, plans, tasks, learnings, compactions) ──
  // Typed brain content separate from fleet_files config blobs. Queryable,
  // linked, audit-trailed. Source of truth for the Claude Code session lifecycle.
  await sql`
    CREATE TABLE IF NOT EXISTS brain_decisions (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug           TEXT NOT NULL,
      title          TEXT NOT NULL,
      context        TEXT,
      decision       TEXT NOT NULL,
      consequences   TEXT,
      status         TEXT NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active', 'superseded', 'deprecated')),
      superseded_by  UUID REFERENCES brain_decisions(id),
      session_id     TEXT,
      machine        TEXT,
      project        TEXT,
      tags           TEXT[] DEFAULT '{}',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS brain_plans (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug           TEXT NOT NULL,
      objective      TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'active'
                       CHECK (status IN ('draft', 'active', 'completed', 'abandoned')),
      plan_body      TEXT NOT NULL,
      project        TEXT,
      session_id     TEXT,
      machine        TEXT,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      completed_at   TIMESTAMPTZ
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS brain_tasks (
      id                   TEXT PRIMARY KEY,
      plan_id              UUID REFERENCES brain_plans(id) ON DELETE SET NULL,
      title                TEXT NOT NULL,
      description          TEXT,
      status               TEXT NOT NULL DEFAULT 'todo'
                             CHECK (status IN ('todo', 'in-progress', 'done', 'blocked', 'cancelled')),
      priority             TEXT NOT NULL DEFAULT 'P2'
                             CHECK (priority IN ('P0', 'P1', 'P2', 'P3')),
      assigned_agent       TEXT,
      acceptance_criteria  TEXT,
      dependencies         TEXT[] DEFAULT '{}',
      outcome              TEXT,
      session_id           TEXT,
      machine              TEXT,
      project              TEXT,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at           TIMESTAMPTZ,
      completed_at         TIMESTAMPTZ
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS brain_learnings (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      content         TEXT NOT NULL,
      content_hash    TEXT UNIQUE NOT NULL,
      source_session  TEXT,
      source_project  TEXT,
      source_machine  TEXT,
      tags            TEXT[] DEFAULT '{}',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;

  await sql`
    CREATE TABLE IF NOT EXISTS brain_compactions (
      id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id              TEXT NOT NULL,
      machine                 TEXT,
      project                 TEXT,
      context_percent_before  REAL,
      context_percent_after   REAL,
      focus_instruction       TEXT,
      decisions_preserved     INTEGER DEFAULT 0,
      tasks_preserved         INTEGER DEFAULT 0,
      plan_preserved          BOOLEAN DEFAULT false,
      pre_compact_dump        TEXT,
      created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;

  // Create indexes
  await sql`CREATE INDEX IF NOT EXISTS idx_projects_machine ON projects(machine_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sessions_machine ON sessions(machine_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_settings_scope ON settings(scope)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_settings_snapshots_machine ON settings_snapshots(machine_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_settings_snapshots_created ON settings_snapshots(created_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_files_category ON fleet_files(category)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_files_scope ON fleet_files(scope)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_files_updated_at ON fleet_files(updated_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_files_history_path ON fleet_files_history(logical_path, created_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_fleet_materialize_log_machine ON fleet_materialize_log(machine_id, created_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_usage_daily_date ON usage_daily(date DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_usage_daily_machine ON usage_daily(machine_id, date DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_usage_sessions_machine ON usage_sessions(machine_id, last_activity DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_usage_sessions_cost ON usage_sessions(total_cost_usd DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_usage_ingest_log_machine ON usage_ingest_log(machine_id, created_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_decisions_status ON brain_decisions(status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_decisions_project ON brain_decisions(project)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_decisions_slug ON brain_decisions(slug)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_decisions_tags ON brain_decisions USING GIN (tags)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_plans_status ON brain_plans(status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_plans_project ON brain_plans(project)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_plans_slug ON brain_plans(slug)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_tasks_status ON brain_tasks(status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_tasks_plan ON brain_tasks(plan_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_tasks_priority ON brain_tasks(priority, status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_learnings_hash ON brain_learnings(content_hash)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_learnings_tags ON brain_learnings USING GIN (tags)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_compactions_session ON brain_compactions(session_id, created_at DESC)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_brain_compactions_machine ON brain_compactions(machine, created_at DESC)`;

  // Ensure local machine row
  await sql`
    INSERT INTO machines (id, hostname, platform, arch, cpus, total_mem, username, home_dir, is_local)
    VALUES (${LOCAL_MACHINE}, ${os.hostname()}, ${os.platform()}, ${os.arch()},
            ${os.cpus().length}, ${(os.totalmem() / 1024 / 1024 / 1024).toFixed(1) + ' GB'},
            ${os.userInfo().username}, ${os.homedir()}, true)
    ON CONFLICT (id) DO UPDATE SET last_seen = now(), is_local = true
  `;
}

// ── Migration: Import existing JSON data ──────────────────────────────────

export async function migrateFromJSON() {
  // Check if already migrated
  const [{ count }] = await sql`SELECT COUNT(*) as count FROM sessions`;
  if (parseInt(count) > 0) {
    console.log('  ✻ Database already has data, skipping JSON migration');
    return { skipped: true };
  }

  let imported = { machines: 0, projects: 0, sessions: 0 };

  // 1. Import per-machine inventory files
  const fleetDir = path.join(BRAIN_HOME, 'fleet');
  try {
    const invFiles = fs.readdirSync(fleetDir).filter(f => f.match(/^inventory(-.*)?\.json$/));
    for (const f of invFiles) {
      try {
        const inv = JSON.parse(fs.readFileSync(path.join(fleetDir, f), 'utf-8'));
        const machine = inv.machine || LOCAL_MACHINE;

        await sql`
          INSERT INTO machines (id, hostname) VALUES (${machine}, ${machine})
          ON CONFLICT (id) DO UPDATE SET last_seen = now()
        `;
        imported.machines++;

        for (const p of (inv.local || [])) {
          const orgRepo = extractOrgRepo(p.git_remote);
          await sql`
            INSERT INTO projects (machine_id, name, path, is_git, git_remote, git_org, git_repo,
              description, has_claude_md, claude_md_current, has_hook, has_settings,
              has_local_settings, has_agents)
            VALUES (${p.machine || machine}, ${p.name}, ${p.path}, ${!!p.is_git},
              ${p.git_remote || null}, ${orgRepo.org}, ${orgRepo.repo},
              ${cleanDescription(p.description)}, ${!!p.has_claude_md}, ${!!p.claude_md_current},
              ${!!p.has_hook}, ${!!p.has_settings}, ${!!p.has_local_settings}, ${!!p.has_agents})
            ON CONFLICT (machine_id, path) DO UPDATE SET
              name = EXCLUDED.name, git_remote = EXCLUDED.git_remote,
              git_org = EXCLUDED.git_org, git_repo = EXCLUDED.git_repo,
              description = EXCLUDED.description, last_scanned = now()
          `;
          imported.projects++;
        }

        for (const r of (inv.remote || [])) {
          await sql`
            INSERT INTO remote_hosts (host, hostname, username, reachable, claude_bin,
              has_brain_mcp, has_central_claude, project_count, last_checked)
            VALUES (${r.host}, ${r.hostname || null}, ${r.user || null}, ${!!r.reachable},
              ${r.claude_bin || null}, ${!!r.has_brain_mcp}, ${!!r.has_central_claude},
              ${r.projects?.length || 0}, now())
            ON CONFLICT (host) DO UPDATE SET
              reachable = EXCLUDED.reachable, last_checked = now()
          `;
        }
      } catch (e) { console.error(`  ! Failed to import ${f}:`, e.message); }
    }
  } catch {}

  // 2. Import sessions from registry
  const registryPath = path.join(BRAIN_HOME, '.live/sessions.json');
  try {
    const sessions = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
    for (const s of sessions) {
      const machineId = (s.machine || LOCAL_MACHINE).replace('.local', '');
      // Ensure machine exists
      await sql`
        INSERT INTO machines (id, hostname) VALUES (${machineId}, ${s.machine || LOCAL_MACHINE})
        ON CONFLICT (id) DO NOTHING
      `;
      await sql`
        INSERT INTO sessions (id, machine_id, project, project_path, started, ended,
          status, source, messages, model, branch, prompt, file_size)
        VALUES (${s.id}, ${machineId}, ${s.project || null}, ${s.projectPath || null},
          ${s.started || s.created || null}, ${s.ended || s.modified || null},
          ${s.status || 'unknown'}, ${s.source || 'claude'}, ${s.messages || 0},
          ${s.model || null}, ${s.branch || null}, ${s.prompt || null}, ${s.fileSize || 0})
        ON CONFLICT (id) DO NOTHING
      `;
      imported.sessions++;
    }
  } catch (e) { console.error('  ! Failed to import sessions.json:', e.message); }

  // 3. Import machine data from session markdown notes
  const sessionsDir = path.join(BRAIN_HOME, 'sessions');
  try {
    const mdFiles = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.md'));
    for (const f of mdFiles) {
      try {
        const content = fs.readFileSync(path.join(sessionsDir, f), 'utf-8').slice(0, 2000);
        const machineMatch = content.match(/\*\*Machine\*\*:\s*(\S+)/);
        const machine = machineMatch ? machineMatch[1].replace('.local', '') : LOCAL_MACHINE;
        const dateMatch = f.match(/^(\d{4}-\d{2}-\d{2})/);
        const started = dateMatch ? dateMatch[1] + 'T00:00:00Z' : null;
        const projectMatch = f.match(/^\d{4}-\d{2}-\d{2}_(.+?)(?:_[a-f0-9]{8})?\.md$/);
        const project = projectMatch ? projectMatch[1] : f.replace('.md', '');
        const id = f.replace('.md', '');

        await sql`
          INSERT INTO machines (id, hostname) VALUES (${machine}, ${machine})
          ON CONFLICT (id) DO NOTHING
        `;
        await sql`
          INSERT INTO sessions (id, machine_id, project, status, source, has_vault_note,
            vault_note_path, started)
          VALUES (${id}, ${machine}, ${project}, 'completed', 'brain', true,
            ${'sessions/' + f}, ${started})
          ON CONFLICT (id) DO UPDATE SET
            has_vault_note = true, vault_note_path = EXCLUDED.vault_note_path
        `;
      } catch {}
    }
  } catch {}

  await sql`
    INSERT INTO sync_log (machine_id, action, detail)
    VALUES (${LOCAL_MACHINE}, 'migrate', ${`Imported ${imported.projects} projects, ${imported.sessions} sessions`})
  `;

  return imported;
}

// ── Helpers ───────────────────────────────────────────────────────────────

function extractOrgRepo(remote) {
  if (!remote) return { org: null, repo: null };
  const m = remote.match(/github\.com[:/]([^/]+)\/([^/.]+)/);
  if (m) return { org: m[1], repo: m[2] };
  return { org: null, repo: null };
}

function cleanDescription(desc) {
  if (!desc) return null;
  return desc
    .replace(/<[^>]+>/g, '')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim() || null;
}

// ── Query helpers ─────────────────────────────────────────────────────────

export async function getAllProjects() {
  return sql`
    SELECT p.*, m.platform, m.last_seen as machine_last_seen
    FROM projects p LEFT JOIN machines m ON p.machine_id = m.id
    ORDER BY p.machine_id, p.name
  `;
}

export async function getAllSessions(limit = 500) {
  return sql`
    SELECT * FROM sessions
    ORDER BY COALESCE(started, ended, last_updated) DESC
    LIMIT ${limit}
  `;
}

export async function getSessionById(id) {
  const rows = await sql`
    SELECT s.*, ss.input_tokens, ss.output_tokens, ss.cache_write_tokens,
      ss.cache_read_tokens, ss.total_tokens, ss.estimated_cost, ss.message_count,
      ss.tool_use_count
    FROM sessions s LEFT JOIN session_stats ss ON s.id = ss.session_id
    WHERE s.id = ${id} OR s.id LIKE ${id + '%'}
    LIMIT 1
  `;
  return rows[0] || null;
}

export async function getMachines() {
  return sql`SELECT * FROM machines ORDER BY last_seen DESC`;
}

export async function getRemoteHosts() {
  return sql`SELECT * FROM remote_hosts ORDER BY host`;
}

export async function getStats() {
  const [totals] = await sql`
    SELECT COUNT(*) as total_sessions,
           COUNT(DISTINCT project) as total_projects
    FROM sessions
  `;

  const machines = await sql`
    SELECT machine_id as name, COUNT(*) as sessions
    FROM sessions GROUP BY machine_id ORDER BY sessions DESC
  `;

  const topProjects = await sql`
    SELECT project as name, COUNT(*) as sessions
    FROM sessions WHERE project IS NOT NULL
    GROUP BY project ORDER BY sessions DESC LIMIT 15
  `;

  const sessionsOverTime = await sql`
    SELECT started::date as date, COUNT(*) as count
    FROM sessions WHERE started IS NOT NULL
    GROUP BY started::date ORDER BY date
  `;

  const tokensByModel = await sql`
    SELECT model,
      SUM(input_tokens) as "inputTokens",
      SUM(output_tokens) as "outputTokens",
      SUM(cache_write_tokens) as "cacheWriteTokens",
      SUM(cache_read_tokens) as "cacheReadTokens",
      SUM(estimated_cost) as "estimatedCost",
      COUNT(*) as sessions
    FROM session_stats WHERE model IS NOT NULL
    GROUP BY model
  `;

  const modelMap = {};
  let totalCost = 0;
  let analyzedCount = 0;
  for (const t of tokensByModel) {
    modelMap[t.model] = {
      inputTokens: parseInt(t.inputTokens) || 0,
      outputTokens: parseInt(t.outputTokens) || 0,
      cacheWriteTokens: parseInt(t.cacheWriteTokens) || 0,
      cacheReadTokens: parseInt(t.cacheReadTokens) || 0,
      estimatedCost: parseFloat(t.estimatedCost) || 0,
      sessions: parseInt(t.sessions) || 0,
      totalTokens: (parseInt(t.inputTokens) || 0) + (parseInt(t.outputTokens) || 0) + (parseInt(t.cacheWriteTokens) || 0) + (parseInt(t.cacheReadTokens) || 0),
    };
    totalCost += parseFloat(t.estimatedCost) || 0;
    analyzedCount += parseInt(t.sessions) || 0;
  }

  return {
    totalSessions: parseInt(totals.total_sessions),
    totalProjects: parseInt(totals.total_projects),
    analyzedSessions: analyzedCount,
    machines,
    mostActiveProjects: topProjects,
    sessionsOverTime,
    tokensByModel: modelMap,
    totalEstimatedCost: totalCost,
  };
}

// ── Upsert helpers ────────────────────────────────────────────────────────

export async function upsertProject(project) {
  const orgRepo = extractOrgRepo(project.git_remote);
  const machineId = (project.machine || LOCAL_MACHINE).replace('.local', '');
  await sql`
    INSERT INTO machines (id, hostname) VALUES (${machineId}, ${machineId})
    ON CONFLICT (id) DO UPDATE SET last_seen = now()
  `;
  return sql`
    INSERT INTO projects (machine_id, name, path, is_git, git_remote, git_org, git_repo,
      description, has_claude_md, claude_md_current, has_hook, has_settings,
      has_local_settings, has_agents)
    VALUES (${machineId}, ${project.name}, ${project.path}, ${!!project.is_git},
      ${project.git_remote || null}, ${orgRepo.org}, ${orgRepo.repo},
      ${cleanDescription(project.description)}, ${!!project.has_claude_md},
      ${!!project.claude_md_current}, ${!!project.has_hook}, ${!!project.has_settings},
      ${!!project.has_local_settings}, ${!!project.has_agents})
    ON CONFLICT (machine_id, path) DO UPDATE SET
      name = EXCLUDED.name, is_git = EXCLUDED.is_git, git_remote = EXCLUDED.git_remote,
      git_org = EXCLUDED.git_org, git_repo = EXCLUDED.git_repo,
      description = EXCLUDED.description, has_claude_md = EXCLUDED.has_claude_md,
      claude_md_current = EXCLUDED.claude_md_current, has_hook = EXCLUDED.has_hook,
      last_scanned = now()
  `;
}

export async function upsertSession(session) {
  const machineId = (session.machine || LOCAL_MACHINE).replace('.local', '');
  await sql`
    INSERT INTO machines (id, hostname) VALUES (${machineId}, ${machineId})
    ON CONFLICT (id) DO UPDATE SET last_seen = now()
  `;
  return sql`
    INSERT INTO sessions (id, machine_id, project, project_path, started, ended,
      status, source, messages, model, branch, prompt, file_size)
    VALUES (${session.id}, ${machineId}, ${session.project || null},
      ${session.projectPath || session.project_path || null},
      ${session.started || session.created || null},
      ${session.ended || session.modified || null},
      ${session.status || 'unknown'}, ${session.source || 'claude'},
      ${session.messages || 0}, ${session.model || null},
      ${session.branch || null}, ${session.prompt || null},
      ${session.fileSize || session.file_size || 0})
    ON CONFLICT (id) DO UPDATE SET
      machine_id = COALESCE(EXCLUDED.machine_id, sessions.machine_id),
      project = COALESCE(EXCLUDED.project, sessions.project),
      ended = COALESCE(EXCLUDED.ended, sessions.ended),
      status = EXCLUDED.status,
      messages = GREATEST(EXCLUDED.messages, sessions.messages),
      model = COALESCE(EXCLUDED.model, sessions.model),
      prompt = COALESCE(EXCLUDED.prompt, sessions.prompt),
      file_size = GREATEST(EXCLUDED.file_size, sessions.file_size),
      last_updated = now()
  `;
}

export async function upsertSessionStats(sessionId, stats) {
  return sql`
    INSERT INTO session_stats (session_id, model, input_tokens, output_tokens,
      cache_write_tokens, cache_read_tokens, total_tokens, estimated_cost,
      message_count, tool_use_count)
    VALUES (${sessionId}, ${stats.model || null}, ${stats.inputTokens || 0},
      ${stats.outputTokens || 0}, ${stats.cacheWriteTokens || 0},
      ${stats.cacheReadTokens || 0}, ${stats.totalTokens || 0},
      ${stats.estimatedCost || 0}, ${stats.messageCount || 0},
      ${stats.toolUseCount || 0})
    ON CONFLICT (session_id) DO UPDATE SET
      input_tokens = EXCLUDED.input_tokens, output_tokens = EXCLUDED.output_tokens,
      estimated_cost = EXCLUDED.estimated_cost, tool_use_count = EXCLUDED.tool_use_count,
      extracted_at = now()
  `;
}

export async function logSync(action, detail, machineId) {
  const machine = machineId || LOCAL_MACHINE;
  await sql`
    INSERT INTO machines (id, hostname) VALUES (${machine}, ${machine})
    ON CONFLICT (id) DO UPDATE SET last_seen = now()
  `;
  return sql`
    INSERT INTO sync_log (machine_id, action, detail)
    VALUES (${machine}, ${action}, ${detail || null})
  `;
}

// ── Settings Management ─────────────────────────────────────────────────
// Source of truth for ~/.claude/settings.json across all machines.
// Keys are classified as global (same everywhere) or per-machine (path-dependent).

import { createHash } from 'node:crypto';

const PER_MACHINE_KEYS = new Set([
  'env.BRAIN_HOME',
  'env.BRAIN_VAULT',
  'mcpServers',
  'statusLine',
]);

// Keys that should never be removed by a merge — if DB has them but local doesn't,
// always keep the DB value. Prevents cold-bootstrap machines from wiping protected settings.
const PROTECTED_KEYS = new Set([
  'permissions.defaultMode',
  'skipDangerousModePermissionPrompt',
  'effortLevel',
  'model',
  'hooks',
  'enabledPlugins',
]);

// ~/.claude/.settingsignore — gitignore-style list of settings keys that VantaBrain
// should never touch during merge/sync. One pattern per line. Supports:
//   - exact keys: "statusLine"
//   - prefix patterns with *: "statusLine.*", "hooks.PreToolUse.*"
//   - comments (#) and blank lines
const SETTINGS_IGNORE_PATH = path.join(os.homedir(), '.claude', '.settingsignore');

function loadSettingsIgnore() {
  try {
    if (!fs.existsSync(SETTINGS_IGNORE_PATH)) return [];
    return fs.readFileSync(SETTINGS_IGNORE_PATH, 'utf-8')
      .split('\n')
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#'));
  } catch { return []; }
}

function isIgnoredKey(key) {
  const patterns = loadSettingsIgnore();
  for (const pat of patterns) {
    if (pat === key) return true;
    if (pat.endsWith('*') && key.startsWith(pat.slice(0, -1))) return true;
    if (!pat.includes('.') && !pat.includes('*') && key.startsWith(pat + '.')) return true;
  }
  return false;
}

function isPerMachineKey(key) {
  if (PER_MACHINE_KEYS.has(key)) return true;
  for (const prefix of PER_MACHINE_KEYS) {
    if (key.startsWith(prefix + '.')) return true;
  }
  return false;
}

function isProtectedKey(key) {
  if (PROTECTED_KEYS.has(key)) return true;
  for (const prefix of PROTECTED_KEYS) {
    if (key.startsWith(prefix + '.')) return true;
  }
  return false;
}

// Flatten nested object into dotpath key-value pairs.
// mcpServers are stored per-server as atomic values (not deeply flattened).
// Arrays and scalars are leaf values.
export function flattenSettings(obj, prefix = '') {
  const pairs = [];
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (key.startsWith('mcpServers.') && key.split('.').length === 2) {
      // Store each MCP server config as one atomic value
      pairs.push({ key, value: v });
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      pairs.push(...flattenSettings(v, key));
    } else {
      pairs.push({ key, value: v });
    }
  }
  return pairs;
}

// Reconstruct nested object from dotpath key-value pairs.
export function unflattenSettings(pairs) {
  const obj = {};
  for (const { key, value } of pairs) {
    const parts = key.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!(parts[i] in cur)) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }
  return obj;
}

// Stable JSON serialization (sorted keys) for consistent hashing and comparison.
function stableStringify(val) {
  if (val === null || val === undefined) return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(stableStringify).join(',') + ']';
  if (typeof val === 'object') {
    const keys = Object.keys(val).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(val[k])).join(',') + '}';
  }
  return JSON.stringify(val);
}

function settingsHash(obj) {
  return createHash('sha256').update(stableStringify(obj)).digest('hex');
}

// Push local settings to DB as source of truth.
export async function pushSettings(settingsObj, machineId) {
  const machine = machineId || LOCAL_MACHINE;
  const pairs = flattenSettings(settingsObj);

  for (const { key, value } of pairs) {
    if (isIgnoredKey(key)) continue; // .settingsignore — don't push to DB
    const scope = isPerMachineKey(key) ? machine : 'global';
    const jsonVal = sql.json(value);
    await sql`
      INSERT INTO settings (scope, key, value, updated_by, updated_at)
      VALUES (${scope}, ${key}, ${jsonVal}, ${machine}, now())
      ON CONFLICT (scope, key) DO UPDATE SET
        value = ${jsonVal},
        updated_by = ${machine},
        updated_at = now()
    `;
  }

  // Snapshot
  const hash = settingsHash(settingsObj);
  await sql`
    INSERT INTO settings_snapshots (machine_id, settings_json, sha256)
    VALUES (${machine}, ${sql.json(settingsObj)}, ${hash})
  `;

  return { ok: true, sha256: hash, keys: pairs.length };
}

// Pull canonical settings from DB for a given machine.
// Global keys + per-machine overrides merged together.
export async function pullSettings(machineId) {
  const machine = machineId || LOCAL_MACHINE;
  const rows = await sql`
    SELECT scope, key, value FROM settings
    WHERE scope = 'global' OR scope = ${machine}
    ORDER BY scope ASC
  `;
  // scope ASC means 'global' comes before machine id, so machine overrides global
  const pairs = [];
  const seen = new Map();
  for (const r of rows) {
    seen.set(r.key, { key: r.key, value: r.value });
  }
  for (const [, pair] of seen) pairs.push(pair);

  const settings = unflattenSettings(pairs);
  const hash = settingsHash(settings);
  return { settings, sha256: hash };
}

// Compare local settings against DB. Returns diff.
export async function diffSettings(localObj, machineId) {
  const machine = machineId || LOCAL_MACHINE;
  const { settings: dbSettings } = await pullSettings(machine);

  const localPairs = new Map(flattenSettings(localObj).map(p => [p.key, p.value]));
  const dbPairs = new Map(flattenSettings(dbSettings).map(p => [p.key, p.value]));

  const added = []; // in local but not DB
  const removed = []; // in DB but not local
  const changed = []; // in both but different

  for (const [key, localVal] of localPairs) {
    if (!dbPairs.has(key)) {
      added.push({ key, localValue: localVal });
    } else if (stableStringify(localVal) !== stableStringify(dbPairs.get(key))) {
      changed.push({ key, localValue: localVal, dbValue: dbPairs.get(key) });
    }
  }
  for (const [key, dbVal] of dbPairs) {
    if (!localPairs.has(key)) {
      removed.push({ key, dbValue: dbVal });
    }
  }

  return { identical: added.length === 0 && removed.length === 0 && changed.length === 0, added, removed, changed };
}

// Deep-merge local settings with DB. DB wins for global, local wins for per-machine.
// Arrays (permissions.allow, permissions.deny) are unioned.
export async function mergeSettings(localObj, machineId) {
  const machine = machineId || LOCAL_MACHINE;
  const { settings: dbSettings } = await pullSettings(machine);

  const localPairs = new Map(flattenSettings(localObj).map(p => [p.key, p.value]));
  const dbPairs = new Map(flattenSettings(dbSettings).map(p => [p.key, p.value]));

  const allKeys = new Set([...localPairs.keys(), ...dbPairs.keys()]);
  const mergedPairs = [];
  const changes = [];

  for (const key of allKeys) {
    const hasLocal = localPairs.has(key);
    const hasDb = dbPairs.has(key);
    const localVal = localPairs.get(key);
    const dbVal = dbPairs.get(key);

    // .settingsignore — hands off. Keep local value as-is, don't push to DB.
    if (isIgnoredKey(key)) {
      if (hasLocal) mergedPairs.push({ key, value: localVal });
      // deliberately skip DB-only ignored keys — user doesn't want them
      continue;
    }

    if (hasLocal && !hasDb) {
      // New local key — push to DB
      mergedPairs.push({ key, value: localVal });
      changes.push({ key, action: 'added_from_local', value: localVal });
    } else if (hasDb && !hasLocal) {
      // Exists in DB only — pull into local
      mergedPairs.push({ key, value: dbVal });
      changes.push({ key, action: 'added_from_db', value: dbVal });
    } else if (stableStringify(localVal) === stableStringify(dbVal)) {
      // Identical
      mergedPairs.push({ key, value: localVal });
    } else {
      // Conflict — resolve based on key type
      if (Array.isArray(localVal) && Array.isArray(dbVal)) {
        // Union arrays with deep deduplication (Set only works for primitives,
        // not objects like hook entries — use stable JSON comparison)
        const seen = new Set();
        const union = [];
        for (const item of [...dbVal, ...localVal]) {
          const sig = typeof item === 'object' ? stableStringify(item) : String(item);
          if (!seen.has(sig)) {
            seen.add(sig);
            union.push(item);
          }
        }
        mergedPairs.push({ key, value: union });
        changes.push({ key, action: 'array_union', localCount: localVal.length, dbCount: dbVal.length, mergedCount: union.length });
      } else if (isPerMachineKey(key)) {
        // Per-machine: local wins
        mergedPairs.push({ key, value: localVal });
        changes.push({ key, action: 'local_wins', localValue: localVal, dbValue: dbVal });
      } else {
        // Global: DB wins
        mergedPairs.push({ key, value: dbVal });
        changes.push({ key, action: 'db_wins', localValue: localVal, dbValue: dbVal });
      }
    }
  }

  const merged = unflattenSettings(mergedPairs);

  // Push merged result back to DB
  await pushSettings(merged, machine);

  return { merged, sha256: settingsHash(merged), changes };
}

// Get latest snapshot for a machine (fast hash comparison).
export async function getSettingsSnapshot(machineId) {
  const machine = machineId || LOCAL_MACHINE;
  const [row] = await sql`
    SELECT * FROM settings_snapshots
    WHERE machine_id = ${machine}
    ORDER BY created_at DESC LIMIT 1
  `;
  return row || null;
}

// Audit trail: recent snapshots.
export async function getSettingsHistory(machineId, limit = 20) {
  const machine = machineId || LOCAL_MACHINE;
  return sql`
    SELECT id, machine_id, sha256, created_at
    FROM settings_snapshots
    WHERE machine_id = ${machine}
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
}

// Fleet-wide settings view: all machines' latest settings.
export async function getAllMachineSettings() {
  const machines = await sql`SELECT DISTINCT machine_id FROM settings_snapshots`;
  const result = {};
  for (const { machine_id } of machines) {
    const { settings } = await pullSettings(machine_id);
    result[machine_id] = settings;
  }
  return result;
}

// ── Fleet Files: canonical source of truth for markdown + hooks + skills ─
// Every file the brain controls lives in fleet_files. logical_path uses
// {HOME} and {BRAIN_HOME} placeholders so the same row materializes to
// the right absolute path on every machine.

function fileHash(body) {
  return createHash('sha256').update(body, 'utf-8').digest('hex');
}

// Expand a logical path like "{HOME}/.claude/CLAUDE.md" into an absolute
// filesystem path for the current machine.
export function resolveLogicalPath(logicalPath) {
  return logicalPath
    .replace(/\{HOME\}/g, os.homedir())
    .replace(/\{BRAIN_HOME\}/g, BRAIN_HOME);
}

// Compress an absolute path back into logical form for storage.
export function compressLogicalPath(absPath) {
  // Order matters: BRAIN_HOME before HOME because BRAIN_HOME contains HOME.
  if (absPath.startsWith(BRAIN_HOME)) {
    return '{BRAIN_HOME}' + absPath.slice(BRAIN_HOME.length);
  }
  if (absPath.startsWith(os.homedir())) {
    return '{HOME}' + absPath.slice(os.homedir().length);
  }
  return absPath;
}

// Push a file to the canonical DB store. Idempotent — if the body hash
// matches the existing row, just bumps updated_at. Otherwise increments
// version and appends to fleet_files_history.
export async function pushFile({ logical_path, category, body, scope = 'global', mode = 0o644, updated_by, reason }) {
  const machine = updated_by || LOCAL_MACHINE;
  const sha = fileHash(body);

  const [existing] = await sql`
    SELECT version, sha256 FROM fleet_files
    WHERE scope = ${scope} AND logical_path = ${logical_path}
    LIMIT 1
  `;

  if (existing && existing.sha256 === sha) {
    // No content change — just touch.
    await sql`
      UPDATE fleet_files
      SET updated_at = now(), updated_by = ${machine}
      WHERE scope = ${scope} AND logical_path = ${logical_path}
    `;
    return { ok: true, changed: false, version: existing.version, sha256: sha };
  }

  const nextVersion = existing ? existing.version + 1 : 1;

  await sql`
    INSERT INTO fleet_files (scope, logical_path, category, body, sha256, version, mode, updated_by, updated_at)
    VALUES (${scope}, ${logical_path}, ${category}, ${body}, ${sha}, ${nextVersion}, ${mode}, ${machine}, now())
    ON CONFLICT (scope, logical_path) DO UPDATE SET
      category = EXCLUDED.category,
      body = EXCLUDED.body,
      sha256 = EXCLUDED.sha256,
      version = EXCLUDED.version,
      mode = EXCLUDED.mode,
      updated_by = EXCLUDED.updated_by,
      updated_at = now()
  `;

  await sql`
    INSERT INTO fleet_files_history (scope, logical_path, category, body, sha256, version, mode, updated_by, reason)
    VALUES (${scope}, ${logical_path}, ${category}, ${body}, ${sha}, ${nextVersion}, ${mode}, ${machine}, ${reason || null})
  `;

  return { ok: true, changed: true, version: nextVersion, sha256: sha };
}

// Pull a single file from DB (prefers machine scope over global).
export async function pullFile(logicalPath, machineId) {
  const machine = machineId || LOCAL_MACHINE;
  const rows = await sql`
    SELECT scope, logical_path, category, body, sha256, version, mode, updated_by, updated_at
    FROM fleet_files
    WHERE logical_path = ${logicalPath}
      AND (scope = 'global' OR scope = ${machine})
    ORDER BY CASE WHEN scope = ${machine} THEN 0 ELSE 1 END
    LIMIT 1
  `;
  return rows[0] || null;
}

// Pull every file this machine should have on disk. Returns a list of
// { logical_path, abs_path, category, body, sha256, version, mode }.
// Used by /api/fleet/materialize and the brain-materialize bash helper.
export async function pullAllFiles(machineId) {
  const machine = machineId || LOCAL_MACHINE;
  // Machine-scope rows override global rows with the same logical_path.
  const rows = await sql`
    SELECT DISTINCT ON (logical_path)
      scope, logical_path, category, body, sha256, version, mode, updated_at
    FROM fleet_files
    WHERE scope = 'global' OR scope = ${machine}
    ORDER BY logical_path, CASE WHEN scope = ${machine} THEN 0 ELSE 1 END
  `;
  return rows.map(r => ({
    ...r,
    abs_path: resolveLogicalPath(r.logical_path),
  }));
}

// List files in DB, optionally filtered by category.
export async function listFiles({ category, scope, limit = 500 } = {}) {
  if (category && scope) {
    return sql`
      SELECT scope, logical_path, category, sha256, version, mode, updated_by, updated_at,
             length(body) as body_size
      FROM fleet_files
      WHERE category = ${category} AND scope = ${scope}
      ORDER BY logical_path LIMIT ${limit}
    `;
  }
  if (category) {
    return sql`
      SELECT scope, logical_path, category, sha256, version, mode, updated_by, updated_at,
             length(body) as body_size
      FROM fleet_files
      WHERE category = ${category}
      ORDER BY logical_path LIMIT ${limit}
    `;
  }
  return sql`
    SELECT scope, logical_path, category, sha256, version, mode, updated_by, updated_at,
           length(body) as body_size
    FROM fleet_files
    ORDER BY category, logical_path LIMIT ${limit}
  `;
}

// History for a specific file — for "show me the last 20 edits to CLAUDE.md".
export async function getFileHistory(logicalPath, limit = 20) {
  return sql`
    SELECT id, scope, logical_path, category, sha256, version, mode, updated_by, reason, created_at,
           length(body) as body_size
    FROM fleet_files_history
    WHERE logical_path = ${logicalPath}
    ORDER BY created_at DESC LIMIT ${limit}
  `;
}

// Log a materialize run (called by brain-materialize after writing to disk).
export async function logMaterialize({ machine_id, file_count, updated_count, skipped_count, error_count, max_version }) {
  const machine = machine_id || LOCAL_MACHINE;
  await sql`
    INSERT INTO machines (id, hostname) VALUES (${machine}, ${machine})
    ON CONFLICT (id) DO UPDATE SET last_seen = now()
  `;
  return sql`
    INSERT INTO fleet_materialize_log (machine_id, file_count, updated_count, skipped_count, error_count, max_version)
    VALUES (${machine}, ${file_count}, ${updated_count}, ${skipped_count}, ${error_count}, ${max_version || null})
  `;
}

export async function getLastMaterialize(machineId) {
  const machine = machineId || LOCAL_MACHINE;
  const [row] = await sql`
    SELECT * FROM fleet_materialize_log
    WHERE machine_id = ${machine}
    ORDER BY created_at DESC LIMIT 1
  `;
  return row || null;
}

// ── Usage ingest (from ccusage JSON) ────────────────────────────────────────
// Shape of daily row from ccusage: {date, inputTokens, outputTokens,
// cacheCreationTokens, cacheReadTokens, totalTokens, totalCost, modelsUsed,
// modelBreakdowns}. We normalize all casing → snake_case columns.

export async function ingestUsage({ machine_id, daily = [], sessions = [] }) {
  const machine = machine_id || LOCAL_MACHINE;

  // Ensure machine row exists (FK-free but consistent with other ingests)
  await sql`
    INSERT INTO machines (id, hostname) VALUES (${machine}, ${machine})
    ON CONFLICT (id) DO UPDATE SET last_seen = now()
  `;

  let daysIngested = 0;
  let totalCost = 0;

  for (const d of daily) {
    if (!d?.date) continue;
    // postgres-js serializes plain JS arrays/objects as jsonb when the target
    // column is jsonb. Passing JSON.stringify(...) produces a jsonb string scalar,
    // which breaks jsonb_array_elements later. Use sql.json() to force the type.
    const modelsUsed      = sql.json(Array.isArray(d.modelsUsed)      ? d.modelsUsed      : []);
    const modelBreakdowns = sql.json(Array.isArray(d.modelBreakdowns) ? d.modelBreakdowns : []);
    await sql`
      INSERT INTO usage_daily (
        machine_id, date, input_tokens, output_tokens,
        cache_creation_tokens, cache_read_tokens, total_tokens,
        total_cost_usd, models_used, model_breakdowns, updated_at
      ) VALUES (
        ${machine}, ${d.date},
        ${d.inputTokens || 0}, ${d.outputTokens || 0},
        ${d.cacheCreationTokens || 0}, ${d.cacheReadTokens || 0},
        ${d.totalTokens || 0}, ${d.totalCost || 0},
        ${modelsUsed}, ${modelBreakdowns}, now()
      )
      ON CONFLICT (machine_id, date) DO UPDATE SET
        input_tokens          = EXCLUDED.input_tokens,
        output_tokens         = EXCLUDED.output_tokens,
        cache_creation_tokens = EXCLUDED.cache_creation_tokens,
        cache_read_tokens     = EXCLUDED.cache_read_tokens,
        total_tokens          = EXCLUDED.total_tokens,
        total_cost_usd        = EXCLUDED.total_cost_usd,
        models_used           = EXCLUDED.models_used,
        model_breakdowns      = EXCLUDED.model_breakdowns,
        updated_at            = now()
    `;
    daysIngested++;
    totalCost += Number(d.totalCost || 0);
  }

  let sessionsIngested = 0;
  for (const s of sessions) {
    if (!s?.sessionId) continue;
    const modelsUsed      = sql.json(Array.isArray(s.modelsUsed)      ? s.modelsUsed      : []);
    const modelBreakdowns = sql.json(Array.isArray(s.modelBreakdowns) ? s.modelBreakdowns : []);
    await sql`
      INSERT INTO usage_sessions (
        machine_id, session_id, project_path, last_activity,
        input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens,
        total_tokens, total_cost_usd, models_used, model_breakdowns, updated_at
      ) VALUES (
        ${machine}, ${s.sessionId}, ${s.projectPath || null},
        ${s.lastActivity || null},
        ${s.inputTokens || 0}, ${s.outputTokens || 0},
        ${s.cacheCreationTokens || 0}, ${s.cacheReadTokens || 0},
        ${s.totalTokens || 0}, ${s.totalCost || 0},
        ${modelsUsed}, ${modelBreakdowns}, now()
      )
      ON CONFLICT (machine_id, session_id) DO UPDATE SET
        project_path          = EXCLUDED.project_path,
        last_activity         = EXCLUDED.last_activity,
        input_tokens          = EXCLUDED.input_tokens,
        output_tokens         = EXCLUDED.output_tokens,
        cache_creation_tokens = EXCLUDED.cache_creation_tokens,
        cache_read_tokens     = EXCLUDED.cache_read_tokens,
        total_tokens          = EXCLUDED.total_tokens,
        total_cost_usd        = EXCLUDED.total_cost_usd,
        models_used           = EXCLUDED.models_used,
        model_breakdowns      = EXCLUDED.model_breakdowns,
        updated_at            = now()
    `;
    sessionsIngested++;
  }

  await sql`
    INSERT INTO usage_ingest_log (machine_id, days_ingested, sessions_ingested, total_cost_usd)
    VALUES (${machine}, ${daysIngested}, ${sessionsIngested}, ${totalCost})
  `;

  return { machine_id: machine, days_ingested: daysIngested, sessions_ingested: sessionsIngested, total_cost_usd: totalCost };
}

// ── Usage queries — feeds dashboard + CLI ──────────────────────────────────

// Per-machine roll-up: total cost, tokens, last ingest, with 7/30 day windows
export async function getUsageFleetSummary() {
  const totals = await sql`
    SELECT
      COALESCE(SUM(total_cost_usd), 0)::float AS all_time_cost,
      COALESCE(SUM(total_tokens), 0)::bigint  AS all_time_tokens,
      COALESCE(SUM(CASE WHEN date >= CURRENT_DATE - INTERVAL '7 days'  THEN total_cost_usd ELSE 0 END), 0)::float AS week_cost,
      COALESCE(SUM(CASE WHEN date >= CURRENT_DATE - INTERVAL '30 days' THEN total_cost_usd ELSE 0 END), 0)::float AS month_cost,
      COALESCE(SUM(CASE WHEN date >= CURRENT_DATE - INTERVAL '7 days'  THEN total_tokens  ELSE 0 END), 0)::bigint AS week_tokens,
      COUNT(DISTINCT machine_id)::int AS machine_count,
      MIN(date) AS first_day,
      MAX(date) AS last_day
    FROM usage_daily
  `;

  const perMachine = await sql`
    SELECT
      ud.machine_id,
      COALESCE(SUM(ud.total_cost_usd), 0)::float AS all_time_cost,
      COALESCE(SUM(ud.total_tokens), 0)::bigint  AS all_time_tokens,
      COALESCE(SUM(CASE WHEN ud.date >= CURRENT_DATE - INTERVAL '7 days' THEN ud.total_cost_usd ELSE 0 END), 0)::float AS week_cost,
      MAX(ud.date) AS last_day,
      (SELECT MAX(created_at) FROM usage_ingest_log WHERE machine_id = ud.machine_id) AS last_ingest
    FROM usage_daily ud
    GROUP BY ud.machine_id
    ORDER BY all_time_cost DESC
  `;

  const dailyTrend = await sql`
    SELECT
      date,
      COALESCE(SUM(total_cost_usd), 0)::float AS cost,
      COALESCE(SUM(total_tokens), 0)::bigint  AS tokens
    FROM usage_daily
    WHERE date >= CURRENT_DATE - INTERVAL '30 days'
    GROUP BY date
    ORDER BY date
  `;

  const topSessions = await sql`
    SELECT machine_id, session_id, project_path, last_activity,
           total_cost_usd::float AS cost,
           total_tokens::bigint  AS tokens,
           models_used
    FROM usage_sessions
    ORDER BY total_cost_usd DESC
    LIMIT 10
  `;

  const modelBreakdown = await sql`
    SELECT
      (mb->>'modelName') AS model,
      SUM((mb->>'cost')::float) AS cost,
      SUM((mb->>'inputTokens')::bigint + (mb->>'outputTokens')::bigint) AS tokens
    FROM usage_daily, LATERAL jsonb_array_elements(model_breakdowns) AS mb
    WHERE date >= CURRENT_DATE - INTERVAL '30 days'
    GROUP BY (mb->>'modelName')
    ORDER BY cost DESC
  `;

  return {
    totals: totals[0] || {},
    per_machine: perMachine,
    daily_trend: dailyTrend,
    top_sessions: topSessions,
    model_breakdown: modelBreakdown,
  };
}

export async function getUsageForMachine(machineId, days = 30) {
  const machine = machineId || LOCAL_MACHINE;
  return sql`
    SELECT date, input_tokens, output_tokens,
           cache_creation_tokens, cache_read_tokens,
           total_tokens, total_cost_usd::float AS total_cost_usd,
           models_used, model_breakdowns
    FROM usage_daily
    WHERE machine_id = ${machine}
      AND date >= CURRENT_DATE - (${days} || ' days')::interval
    ORDER BY date DESC
  `;
}

// ── Wave 1 helpers: brain_decisions ────────────────────────────────────────
// ADR-style architectural decisions. Slug is human-readable, UUID is stable.

export async function createBrainDecision({
  slug, title, context = null, decision, consequences = null,
  status = 'active', session_id = null, machine = null, project = null, tags = [],
}) {
  const [row] = await sql`
    INSERT INTO brain_decisions (
      slug, title, context, decision, consequences, status,
      session_id, machine, project, tags
    ) VALUES (
      ${slug}, ${title}, ${context}, ${decision}, ${consequences}, ${status},
      ${session_id}, ${machine}, ${project}, ${tags}
    )
    RETURNING *
  `;
  return row;
}

export async function listBrainDecisions({ status = null, project = null, tags = null, limit = 100 } = {}) {
  const hasTags = Array.isArray(tags) && tags.length > 0;
  if (status && project && hasTags) {
    return sql`SELECT * FROM brain_decisions
               WHERE status = ${status} AND project = ${project} AND tags && ${tags}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (status && project) {
    return sql`SELECT * FROM brain_decisions
               WHERE status = ${status} AND project = ${project}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (status && hasTags) {
    return sql`SELECT * FROM brain_decisions
               WHERE status = ${status} AND tags && ${tags}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (project && hasTags) {
    return sql`SELECT * FROM brain_decisions
               WHERE project = ${project} AND tags && ${tags}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (status) {
    return sql`SELECT * FROM brain_decisions
               WHERE status = ${status}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (project) {
    return sql`SELECT * FROM brain_decisions
               WHERE project = ${project}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (hasTags) {
    return sql`SELECT * FROM brain_decisions
               WHERE tags && ${tags}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  return sql`SELECT * FROM brain_decisions ORDER BY created_at DESC LIMIT ${limit}`;
}

export async function getBrainDecision(id) {
  const [row] = await sql`SELECT * FROM brain_decisions WHERE id = ${id}`;
  return row || null;
}

export async function updateBrainDecision(id, patch = {}) {
  const fields = {};
  for (const k of ['slug', 'title', 'context', 'decision', 'consequences', 'status', 'superseded_by', 'project', 'tags']) {
    if (patch[k] !== undefined) fields[k] = patch[k];
  }
  fields.updated_at = new Date();
  const [row] = await sql`
    UPDATE brain_decisions SET ${sql(fields)}
    WHERE id = ${id}
    RETURNING *
  `;
  return row || null;
}

// ── Wave 1 helpers: brain_plans ────────────────────────────────────────────

export async function createBrainPlan({
  slug, objective, plan_body, status = 'active',
  project = null, session_id = null, machine = null,
}) {
  const [row] = await sql`
    INSERT INTO brain_plans (slug, objective, plan_body, status, project, session_id, machine)
    VALUES (${slug}, ${objective}, ${plan_body}, ${status}, ${project}, ${session_id}, ${machine})
    RETURNING *
  `;
  return row;
}

export async function listBrainPlans({ status = null, project = null, limit = 50 } = {}) {
  if (status && project) {
    return sql`SELECT id, slug, objective, status, project, created_at, updated_at, completed_at
               FROM brain_plans
               WHERE status = ${status} AND project = ${project}
               ORDER BY updated_at DESC LIMIT ${limit}`;
  }
  if (status) {
    return sql`SELECT id, slug, objective, status, project, created_at, updated_at, completed_at
               FROM brain_plans
               WHERE status = ${status}
               ORDER BY updated_at DESC LIMIT ${limit}`;
  }
  if (project) {
    return sql`SELECT id, slug, objective, status, project, created_at, updated_at, completed_at
               FROM brain_plans
               WHERE project = ${project}
               ORDER BY updated_at DESC LIMIT ${limit}`;
  }
  return sql`SELECT id, slug, objective, status, project, created_at, updated_at, completed_at
             FROM brain_plans
             ORDER BY updated_at DESC LIMIT ${limit}`;
}

export async function getActiveBrainPlan(project = null) {
  if (project) {
    const [row] = await sql`
      SELECT * FROM brain_plans
      WHERE status = 'active' AND project = ${project}
      ORDER BY updated_at DESC LIMIT 1
    `;
    return row || null;
  }
  const [row] = await sql`
    SELECT * FROM brain_plans
    WHERE status = 'active'
    ORDER BY updated_at DESC LIMIT 1
  `;
  return row || null;
}

export async function getBrainPlan(id) {
  const [row] = await sql`SELECT * FROM brain_plans WHERE id = ${id}`;
  return row || null;
}

export async function updateBrainPlan(id, patch = {}) {
  const fields = {};
  for (const k of ['slug', 'objective', 'plan_body', 'status', 'project']) {
    if (patch[k] !== undefined) fields[k] = patch[k];
  }
  fields.updated_at = new Date();
  if (patch.status === 'completed' && !patch.completed_at) {
    fields.completed_at = new Date();
  }
  const [row] = await sql`
    UPDATE brain_plans SET ${sql(fields)}
    WHERE id = ${id}
    RETURNING *
  `;
  return row || null;
}

// ── Wave 1 helpers: brain_tasks ────────────────────────────────────────────

export async function createBrainTask({
  id, plan_id = null, title, description = null,
  status = 'todo', priority = 'P2',
  assigned_agent = null, acceptance_criteria = null,
  dependencies = [], session_id = null, machine = null, project = null,
}) {
  if (!id) throw new Error('createBrainTask: id is required (e.g. VB-001)');
  const [row] = await sql`
    INSERT INTO brain_tasks (
      id, plan_id, title, description, status, priority,
      assigned_agent, acceptance_criteria, dependencies,
      session_id, machine, project
    ) VALUES (
      ${id}, ${plan_id}, ${title}, ${description}, ${status}, ${priority},
      ${assigned_agent}, ${acceptance_criteria}, ${dependencies},
      ${session_id}, ${machine}, ${project}
    )
    RETURNING *
  `;
  return row;
}

export async function listBrainTasks({ status = null, plan_id = null, priority = null, limit = 200 } = {}) {
  // status may be a comma-separated list like "todo,in-progress"
  const statusList = status ? String(status).split(',').map((s) => s.trim()).filter(Boolean) : null;
  if (statusList && plan_id && priority) {
    return sql`SELECT * FROM brain_tasks
               WHERE status = ANY(${statusList}) AND plan_id = ${plan_id} AND priority = ${priority}
               ORDER BY priority, created_at LIMIT ${limit}`;
  }
  if (statusList && plan_id) {
    return sql`SELECT * FROM brain_tasks
               WHERE status = ANY(${statusList}) AND plan_id = ${plan_id}
               ORDER BY priority, created_at LIMIT ${limit}`;
  }
  if (statusList && priority) {
    return sql`SELECT * FROM brain_tasks
               WHERE status = ANY(${statusList}) AND priority = ${priority}
               ORDER BY priority, created_at LIMIT ${limit}`;
  }
  if (plan_id && priority) {
    return sql`SELECT * FROM brain_tasks
               WHERE plan_id = ${plan_id} AND priority = ${priority}
               ORDER BY priority, created_at LIMIT ${limit}`;
  }
  if (statusList) {
    return sql`SELECT * FROM brain_tasks
               WHERE status = ANY(${statusList})
               ORDER BY priority, created_at LIMIT ${limit}`;
  }
  if (plan_id) {
    return sql`SELECT * FROM brain_tasks
               WHERE plan_id = ${plan_id}
               ORDER BY priority, created_at LIMIT ${limit}`;
  }
  if (priority) {
    return sql`SELECT * FROM brain_tasks
               WHERE priority = ${priority}
               ORDER BY priority, created_at LIMIT ${limit}`;
  }
  return sql`SELECT * FROM brain_tasks ORDER BY priority, created_at LIMIT ${limit}`;
}

export async function getBrainTask(id) {
  const [row] = await sql`SELECT * FROM brain_tasks WHERE id = ${id}`;
  return row || null;
}

export async function updateBrainTask(id, patch = {}) {
  const fields = {};
  for (const k of ['title', 'description', 'status', 'priority', 'assigned_agent',
                   'acceptance_criteria', 'dependencies', 'outcome', 'plan_id']) {
    if (patch[k] !== undefined) fields[k] = patch[k];
  }
  // Auto timestamps on status transitions
  if (patch.status === 'in-progress' && !patch.started_at) fields.started_at = new Date();
  if (patch.status === 'done' && !patch.completed_at) fields.completed_at = new Date();
  if (Object.keys(fields).length === 0) return getBrainTask(id);
  const [row] = await sql`
    UPDATE brain_tasks SET ${sql(fields)}
    WHERE id = ${id}
    RETURNING *
  `;
  return row || null;
}

export async function listBlockedBrainTasks() {
  return sql`
    SELECT * FROM brain_tasks
    WHERE status = 'blocked'
    ORDER BY priority, created_at
  `;
}

// ── Wave 1 helpers: brain_learnings ────────────────────────────────────────
// Content-hashed for dedup across machines.

function sha256Hex(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

export async function createBrainLearning({
  content, tags = [], source_session = null, source_project = null, source_machine = null,
}) {
  if (!content || !content.trim()) throw new Error('createBrainLearning: content required');
  const content_hash = sha256Hex(content.trim());
  // Upsert: dedupe by content_hash
  const [row] = await sql`
    INSERT INTO brain_learnings (content, content_hash, tags, source_session, source_project, source_machine)
    VALUES (${content.trim()}, ${content_hash}, ${tags}, ${source_session}, ${source_project}, ${source_machine})
    ON CONFLICT (content_hash) DO UPDATE SET
      tags = EXCLUDED.tags,
      source_session = COALESCE(brain_learnings.source_session, EXCLUDED.source_session),
      source_project = COALESCE(brain_learnings.source_project, EXCLUDED.source_project),
      source_machine = COALESCE(brain_learnings.source_machine, EXCLUDED.source_machine)
    RETURNING *
  `;
  return row;
}

export async function listBrainLearnings({ project = null, tags = null, limit = 50 } = {}) {
  const hasTags = Array.isArray(tags) && tags.length > 0;
  if (project && hasTags) {
    return sql`SELECT * FROM brain_learnings
               WHERE source_project = ${project} AND tags && ${tags}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (project) {
    return sql`SELECT * FROM brain_learnings
               WHERE source_project = ${project}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (hasTags) {
    return sql`SELECT * FROM brain_learnings
               WHERE tags && ${tags}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  return sql`SELECT * FROM brain_learnings ORDER BY created_at DESC LIMIT ${limit}`;
}

// ── Wave 1 helpers: brain_compactions ──────────────────────────────────────

export async function createBrainCompaction({
  session_id, machine = null, project = null,
  context_percent_before = null, context_percent_after = null,
  focus_instruction = null, decisions_preserved = 0,
  tasks_preserved = 0, plan_preserved = false, pre_compact_dump = null,
}) {
  if (!session_id) throw new Error('createBrainCompaction: session_id required');
  const [row] = await sql`
    INSERT INTO brain_compactions (
      session_id, machine, project,
      context_percent_before, context_percent_after,
      focus_instruction, decisions_preserved, tasks_preserved, plan_preserved,
      pre_compact_dump
    ) VALUES (
      ${session_id}, ${machine}, ${project},
      ${context_percent_before}, ${context_percent_after},
      ${focus_instruction}, ${decisions_preserved}, ${tasks_preserved}, ${plan_preserved},
      ${pre_compact_dump}
    )
    RETURNING *
  `;
  return row;
}

export async function listBrainCompactions({ session_id = null, machine = null, limit = 50 } = {}) {
  if (session_id && machine) {
    return sql`SELECT * FROM brain_compactions
               WHERE session_id = ${session_id} AND machine = ${machine}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (session_id) {
    return sql`SELECT * FROM brain_compactions
               WHERE session_id = ${session_id}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  if (machine) {
    return sql`SELECT * FROM brain_compactions
               WHERE machine = ${machine}
               ORDER BY created_at DESC LIMIT ${limit}`;
  }
  return sql`SELECT * FROM brain_compactions ORDER BY created_at DESC LIMIT ${limit}`;
}

export { sql, LOCAL_MACHINE, BRAIN_HOME };
