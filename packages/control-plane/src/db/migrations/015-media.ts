import type { Migration } from './index.js';

/**
 * Migration 015: Create media table
 *
 * The media table stores metadata for binary artifacts (images, files, etc.)
 * with support for both file-backed and database-backed storage modes.
 *
 * Key design decisions:
 * - Discriminated storage: either file-backed OR database-backed (enforced by CHECK)
 * - File-backed (default): storage_root_kind + relative_path, no BLOB data
 * - DB-backed (optional): data BLOB, no storage paths - for small files only
 * - Optional links to projectId or runId for context/cleanup
 * - storage_root_kind uses allowlisted roots: cp_media_dir, cp_state_dir
 *
 * Security considerations:
 * - relative_path must not contain ".." segments (validated in application layer)
 * - storage_root_kind maps to allowlisted directories only
 * - Never store absolute paths for serving
 */
export const migration015: Migration = {
	version: 15,
	description: 'create media table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS media (
				media_id TEXT PRIMARY KEY,
				filename TEXT,
				mime_type TEXT,
				size_bytes INTEGER NOT NULL,
				created_at INTEGER NOT NULL,
				storage_kind TEXT NOT NULL CHECK (storage_kind IN ('db', 'file')),
				storage_root_kind TEXT,
				relative_path TEXT,
				data BLOB,
				project_id TEXT REFERENCES projects(project_id) ON DELETE SET NULL,
				run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
				CHECK (
					(storage_kind = 'file' AND storage_root_kind IS NOT NULL AND relative_path IS NOT NULL AND data IS NULL) OR
					(storage_kind = 'db' AND data IS NOT NULL AND storage_root_kind IS NULL AND relative_path IS NULL)
				)
			);

			CREATE INDEX IF NOT EXISTS media_project ON media(project_id);
			CREATE INDEX IF NOT EXISTS media_run ON media(run_id);
			CREATE INDEX IF NOT EXISTS media_created ON media(created_at DESC);
		`);
	},
};
