import type { Migration } from './index.js';

/**
 * Migration 022: Ensure sessions.role_name exists
 *
 * Some environments applied migration 018 without adding role_name.
 * This migration backfills the missing column and indexes safely.
 */
export const migration022: Migration = {
	version: 22,
	description: 'ensure sessions role_name column',
	up(db) {
		const columns = db.prepare("PRAGMA table_info('sessions')").all() as Array<{ name: string }>;
		const hasRoleName = columns.some((column) => column.name === 'role_name');

		if (!hasRoleName) {
			db.exec(`
				ALTER TABLE sessions ADD COLUMN role_name TEXT;
			`);
		}

		db.exec(`
			CREATE INDEX IF NOT EXISTS sessions_work_item
				ON sessions(work_item_id)
				WHERE work_item_id IS NOT NULL;
			CREATE INDEX IF NOT EXISTS sessions_work_item_role
				ON sessions(work_item_id, role_name)
				WHERE work_item_id IS NOT NULL AND role_name IS NOT NULL;
		`);
	},
};
