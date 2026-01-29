import type { Migration } from './index.js';

/**
 * Migration 029: CP session continuity + runtime attachments
 *
 * Breaking-change migration:
 * - sessions: replace harness_session_id with (harness_provider, harness_continuation_key)
 * - sessions: add active runtime binding columns (active_harness_process_id, active_tmux_pane_json, active_ghostty_surface_id)
 * - new harness_processes table
 * - runs: add optional harness_process_id bridge
 */
export const migration029: Migration = {
  version: 29,
  description: 'cp session continuity + runtime attachments',
  up(db) {
    // Rebuild sessions table (SQLite CHECK constraint + column drop requires table rewrite)
    db.exec(`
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

        harness_provider TEXT NOT NULL CHECK (harness_provider IN ('anthropic', 'openai', 'unknown')),
        harness_continuation_key TEXT,

        active_harness_process_id TEXT,
        active_tmux_pane_json TEXT,
        active_ghostty_surface_id TEXT,
        runtime_updated_at INTEGER
      );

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
        NULL, NULL, NULL, NULL
      FROM sessions;

      DROP TABLE sessions;
      ALTER TABLE sessions_new RENAME TO sessions;

      CREATE INDEX IF NOT EXISTS sessions_project_id ON sessions(project_id);
      CREATE INDEX IF NOT EXISTS sessions_last_activity ON sessions(last_activity_at);
      CREATE INDEX IF NOT EXISTS sessions_work_item ON sessions(work_item_id) WHERE work_item_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS sessions_work_item_role ON sessions(work_item_id, role_name)
        WHERE work_item_id IS NOT NULL AND role_name IS NOT NULL;

      CREATE INDEX IF NOT EXISTS sessions_continuation_key
        ON sessions(harness_provider, harness_continuation_key)
        WHERE harness_continuation_key IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS sessions_active_ghostty_surface_unique
        ON sessions(active_ghostty_surface_id)
        WHERE active_ghostty_surface_id IS NOT NULL;
    `);

    // Create harness_processes table
    db.exec(`
      CREATE TABLE IF NOT EXISTS harness_processes (
        process_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,

        harness_provider TEXT NOT NULL CHECK (harness_provider IN ('anthropic', 'openai', 'unknown')),
        frontend TEXT NOT NULL,
        continuation_key TEXT,

        interaction_mode TEXT NOT NULL CHECK (interaction_mode IN ('interactive', 'headless', 'nonInteractive')),
        io_mode TEXT NOT NULL CHECK (io_mode IN ('pty', 'pipes', 'inherit')),

        exec_target_json TEXT NOT NULL,
        native_handle TEXT,

        status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'exited', 'unknown')),
        started_at INTEGER NOT NULL,
        exited_at INTEGER,
        exit_code INTEGER,

        tmux_pane_json TEXT,
        ghostty_surface_id TEXT,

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
    `);

    // Add runs.harness_process_id if missing
    const runCols = db.prepare("PRAGMA table_info('runs')").all() as Array<{ name: string }>;
    const hasHarnessProcessId = runCols.some((c) => c.name === 'harness_process_id');
    if (!hasHarnessProcessId) {
      db.exec(`ALTER TABLE runs ADD COLUMN harness_process_id TEXT;`);
      db.exec(`
        CREATE INDEX IF NOT EXISTS runs_harness_process
          ON runs(harness_process_id)
          WHERE harness_process_id IS NOT NULL;
      `);
    }
  },
};
