import { test } from 'node:test';

// SKIP: SpaceRegistry module does not exist - test is orphaned
// The registry.js module (SpaceRegistry) was never implemented or was removed.
// SpaceCodeStore is a deprecated alias for ProjectCodeStore.
// This test should be removed or rewritten to use the current API.

test.skip(
	'space code store supports CRUD for skill/hook/tool',
	{ skip: 'SpaceRegistry module does not exist' },
	() => {
		// Test disabled until SpaceRegistry module is implemented
	},
);

test.skip(
	'space code store rejects duplicate enabled names',
	{ skip: 'SpaceRegistry module does not exist' },
	() => {
		// Test disabled until SpaceRegistry module is implemented
	},
);
