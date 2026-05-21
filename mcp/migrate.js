#!/usr/bin/env node
/**
 * VantaBrain v3 — PostgreSQL schema migrations.
 *
 * Runnable standalone: node migrate.js
 * Uses BRAIN_DB_URL env var (required).
 *
 * Idempotent: all CREATE TABLE / CREATE INDEX statements use IF NOT EXISTS.
 * Tables are never dropped or altered — safe to re-run at any time.
 */

import pg from "pg";

const { Pool } = pg;

const DB_URL = process.env.BRAIN_DB_URL;
if (!DB_URL) {
  process.stderr.write("BRAIN_DB_URL environment variable is not set.\n");
  process.exit(1);
}

const pool = new Pool({ connectionString: DB_URL });

/**
 * All DDL statements, executed in order. Each is idempotent (IF NOT EXISTS).
 * UUID generation uses pgcrypto gen_random_uuid() — available in PG 13+.
 */
const MIGRATIONS = [
  // ── Extension ──────────────────────────────────────────────────────────────
  `CREATE EXTENSION IF NOT EXISTS pgcrypto`,

  // ── users ──────────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS users (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    email       TEXT        UNIQUE NOT NULL,
    totp_secret TEXT,
    plan        TEXT        NOT NULL DEFAULT 'solo',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  // Default single-user row used by Phase 2 (multi-tenant comes in Phase 5).
  // ON CONFLICT DO NOTHING is safe to repeat.
  `INSERT INTO users (id, email, plan)
   VALUES ('00000000-0000-0000-0000-000000000001', 'local@vantabrain', 'solo')
   ON CONFLICT DO NOTHING`,

  // ── api_tokens ─────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS api_tokens (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  TEXT        NOT NULL,
    name        TEXT        NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at  TIMESTAMPTZ,
    revoked     BOOLEAN     NOT NULL DEFAULT FALSE
  )`,

  // ── notes ──────────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS notes (
    id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rel_path     TEXT        NOT NULL,
    title        TEXT,
    content      TEXT        NOT NULL DEFAULT '',
    frontmatter  JSONB       NOT NULL DEFAULT '{}',
    tags         TEXT[]      NOT NULL DEFAULT '{}',
    content_tsv  TSVECTOR    GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
    file_hash    TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, rel_path)
  )`,

  // ── wikilinks ──────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS wikilinks (
    id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    from_note UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    to_note   UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    context   TEXT,
    UNIQUE (from_note, to_note)
  )`,

  // ── sessions ───────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS sessions (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_key TEXT        NOT NULL UNIQUE,
    project     TEXT,
    machine     TEXT,
    status      TEXT        NOT NULL DEFAULT 'active'
                            CHECK (status IN ('active', 'stale', 'completed')),
    started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at    TIMESTAMPTZ,
    summary     TEXT,
    learned     TEXT[]      NOT NULL DEFAULT '{}',
    used        TEXT[]      NOT NULL DEFAULT '{}',
    errors      TEXT[]      NOT NULL DEFAULT '{}',
    next_items  TEXT[]      NOT NULL DEFAULT '{}'
  )`,

  // ── session_logs ───────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS session_logs (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id  UUID        REFERENCES sessions(id) ON DELETE SET NULL,
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project     TEXT,
    summary     TEXT        NOT NULL DEFAULT '',
    learned     TEXT[]      NOT NULL DEFAULT '{}',
    used        TEXT[]      NOT NULL DEFAULT '{}',
    errors      TEXT[]      NOT NULL DEFAULT '{}',
    next_items  TEXT[]      NOT NULL DEFAULT '{}',
    logged_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  // ── fleet_hosts ────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS fleet_hosts (
    id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    host_alias     TEXT        NOT NULL,
    hostname       TEXT,
    ssh_user       TEXT,
    reachable      BOOLEAN     NOT NULL DEFAULT FALSE,
    claude_version TEXT,
    has_claude_md  BOOLEAN     NOT NULL DEFAULT FALSE,
    has_brain_mcp  BOOLEAN     NOT NULL DEFAULT FALSE,
    has_agents     BOOLEAN     NOT NULL DEFAULT FALSE,
    has_hook       BOOLEAN     NOT NULL DEFAULT FALSE,
    git_name       TEXT,
    git_email      TEXT,
    last_scan      TIMESTAMPTZ,
    UNIQUE (user_id, host_alias)
  )`,

  // ── fleet_projects ─────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS fleet_projects (
    id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    host_id          UUID        REFERENCES fleet_hosts(id) ON DELETE SET NULL,
    name             TEXT        NOT NULL,
    path             TEXT        NOT NULL,
    is_local         BOOLEAN     NOT NULL DEFAULT TRUE,
    has_claude_md    BOOLEAN     NOT NULL DEFAULT FALSE,
    claude_md_current BOOLEAN    NOT NULL DEFAULT FALSE,
    is_git           BOOLEAN     NOT NULL DEFAULT FALSE,
    has_hook         BOOLEAN     NOT NULL DEFAULT FALSE,
    has_settings     BOOLEAN     NOT NULL DEFAULT FALSE,
    last_scan        TIMESTAMPTZ
  )`,

  // ── patterns ───────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS patterns (
    id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT        NOT NULL,
    description TEXT        NOT NULL,
    example     TEXT,
    is_anti     BOOLEAN     NOT NULL DEFAULT FALSE,
    confidence  INTEGER     NOT NULL DEFAULT 1 CHECK (confidence >= 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  // ── usage_events ───────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS usage_events (
    id              BIGSERIAL   PRIMARY KEY,
    user_id         UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile         TEXT        NOT NULL,
    ts              TIMESTAMPTZ NOT NULL,
    model           TEXT        NOT NULL,
    input_tokens    INTEGER     NOT NULL DEFAULT 0,
    cache_creation  INTEGER     NOT NULL DEFAULT 0,
    cache_read      INTEGER     NOT NULL DEFAULT 0,
    output_tokens   INTEGER     NOT NULL DEFAULT 0,
    service_tier    TEXT,
    session_id      TEXT        NOT NULL,
    cwd             TEXT        NOT NULL,
    request_id      TEXT,
    source          TEXT        NOT NULL DEFAULT 'jsonl'
                                CHECK (source IN ('jsonl','notification','manual')),
    UNIQUE (user_id, profile, request_id)
  )`,

  // ── usage_windows ──────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS usage_windows (
    user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile      TEXT        NOT NULL,
    "window"     TEXT        NOT NULL CHECK ("window" IN ('5h','24h','7d')),
    total_tokens BIGINT      NOT NULL DEFAULT 0,
    cap_tokens   BIGINT      NOT NULL,
    pct          NUMERIC(6,2) NOT NULL DEFAULT 0,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, profile, "window")
  )`,

  // ── accounts ───────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS accounts (
    user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT        NOT NULL,
    kind         TEXT        NOT NULL CHECK (kind IN ('claude-oauth','gemini-api','openrouter','openai')),
    config_dir   TEXT,
    state        TEXT        NOT NULL DEFAULT 'active'
                             CHECK (state IN ('active','cooling','capped','disabled')),
    last_used_at TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, name)
  )`,

  // ── active_account ─────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS active_account (
    user_id      UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    account_name TEXT        NOT NULL,
    set_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  // ── seed default accounts for the local user ──────────────────────────────
  `INSERT INTO accounts (user_id, name, kind, config_dir, state)
   VALUES
     ('00000000-0000-0000-0000-000000000001', 'claude-max-1', 'claude-oauth', NULL,                                  'active'),
     ('00000000-0000-0000-0000-000000000001', 'claude-max-2', 'claude-oauth', NULL,                                  'active'),
     ('00000000-0000-0000-0000-000000000001', 'gemini',       'gemini-api',   NULL,                                  'active')
   ON CONFLICT DO NOTHING`,

  `INSERT INTO active_account (user_id, account_name)
   VALUES ('00000000-0000-0000-0000-000000000001', 'claude-max-1')
   ON CONFLICT DO NOTHING`,

  // ── Indexes ────────────────────────────────────────────────────────────────
  `CREATE INDEX IF NOT EXISTS idx_notes_content_tsv
     ON notes USING GIN (content_tsv)`,

  `CREATE INDEX IF NOT EXISTS idx_notes_tags
     ON notes USING GIN (tags)`,

  `CREATE INDEX IF NOT EXISTS idx_notes_user_rel_path
     ON notes (user_id, rel_path)`,

  // Partial index — only active sessions, keeps the set small.
  `CREATE INDEX IF NOT EXISTS idx_sessions_active
     ON sessions (user_id, started_at)
     WHERE status = 'active'`,

  `CREATE INDEX IF NOT EXISTS idx_session_logs_user_logged
     ON session_logs (user_id, logged_at DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_wikilinks_from
     ON wikilinks (from_note)`,

  `CREATE INDEX IF NOT EXISTS idx_wikilinks_to
     ON wikilinks (to_note)`,

  `CREATE INDEX IF NOT EXISTS idx_api_tokens_user
     ON api_tokens (user_id)
     WHERE revoked = FALSE`,

  `CREATE INDEX IF NOT EXISTS idx_usage_events_profile_ts
     ON usage_events (user_id, profile, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_usage_events_session
     ON usage_events (session_id)`,
];

async function migrate() {
  const client = await pool.connect();
  try {
    for (const sql of MIGRATIONS) {
      const preview = sql.split("\n")[0].trim().slice(0, 80);
      process.stdout.write(`  running: ${preview}…\n`);
      await client.query(sql);
    }
    process.stdout.write(`\nVantaBrain migration complete — ${MIGRATIONS.length} statements OK.\n`);
  } catch (err) {
    process.stderr.write(`\nMigration FAILED: ${err.message}\n`);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

process.stdout.write(`VantaBrain v3 — running migrations against: ${DB_URL.replace(/:[^:@]+@/, ":***@")}\n\n`);
migrate();
