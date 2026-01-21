import type { Migration } from './index.js';

/**
 * Migration 025: Add specs table
 *
 * Stores spec documents with sections and items as JSON.
 * Supports optimistic concurrency control via revision numbers.
 */
export const migration025: Migration = {
	version: 25,
	description: 'add specs table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS specs (
				id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
				slug TEXT NOT NULL,
				title TEXT NOT NULL,
				version TEXT NOT NULL DEFAULT '0.1.0',
				rev INTEGER NOT NULL DEFAULT 0,
				overview TEXT NOT NULL DEFAULT '',
				sections TEXT NOT NULL DEFAULT '[]',
				schema_version INTEGER NOT NULL DEFAULT 1,
				session_id TEXT,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				created_by TEXT,
				updated_by TEXT,
				UNIQUE(project_id, slug)
			);
		`);
		db.exec(`
			CREATE INDEX IF NOT EXISTS idx_specs_project_id
				ON specs(project_id);
		`);
		db.exec(`
			CREATE INDEX IF NOT EXISTS idx_specs_updated_at
				ON specs(updated_at DESC);
		`);
	},
};
