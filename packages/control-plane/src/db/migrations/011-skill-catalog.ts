import type { Migration } from './index.js';

/**
 * Migration 011: Create skill_catalog and skill_resources tables
 *
 * The skill_catalog table stores reusable skill definitions with markdown content.
 * The skill_resources table stores file resources (images, attachments) as BLOBs.
 *
 * Key design decisions:
 * - skill_id is the stable identifier (matches file-based skillId)
 * - markdown contains the full SKILL.md content
 * - frontmatter_json stores parsed frontmatter metadata
 * - content_hash is SHA-256 of markdown for integrity verification
 * - skill_resources uses composite PK (skill_id, path) with ON DELETE CASCADE
 * - Resources stored as BLOBs with content_hash for deduplication
 * - Timestamps stored as INTEGER ms
 */
export const migration011: Migration = {
	version: 11,
	description: 'create skill_catalog and skill_resources tables',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS skill_catalog (
				skill_id TEXT PRIMARY KEY,
				markdown TEXT NOT NULL,
				frontmatter_json TEXT,
				content_hash TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);

			CREATE TABLE IF NOT EXISTS skill_resources (
				skill_id TEXT NOT NULL REFERENCES skill_catalog(skill_id) ON DELETE CASCADE,
				path TEXT NOT NULL CHECK (path <> ''),
				content BLOB NOT NULL,
				content_hash TEXT NOT NULL,
				size_bytes INTEGER NOT NULL,
				mime_type TEXT,
				last_updated_at INTEGER NOT NULL,
				PRIMARY KEY (skill_id, path)
			);

			CREATE INDEX IF NOT EXISTS skill_resources_skill_id ON skill_resources(skill_id);
		`);
	},
};
