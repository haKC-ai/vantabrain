#!/usr/bin/env node
/**
 * VantaBrain Router slim-MVP migration.
 *
 * Standalone runner that creates only the four router tables and seeds
 * the default accounts. Does NOT touch any existing tables. Idempotent.
 *
 * Usage:
 *   BRAIN_DB_URL=... node migrate-router.js
 *
 * The full mcp/migrate.js is currently broken against the live Neon
 * schema (sessions.id type mismatch); this runner exists so the router
 * MVP can ship without that being a blocker. Filed as separate work.
 */
import pg from "pg";

const DB_URL = process.env.BRAIN_DB_URL;
if (!DB_URL) {
  process.stderr.write("BRAIN_DB_URL environment variable is not set.\n");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DB_URL });

const STATEMENTS = [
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

  `CREATE TABLE IF NOT EXISTS active_account (
    user_id      UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    account_name TEXT        NOT NULL,
    set_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,

  `CREATE INDEX IF NOT EXISTS idx_usage_events_profile_ts
     ON usage_events (user_id, profile, ts DESC)`,

  `CREATE INDEX IF NOT EXISTS idx_usage_events_session
     ON usage_events (session_id)`,

  `INSERT INTO accounts (user_id, name, kind, config_dir, state)
   VALUES
     ('00000000-0000-0000-0000-000000000001', 'claude-max-1', 'claude-oauth', NULL,                                  'active'),
     ('00000000-0000-0000-0000-000000000001', 'claude-max-2', 'claude-oauth', NULL,                                  'active'),
     ('00000000-0000-0000-0000-000000000001', 'gemini',       'gemini-api',   NULL,                                  'active')
   ON CONFLICT DO NOTHING`,

  `INSERT INTO active_account (user_id, account_name)
   VALUES ('00000000-0000-0000-0000-000000000001', 'claude-max-1')
   ON CONFLICT DO NOTHING`,
];

(async () => {
  let client;
  try {
    client = await pool.connect();
    for (const sql of STATEMENTS) {
      const preview = sql.split("\n")[0].trim().slice(0, 80);
      process.stdout.write(`  router: ${preview}…\n`);
      await client.query(sql);
    }
    process.stdout.write(`\nRouter migration complete — ${STATEMENTS.length} statements OK.\n`);
  } catch (err) {
    process.stderr.write(`\nRouter migration FAILED: ${err.message}\n`);
    process.exitCode = 1;
  } finally {
    client?.release();
    await pool.end();
  }
})();
