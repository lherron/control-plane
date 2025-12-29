import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
	HybridTriageService,
	SidecarOrchestrator,
	SidecarWorker,
	parseDecision,
} from '@lherron/sidecar';

test('sidecar serializes work per space', async () => {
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

test('sidecar triage routes simple commands to sidecar', async () => {
	const triage = new HybridTriageService();
	const result = await triage.triage(
		{
			gatewayId: 'gw',
			conversation: { kind: 'discord' },
			projectId: 'proj',
			ui: { gatewayId: 'gw', kind: 'stream', id: 'main' },
			content: '/status',
			receivedAt: Date.now(),
		},
		{ projectId: 'proj', sidecar: { enabled: true, mode: 'rules' } },
	);
	assert.equal(result.handler, 'sidecar');
});

test('sidecar triage routes complex tasks to agent', async () => {
	const triage = new HybridTriageService();
	const result = await triage.triage(
		{
			gatewayId: 'gw',
			conversation: { kind: 'discord' },
			projectId: 'proj',
			ui: { gatewayId: 'gw', kind: 'stream', id: 'main' },
			content: 'fix the bug in render.ts',
			receivedAt: Date.now(),
		},
		{ projectId: 'proj', sidecar: { enabled: true, mode: 'rules' } },
	);
	assert.equal(result.handler, 'agent');
});

test('parseDecision maps escalation fields', () => {
	const result = parseDecision({
		action: 'escalate',
		message: 'Working on it.',
		blaster_prompt: 'Fix the auth bug',
		conversation_context: 'User reported 401 errors',
		handled_indices: [2],
	});

	assert.equal(result.action, 'escalate');
	assert.equal(result.message, 'Working on it.');
	assert.equal(result.escalation?.prompt, 'Fix the auth bug');
	assert.equal(result.escalation?.conversationContext, 'User reported 401 errors');
	assert.deepEqual(result.handledIndices, [2]);
});
