import assert from 'node:assert/strict';
import { test } from 'node:test';

import { InjectionRegistry } from '../../packages/control-plane/dist/injection-registry.js';

const sessionId = 'session-inject';

test('injection registry stores and consumes injections', () => {
	const registry = new InjectionRegistry();
	const result = registry.create(sessionId, {
		kind: 'skill',
		name: 'skill-a',
		description: 'desc',
		markdown: '---\nname: Skill\n---\nBody',
		scope: 'run',
		reason: 'test',
		actor: 'tester',
	});
	assert.ok(result.injectionId);
	assert.equal(registry.list(sessionId).length, 1);

	const consumed = registry.consumeRunInjections(sessionId);
	assert.equal(consumed.length, 1);
	assert.equal(registry.list(sessionId).length, 0);
});
