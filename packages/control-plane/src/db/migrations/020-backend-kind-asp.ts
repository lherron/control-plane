import type { Migration } from './index.js';

/**
 * Migration 020: Update backend_kind to ASP-based values
 *
 * Changes the backend_kind constraint from legacy values ('agent-sdk', 'agent-sdk-session', 'pi')
 * to the new ASP-based values ('asp', 'mock', 'playback').
 *
 * Legacy values are migrated:
 * - 'agent-sdk' -> 'asp'
 * - 'agent-sdk-session' -> 'asp'
 * - 'pi' -> 'asp'
 */
export const migration020: Migration = {
	version: 20,
	description: 'update backend_kind to asp-based values',
	up(db) {
		// SQLite doesn't support ALTER CHECK CONSTRAINT, so we need to:
		// 1. Create a new table with the updated constraint
		// 2. Copy data, migrating legacy values to 'asp'
		// 3. Drop old table and rename new one

		db.exec(`
			-- Create new sessions table with updated constraint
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
				work_item_id TEXT,
				harness_session_id TEXT
			);

			-- Copy data, migrating legacy backend_kind values to 'asp'
			INSERT INTO sessions_new (
				session_id, project_id, status, created_at, last_activity_at,
				name, description, backend_kind, backend_json, source_json, gateway_meta_json,
				work_item_id, harness_session_id
			)
			SELECT
				session_id, project_id, status, created_at, last_activity_at,
				name, description,
				CASE backend_kind
					WHEN 'agent-sdk' THEN 'asp'
					WHEN 'agent-sdk-session' THEN 'asp'
					WHEN 'pi' THEN 'asp'
					ELSE backend_kind
				END AS backend_kind,
				backend_json, source_json, gateway_meta_json,
				work_item_id, harness_session_id
			FROM sessions;

			-- Drop old table and rename new one
			DROP TABLE sessions;
			ALTER TABLE sessions_new RENAME TO sessions;

			-- Recreate indexes
			CREATE INDEX IF NOT EXISTS sessions_project_id ON sessions(project_id);
			CREATE INDEX IF NOT EXISTS sessions_last_activity ON sessions(last_activity_at);
		`);
	},
};
