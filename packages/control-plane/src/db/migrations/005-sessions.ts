import type { Migration } from './index.js';

/**
 * Migration 005: Create sessions table
 *
 * Sessions track CP-owned session UUIDs, separate from backend session IDs.
 * Backend session IDs and metadata are stored in backend_json.
 */
export const migration005: Migration = {
	version: 5,
	description: 'create sessions table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS sessions (
				session_id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
				status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
				created_at INTEGER NOT NULL,
				last_activity_at INTEGER NOT NULL,
				name TEXT,
				description TEXT,
				backend_kind TEXT NOT NULL CHECK (backend_kind IN ('agent-sdk', 'agent-sdk-session', 'pi', 'playback', 'mock')),
				backend_json TEXT,
				source_json TEXT,
				gateway_meta_json TEXT
			);

			CREATE INDEX IF NOT EXISTS sessions_project_id ON sessions(project_id);
			CREATE INDEX IF NOT EXISTS sessions_last_activity ON sessions(last_activity_at);

			-- Add foreign key reference from bindings to sessions (SET NULL on delete)
			-- Note: SQLite doesn't support ALTER TABLE ADD CONSTRAINT, so we need to
			-- recreate the bindings table with the FK. For simplicity, we just add an
			-- index that will help with joins. The FK constraint is enforced at app level.
			CREATE INDEX IF NOT EXISTS bindings_by_session ON bindings(session_id);
		`);
	},
};
