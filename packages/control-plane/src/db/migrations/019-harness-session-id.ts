import type { Migration } from './index.js';

/**
 * Migration 019: Add harness_session_id to sessions
 *
 * Adds the ASP harness session continuity key to the sessions table.
 * This opaque string is returned by ASP after the first successful turn
 * and is used to resume the same harness session on subsequent turns.
 *
 * Per the ASP-CP refactor spec:
 * - harnessSessionId is only available after the first turn executes successfully
 * - The harness is fixed for the lifetime of this ID
 * - CP is responsible for persisting and providing this on subsequent turns
 */
export const migration019: Migration = {
	version: 19,
	description: 'add harness_session_id to sessions',
	up(db) {
		db.exec(`
			ALTER TABLE sessions ADD COLUMN harness_session_id TEXT;
		`);

		// Index for finding session by harness session ID (useful for routing)
		db.exec(`
			CREATE INDEX IF NOT EXISTS sessions_harness_session_id ON sessions(harness_session_id) WHERE harness_session_id IS NOT NULL;
		`);
	},
};
