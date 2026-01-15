import type { Migration } from './index.js';

/**
 * Migration 017: Extend runs table for multi-agent WorkItem support
 *
 * Adds columns to runs for:
 * - work_item_id: links run to a WorkItem (coordination hub)
 * - kind: run type (triage, implement, review, test, fix, coord)
 * - role_name: assigned role (triager, implementer, reviewer, tester, coordinator)
 * - agent_id: stable agent identity
 * - parent_run_id: for hierarchical run composition
 * - workspace_id: where code changes happen
 * - required_locks_json: declared lock needs
 * - last_heartbeat_at: for stalled agent detection
 *
 * Key design decisions:
 * - work_item_id FK uses SET NULL to preserve run history if WorkItem deleted
 * - parent_run_id enables coordinator → worker relationships
 * - last_heartbeat_at drives "stalled agent" UX
 */
export const migration017: Migration = {
	version: 17,
	description: 'extend runs table for multi-agent WorkItem support',
	up(db) {
		// Add work item and role columns
		db.exec(`
			ALTER TABLE runs ADD COLUMN work_item_id TEXT REFERENCES work_items(work_item_id) ON DELETE SET NULL;
			ALTER TABLE runs ADD COLUMN kind TEXT;
			ALTER TABLE runs ADD COLUMN role_name TEXT;
			ALTER TABLE runs ADD COLUMN agent_id TEXT;
			ALTER TABLE runs ADD COLUMN parent_run_id TEXT;
			ALTER TABLE runs ADD COLUMN workspace_id TEXT;
			ALTER TABLE runs ADD COLUMN required_locks_json TEXT;
			ALTER TABLE runs ADD COLUMN last_heartbeat_at INTEGER;
		`);

		// Add indexes for new columns
		db.exec(`
			CREATE INDEX IF NOT EXISTS runs_work_item ON runs(work_item_id) WHERE work_item_id IS NOT NULL;
			CREATE INDEX IF NOT EXISTS runs_parent ON runs(parent_run_id) WHERE parent_run_id IS NOT NULL;
			CREATE INDEX IF NOT EXISTS runs_kind ON runs(kind) WHERE kind IS NOT NULL;
			CREATE INDEX IF NOT EXISTS runs_role ON runs(role_name) WHERE role_name IS NOT NULL;
		`);
	},
};
