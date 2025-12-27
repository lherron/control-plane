import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RuntimePatchStore } from '../../packages/control-plane/dist/runtime-patch-store.js';

const sessionId = 'session-test';

test('runtime patch store handles run vs session scope', () => {
	const store = new RuntimePatchStore();
	store.addPatch(sessionId, {
		type: 'append',
		scope: 'session',
		target: 'userPrompt',
		content: 'a',
		reason: 'test',
		actor: 'tester',
	});
	store.addPatch(sessionId, {
		type: 'prepend',
		scope: 'run',
		target: 'userPrompt',
		content: 'b',
		reason: 'test',
		actor: 'tester',
	});

	const sessionPatches = store.getSessionPatches(sessionId);
	assert.equal(sessionPatches.length, 1);

	const runPatches = store.consumeRunPatches(sessionId);
	assert.equal(runPatches.length, 1);
	assert.equal(store.listPatches(sessionId).length, 1);
});
