import type { Migration } from './index.js';

/**
 * Migration 008: Create session_outputs table
 *
 * Session outputs track file-backed artifacts (transcripts, pi sessions, etc.)
 * associated with sessions. The actual content remains on disk; this table
 * stores metadata and paths for secure resolution.
 *
 * Key design decisions:
 * - storage_root_kind + relative_path enable secure file serving
 * - path_abs is for debugging only; never used for serving
 * - content_hash allows ETag generation for caching
 * - Foreign key to sessions with CASCADE delete
 */
export const migration008: Migration = {
	version: 8,
	description: 'create session_outputs table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS session_outputs (
				output_id TEXT PRIMARY KEY,
				session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
				kind TEXT NOT NULL,
				storage_root_kind TEXT NOT NULL,
				relative_path TEXT NOT NULL,
				path_abs TEXT,
				size_bytes INTEGER,
				content_hash TEXT,
				created_at INTEGER NOT NULL,
				last_seen_at INTEGER,
				CHECK (relative_path <> '')
			);

			CREATE INDEX IF NOT EXISTS session_outputs_session ON session_outputs(session_id);
			CREATE INDEX IF NOT EXISTS session_outputs_kind ON session_outputs(kind);
		`);
	},
};
