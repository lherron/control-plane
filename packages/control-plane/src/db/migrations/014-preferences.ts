import type { Migration } from './index.js';

/**
 * Migration 014: Create preferences table
 *
 * The preferences table stores per-project user preferences for Master/Blaster workflows.
 * Each preference is keyed by (project_id, key) with JSON-encoded scalar values.
 *
 * Key design decisions:
 * - Composite primary key on (project_id, key) for efficient lookups
 * - value_json stores JSON-encoded scalar (string/number/boolean/null)
 * - Cascade delete when project is removed
 * - Setting a preference to null clears it (delete row in application layer)
 * - Not part of legacy flat-file migration; starts empty
 *
 * Resolves TODO at preference-store.ts:24: "Persist to disk for durability across restarts"
 */
export const migration014: Migration = {
	version: 14,
	description: 'create preferences table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS preferences (
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
				key TEXT NOT NULL CHECK (key <> ''),
				value_json TEXT NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (project_id, key)
			);

			CREATE INDEX IF NOT EXISTS preferences_project ON preferences(project_id);
		`);
	},
};
