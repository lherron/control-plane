import type { Migration } from './index.js';

/**
 * Migration 012: Create hook_catalog table
 *
 * The hook_catalog table stores reusable hook definitions with TypeScript source.
 *
 * Key design decisions:
 * - hook_id is the stable identifier (matches file-based hookId)
 * - name is the display name for the hook
 * - events_json stores the array of event types the hook listens to
 * - typescript contains the full hook.ts source code
 * - content_hash is SHA-256 of typescript for integrity verification
 * - Timestamps stored as INTEGER ms
 */
export const migration012: Migration = {
	version: 12,
	description: 'create hook_catalog table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS hook_catalog (
				hook_id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				events_json TEXT NOT NULL,
				typescript TEXT NOT NULL,
				content_hash TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);

			CREATE INDEX IF NOT EXISTS hook_catalog_name ON hook_catalog(name);
		`);
	},
};
