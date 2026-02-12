import type { Migration } from './index.js';

/**
 * Migration 032: Add verbose column to bindings table
 *
 * Controls rendering verbosity for the binding. NULL means verbose (default).
 * 0 = non-verbose (only show final response), 1 = verbose (show everything).
 */
export const migration032: Migration = {
	version: 32,
	description: 'add verbose column to bindings',
	up(db) {
		db.exec(`
			ALTER TABLE bindings ADD COLUMN verbose INTEGER;
		`);
	},
};
