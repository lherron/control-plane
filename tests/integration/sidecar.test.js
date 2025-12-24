import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { SidecarOrchestrator, SidecarWorker } from '@lherron/sidecar';

test('sidecar serializes work per project', async () => {
	const starts = [];
	const finishes = [];

	const worker = new SidecarWorker({
		async runTask(req) {
			starts.push(req.id);
			await delay(req.payload?.sleepMs ?? 0);
			finishes.push(req.id);
			return { id: req.id, ok: true, transformedPrompt: String(req.payload?.value ?? '') };
		},
	});

	const sidecar = new SidecarOrchestrator(worker, (projectId) => ({
		projectRoot: `/tmp/${projectId}`,
	}));

	const req1 = {
		id: 'r1',
		projectId: 'p1',
		source: { kind: 'cp' },
		kind: 'expand',
		payload: { sleepMs: 50, value: 1 },
		createdAt: Date.now(),
	};

	const req2 = {
		id: 'r2',
		projectId: 'p1',
		source: { kind: 'cp' },
		kind: 'expand',
		payload: { sleepMs: 0, value: 2 },
		createdAt: Date.now(),
	};

	const [o1, o2] = await Promise.all([sidecar.submit(req1), sidecar.submit(req2)]);
	assert.equal(o1.ok, true);
	assert.equal(o2.ok, true);
	assert.deepEqual(starts, ['r1', 'r2']);
	assert.deepEqual(finishes, ['r1', 'r2']);
});
