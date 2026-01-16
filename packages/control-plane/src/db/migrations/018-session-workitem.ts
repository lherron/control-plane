import type { Migration } from './index.js';

/**
 * Migration 018: Add WorkItem association to sessions
 *
 * Enables sessions to be associated with WorkItems and roles for multi-agent
 * coordination. This allows:
 * - Listing all sessions working on a WorkItem
 * - Resuming sessions by role name (e.g., "resume implementer session")
 * - Multiple sessions per (workItemId, roleName) for concurrent agents
 *
 * Key design decisions:
 * - work_item_id FK uses SET NULL to preserve session if WorkItem deleted
 * - No unique constraint on (work_item_id, role_name) - allows multiple
 *   concurrent sessions per role (e.g., 3 implementers)
 * - Sessions are identified by name within (workItemId, roleName) scope
 */
export const migration018: Migration = {
	version: 18,
	description: 'add workitem association to sessions',
	up(db) {
		// Add workitem and role columns
		db.exec(`
			ALTER TABLE sessions ADD COLUMN work_item_id TEXT REFERENCES work_items(work_item_id) ON DELETE SET NULL;
			ALTER TABLE sessions ADD COLUMN role_name TEXT;
		`);

		// Add indexes for efficient lookups
		db.exec(`
			CREATE INDEX IF NOT EXISTS sessions_work_item ON sessions(work_item_id) WHERE work_item_id IS NOT NULL;
			CREATE INDEX IF NOT EXISTS sessions_work_item_role ON sessions(work_item_id, role_name) WHERE work_item_id IS NOT NULL AND role_name IS NOT NULL;
		`);
	},
};
