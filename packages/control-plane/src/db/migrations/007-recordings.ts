import type { Migration } from './index.js';

/**
 * Migration 007: Create recordings table
 *
 * Recordings capture hook events for playback and debugging.
 * Events are stored as file-backed JSONL by default (events_storage='jsonl').
 *
 * Key design decisions:
 * - File-backed events avoid DB bloat for high-volume recordings
 * - events_root_kind + events_path allow secure file resolution
 * - CHECK constraint ensures storage consistency (jsonl requires path, db does not)
 * - hook_counts_json tracks event counts per hook type
 * - Foreign key to projects with CASCADE delete
 */
export const migration007: Migration = {
	version: 7,
	description: 'create recordings table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS recordings (
				recording_id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
				name TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('recording', 'stopped')),
				started_at INTEGER NOT NULL,
				stopped_at INTEGER,
				event_count INTEGER NOT NULL DEFAULT 0,
				hook_counts_json TEXT,
				events_storage TEXT NOT NULL DEFAULT 'jsonl' CHECK (events_storage IN ('jsonl','db')),
				events_root_kind TEXT,
				events_path TEXT,
				CHECK (
					(events_storage='jsonl' AND events_root_kind IS NOT NULL AND events_path IS NOT NULL) OR
					(events_storage='db' AND events_root_kind IS NULL AND events_path IS NULL)
				)
			);

			CREATE INDEX IF NOT EXISTS recordings_project ON recordings(project_id);
			CREATE INDEX IF NOT EXISTS recordings_status ON recordings(status);
		`);
	},
};
