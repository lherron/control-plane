import type { Migration } from './index.js';

export const migration001: Migration = {
	version: 1,
	description: 'create schema_migrations and cp_kv tables',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS schema_migrations (
				version INTEGER PRIMARY KEY,
				applied_at INTEGER NOT NULL,
				description TEXT NOT NULL
			);

			CREATE TABLE IF NOT EXISTS cp_kv (
				k TEXT PRIMARY KEY,
				v TEXT NOT NULL
			);
		`);
	},
};
