import type { Migration } from './index.js';

/**
 * Migration 027: Create run_events table for event persistence
 *
 * Stores all run-scoped events (tool execution, messages, permissions, etc.)
 * as an append-only log. Enables run reconstruction after EventHub cache expiration.
 *
 * Key design decisions:
 * - No FK to runs table (soft reference) to allow audit trail persistence
 * - Payload truncated at write time with flag for UI indication
 * - Indexed by run_id + seq for efficient run reconstruction
 * - Indexed by project_id + created_at for project-wide queries
 */
export const migration027: Migration = {
	version: 27,
	description: 'create run_events table for event persistence',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS run_events (
				event_id INTEGER PRIMARY KEY AUTOINCREMENT,
				run_id TEXT NOT NULL,
				project_id TEXT NOT NULL,
				session_id TEXT,
				seq INTEGER NOT NULL,

				-- Event type and payload
				event_type TEXT NOT NULL,
				payload_json TEXT,
				payload_truncated INTEGER CHECK (payload_truncated IN (0, 1)),

				-- Timing
				created_at INTEGER NOT NULL
			);

			CREATE INDEX IF NOT EXISTS run_events_run_id ON run_events(run_id, seq);
			CREATE INDEX IF NOT EXISTS run_events_project ON run_events(project_id, created_at DESC);
		`);
	},
};
