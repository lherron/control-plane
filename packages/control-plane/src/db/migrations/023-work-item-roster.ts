import type { Migration } from './index.js';

/**
 * Migration 023: Add roster JSON to work_items
 *
 * Adds roster_json column to persist work item roster state.
 */
export const migration023: Migration = {
	version: 23,
	description: 'add roster_json to work_items',
	up(db) {
		db.exec(`
			ALTER TABLE work_items ADD COLUMN roster_json TEXT;
		`);
	},
};
