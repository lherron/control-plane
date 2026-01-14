import type { Migration } from './index.js';

/**
 * Migration 002: Create projects table
 *
 * Stores project configuration including JSON columns for complex fields.
 * All timestamps are INTEGER unix milliseconds.
 */
export const migration002: Migration = {
	version: 2,
	description: 'create projects table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS projects (
				project_id TEXT PRIMARY KEY,
				root_dir TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				permission_policy_json TEXT,
				session_backend_json TEXT,
				personas_json TEXT,
				sidecar_json TEXT,
				agent_spaces_json TEXT,
				asp_target_json TEXT,
				wrkq_db_path TEXT,
				wrkq_enabled INTEGER CHECK (wrkq_enabled IN (0, 1)),
				wrkq_display_name TEXT
			);

			CREATE INDEX IF NOT EXISTS projects_root_dir ON projects(root_dir);
		`);
	},
};
