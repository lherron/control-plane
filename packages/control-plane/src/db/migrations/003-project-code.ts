import type { Migration } from './index.js';

/**
 * Migration 003: Create project_code and project_code_resources tables
 *
 * Stores inline skills, hooks, and tools per project.
 * Resources are stored as binary blobs with content hashes.
 */
export const migration003: Migration = {
	version: 3,
	description: 'create project_code and project_code_resources tables',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS project_code (
				code_id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
				kind TEXT NOT NULL CHECK (kind IN ('skill', 'hook', 'tool')),
				name TEXT NOT NULL,
				markdown TEXT,
				typescript TEXT,
				schema_json TEXT,
				events_json TEXT,
				created_at INTEGER NOT NULL
			);

			CREATE INDEX IF NOT EXISTS project_code_project_id ON project_code(project_id);
			CREATE INDEX IF NOT EXISTS project_code_project_kind ON project_code(project_id, kind);

			CREATE TABLE IF NOT EXISTS project_code_resources (
				code_id TEXT NOT NULL REFERENCES project_code(code_id) ON DELETE CASCADE,
				path TEXT NOT NULL,
				content BLOB NOT NULL,
				content_hash TEXT NOT NULL,
				size_bytes INTEGER NOT NULL,
				PRIMARY KEY (code_id, path)
			);
		`);
	},
};
