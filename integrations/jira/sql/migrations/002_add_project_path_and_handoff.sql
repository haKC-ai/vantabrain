-- 002: Add project_path to sessions, add 'handoff' to status check constraint

ALTER TABLE vantabrain_sessions
  ADD COLUMN IF NOT EXISTS project_path TEXT;

-- Widen the status check to include 'handoff'
ALTER TABLE vantabrain_sessions
  DROP CONSTRAINT IF EXISTS vantabrain_sessions_status_check;

ALTER TABLE vantabrain_sessions
  ADD CONSTRAINT vantabrain_sessions_status_check
  CHECK (status IN ('active','idle','stale','completed','handoff','dirty','orphaned'));

CREATE INDEX IF NOT EXISTS idx_vantabrain_sessions_project_path
  ON vantabrain_sessions (project_path) WHERE status IN ('active','idle');
