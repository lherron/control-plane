import type { Migration } from './index.js';

/**
 * Migration 024: Add project rosters table
 *
 * Stores project-scoped roster JSON with timestamps.
 */
export const migration024: Migration = {
	version: 24,
	description: 'add project_rosters table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS project_rosters (
				project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE CASCADE,
				roster_json TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);
		`);
		db.exec(`
			CREATE INDEX IF NOT EXISTS project_rosters_updated_at
				ON project_rosters(updated_at DESC);
		`);
	},
};
