-- Migration 029: CP session continuity + runtime attachments
-- Target: SQLite (better-sqlite3)
-- NOTE: This is a breaking-change migration. It preserves existing rows where possible.

-- 1) Rebuild sessions table with new continuity/runtime columns
CREATE TABLE sessions_new (
  session_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  name TEXT,
  description TEXT,

  backend_kind TEXT NOT NULL CHECK (backend_kind IN ('asp', 'mock', 'playback')),
  backend_json TEXT,
  source_json TEXT,
  gateway_meta_json TEXT,

  work_item_id TEXT REFERENCES work_items(work_item_id) ON DELETE SET NULL,
  role_name TEXT,

  -- Continuity (CP-owned)
  harness_provider TEXT NOT NULL CHECK (harness_provider IN ('anthropic', 'openai', 'unknown')),
  harness_continuation_key TEXT,

  -- Active runtime bindings (CP-owned; updated frequently)
  active_harness_process_id TEXT,
  active_tmux_pane_json TEXT,
  active_ghostty_surface_id TEXT,
  runtime_updated_at INTEGER
);

-- Copy forward from old sessions table (best-effort)
INSERT INTO sessions_new (
  session_id, project_id, status, created_at, last_activity_at,
  name, description,
  backend_kind, backend_json, source_json, gateway_meta_json,
  work_item_id, role_name,
  harness_provider, harness_continuation_key,
  active_harness_process_id, active_tmux_pane_json, active_ghostty_surface_id, runtime_updated_at
)
SELECT
  session_id, project_id, status, created_at, last_activity_at,
  name, description,
  backend_kind, backend_json, source_json, gateway_meta_json,
  work_item_id, role_name,
  'unknown' as harness_provider,
  harness_session_id as harness_continuation_key,
  NULL as active_harness_process_id,
  NULL as active_tmux_pane_json,
  NULL as active_ghostty_surface_id,
  NULL as runtime_updated_at
FROM sessions;

DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;

-- Recreate indexes on sessions
CREATE INDEX IF NOT EXISTS sessions_project_id ON sessions(project_id);
CREATE INDEX IF NOT EXISTS sessions_last_activity ON sessions(last_activity_at);
CREATE INDEX IF NOT EXISTS sessions_work_item ON sessions(work_item_id) WHERE work_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_work_item_role ON sessions(work_item_id, role_name)
  WHERE work_item_id IS NOT NULL AND role_name IS NOT NULL;

-- Continuation key lookup and uniqueness (typed by provider)
CREATE INDEX IF NOT EXISTS sessions_continuation_key
  ON sessions(harness_provider, harness_continuation_key)
  WHERE harness_continuation_key IS NOT NULL;

-- Active uniqueness: one ghostty surface bound to at most one active CP session
CREATE UNIQUE INDEX IF NOT EXISTS sessions_active_ghostty_surface_unique
  ON sessions(active_ghostty_surface_id)
  WHERE active_ghostty_surface_id IS NOT NULL;

-- 2) Create harness_processes table
CREATE TABLE IF NOT EXISTS harness_processes (
  process_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,

  harness_provider TEXT NOT NULL CHECK (harness_provider IN ('anthropic', 'openai', 'unknown')),
  frontend TEXT NOT NULL, -- 'agent-sdk' | 'pi-sdk' | 'claude-code' | 'codex-cli'
  continuation_key TEXT,

  interaction_mode TEXT NOT NULL CHECK (interaction_mode IN ('interactive', 'headless', 'nonInteractive')),
  io_mode TEXT NOT NULL CHECK (io_mode IN ('pty', 'pipes', 'inherit')),

  exec_target_json TEXT NOT NULL, -- { kind: 'local' } | { kind: 'remote', remoteRef: string }
  native_handle TEXT,            -- PID string or opaque remote handle

  status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'exited', 'unknown')),
  started_at INTEGER NOT NULL,
  exited_at INTEGER,
  exit_code INTEGER,

  tmux_pane_json TEXT,           -- { execTarget, paneId }
  ghostty_surface_id TEXT,       -- $GHOSTTY_SURFACE_UUID when bound

  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS harness_processes_session_started
  ON harness_processes(session_id, started_at DESC);

CREATE INDEX IF NOT EXISTS harness_processes_project_started
  ON harness_processes(project_id, started_at DESC);

CREATE INDEX IF NOT EXISTS harness_processes_status
  ON harness_processes(status);

CREATE INDEX IF NOT EXISTS harness_processes_surface
  ON harness_processes(ghostty_surface_id)
  WHERE ghostty_surface_id IS NOT NULL;

-- 3) Add optional bridge column to runs
ALTER TABLE runs ADD COLUMN harness_process_id TEXT;

CREATE INDEX IF NOT EXISTS runs_harness_process
  ON runs(harness_process_id)
  WHERE harness_process_id IS NOT NULL;
