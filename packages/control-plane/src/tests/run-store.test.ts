import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { NormalizedInput, Run } from '@lherron/shared';
import { RunStore } from '../run-store.js';

function createRun(runId: string, status: Run['status'] = 'queued'): Run {
	const input: NormalizedInput = {
		gatewayId: 'terminal',
		conversation: { kind: 'terminal' },
		projectId: 'project-1',
		ui: { gatewayId: 'terminal', kind: 'stream', id: 'main' },
		content: 'test',
		receivedAt: Date.now(),
		inputKind: 'message',
	};
	return {
		runId,
		projectId: 'project-1',
		sessionId: 'session-1',
		createdAt: Date.now(),
		input,
		ui: input.ui,
		status,
	};
}

describe('RunStore claimNextForSession', () => {
	test('claims next queued run and marks it active atomically', () => {
		const store = new RunStore({});
		const key = 'project-1:session-1';
		const run = createRun('run-1', 'queued');

		store.setRun(run);
		store.enqueue(key, run);

		const claimed = store.claimNextForSession(key);
		assert.equal(claimed?.runId, run.runId);
		assert.equal(store.getActive(key)?.runId, run.runId);
		assert.equal(store.getQueue(key)?.length ?? 0, 0);
	});
});

