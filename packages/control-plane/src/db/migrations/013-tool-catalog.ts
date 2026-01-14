import type { Migration } from './index.js';

/**
 * Migration 013: Create tool_catalog table
 *
 * The tool_catalog table stores reusable tool definitions with TypeScript source.
 *
 * Key design decisions:
 * - tool_id is the stable identifier (matches file-based toolId)
 * - name is the display name for the tool
 * - description provides tool documentation
 * - schema_json stores the JSON Schema for tool input/output
 * - typescript contains the full tool.ts source code
 * - content_hash is SHA-256 of typescript for integrity verification
 * - Timestamps stored as INTEGER ms
 */
export const migration013: Migration = {
	version: 13,
	description: 'create tool_catalog table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS tool_catalog (
				tool_id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				description TEXT NOT NULL,
				schema_json TEXT NOT NULL,
				typescript TEXT NOT NULL,
				content_hash TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);

			CREATE INDEX IF NOT EXISTS tool_catalog_name ON tool_catalog(name);
		`);
	},
};
