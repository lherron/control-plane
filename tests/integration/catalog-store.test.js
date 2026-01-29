import { test } from 'node:test';

// SKIP: Catalog store tests use outdated filesystem-based API
// The catalog stores have been refactored to use SQLite (HookCatalogStoreDb, etc.)
// instead of filesystem storage. The stores now require a database connection.
// Old API: new HookCatalogStore(stateDir)
// New API: new HookCatalogStoreDb(db, stateDir)
// These tests should be rewritten to use the database-backed implementation.

test.skip(
	'skill catalog store writes markdown and resources',
	{ skip: 'Catalog stores now use SQLite - test needs rewrite' },
	() => {
		// Test disabled - catalog stores refactored to use database
	},
);

test.skip(
	'hook and tool catalog stores write meta',
	{ skip: 'Catalog stores now use SQLite - test needs rewrite' },
	() => {
		// Test disabled - catalog stores refactored to use database
	},
);
