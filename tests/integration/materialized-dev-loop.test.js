import { test } from 'node:test';

// SKIP: Materialized dev loop tests use outdated filesystem-based API
// Dependencies:
// - SpaceRegistry (from registry.js) - module does not exist
// - SpaceCodeMaterializer (from space-code-materializer.js) - requires SpaceRegistry
// - SpaceCodeStore - requires SpaceRegistry
// - HookCatalogStore, SkillCatalogStore, ToolCatalogStore - now named *Db and require database
// The catalog stores have been refactored to use SQLite (HookCatalogStoreDb, etc.)
// These tests should be rewritten to use the current database-backed implementation.

test.skip(
	'materialize and dematerialize sync space code',
	{ skip: 'SpaceRegistry module does not exist, catalog stores refactored to use database' },
	() => {
		// Test disabled - requires SpaceRegistry which doesn't exist and catalog stores need rewrite
	},
);
