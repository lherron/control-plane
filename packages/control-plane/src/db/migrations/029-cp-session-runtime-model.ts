import type { Migration } from './index.js';

/**
 * Migration 029: CP session continuity + runtime attachments
 *
 * Adds new columns to sessions table via ALTER TABLE (preserves FK relationships):
 * - harness_provider: provider type (anthropic, openai, unknown) - enforced at app level
 * - harness_continuation_key: replaces harness_session_id semantically (old column retained)
 * - active_harness_process_id: currently attached process
 * - active_tmux_pane_json: tmux pane binding
 * - active_ghostty_surface_id: ghostty surface binding
 * - runtime_updated_at: timestamp for runtime state changes
 *
 * Also creates harness_processes table and adds runs.harness_process_id.
 */
export const migration029: Migration = {
	version: 29,
	description: 'cp session continuity + runtime attachments',
	up(db) {
		// Check which columns already exist on sessions
		const sessionCols = db.prepare("PRAGMA table_info('sessions')").all() as Array<{
			name: string;
		}>;
		const hasCol = (name: string) => sessionCols.some((c) => c.name === name);

		// Add new columns via ALTER TABLE (SQLite-safe, preserves FK relationships)
		if (!hasCol('harness_provider')) {
			db.exec("ALTER TABLE sessions ADD COLUMN harness_provider TEXT NOT NULL DEFAULT 'unknown';");
		}
		if (!hasCol('harness_continuation_key')) {
			db.exec('ALTER TABLE sessions ADD COLUMN harness_continuation_key TEXT;');
			// Copy existing harness_session_id values to new column
			db.exec(
				'UPDATE sessions SET harness_continuation_key = harness_session_id WHERE harness_session_id IS NOT NULL;',
			);
		}
		if (!hasCol('active_harness_process_id')) {
			db.exec('ALTER TABLE sessions ADD COLUMN active_harness_process_id TEXT;');
		}
		if (!hasCol('active_tmux_pane_json')) {
			db.exec('ALTER TABLE sessions ADD COLUMN active_tmux_pane_json TEXT;');
		}
		if (!hasCol('active_ghostty_surface_id')) {
			db.exec('ALTER TABLE sessions ADD COLUMN active_ghostty_surface_id TEXT;');
		}
		if (!hasCol('runtime_updated_at')) {
			db.exec('ALTER TABLE sessions ADD COLUMN runtime_updated_at INTEGER;');
		}

		// Create indexes for the new columns
		db.exec(`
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
			db.exec('ALTER TABLE runs ADD COLUMN harness_process_id TEXT;');
			db.exec(`
        CREATE INDEX IF NOT EXISTS runs_harness_process
          ON runs(harness_process_id)
          WHERE harness_process_id IS NOT NULL;
      `);
		}
	},
};
