import type { Migration } from './index.js';

/**
 * Migration 033: Add agent_id column to bindings table
 */
export const migration033: Migration = {
	version: 33,
	description: 'add agent_id column to bindings',
	up(db) {
		db.exec(`
			ALTER TABLE bindings ADD COLUMN agent_id TEXT;
		`);
	},
};
