CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS vantabrain_sessions (
  identity TEXT PRIMARY KEY,
  session_uuid UUID NOT NULL UNIQUE,
  started_at TIMESTAMPTZ NOT NULL,
  last_heartbeat TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('active','idle','stale','completed','dirty','orphaned')),
  current_ticket TEXT,
  claude_code_pid INT,
  host TEXT NOT NULL,
  started_by TEXT,
  ended_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_vantabrain_sessions_heartbeat
  ON vantabrain_sessions (last_heartbeat) WHERE status IN ('active','idle');

CREATE INDEX IF NOT EXISTS idx_vantabrain_sessions_ticket
  ON vantabrain_sessions (current_ticket) WHERE current_ticket IS NOT NULL;

CREATE TABLE IF NOT EXISTS vantabrain_session_inbox (
  id BIGSERIAL PRIMARY KEY,
  to_identity TEXT NOT NULL REFERENCES vantabrain_sessions(identity),
  from_identity TEXT NOT NULL,
  ticket_key TEXT,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS vantabrain_session_logs (
  id BIGSERIAL PRIMARY KEY,
  session_identity TEXT NOT NULL,
  ticket_key TEXT NOT NULL,
  vault_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding VECTOR(384),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_vantabrain_session_logs_embedding
  ON vantabrain_session_logs USING ivfflat (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS vantabrain_ticket_claims (
  ticket_key TEXT PRIMARY KEY,
  held_by TEXT NOT NULL REFERENCES vantabrain_sessions(identity),
  claimed_at TIMESTAMPTZ NOT NULL,
  released_at TIMESTAMPTZ,
  release_reason TEXT
);

CREATE TABLE IF NOT EXISTS vantabrain_prior_art_queries (
  id BIGSERIAL PRIMARY KEY,
  query_text TEXT NOT NULL,
  context TEXT NOT NULL,
  ticket_key TEXT,
  hits_count INT NOT NULL,
  required_disambiguation BOOLEAN NOT NULL,
  disambiguation_note TEXT,
  run_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
