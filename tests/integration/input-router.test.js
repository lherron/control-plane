import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InputRouter } from '../../packages/control-plane/dist/input-router.js';

function createDeps(overrides = {}) {
	const sent = [];
	const commandCalls = [];
	const masterInputs = [];
	const queued = [];

	const deps = {
		commandResponder: {
			async respond(input) {
				commandCalls.push(input.content);
				return {
					projectId: input.projectId,
					ui: input.ui,
					content: 'status-ok',
					persona: { id: 'master', displayName: 'Rex Master' },
				};
			},
		},
		master: {
			async decide(input) {
				masterInputs.push(input);
				return {
					action: 'respond',
					message: 'ok',
				};
			},
			async reset() {},
			async restart() {},
		},
		runs: {
			enqueue(input) {
				queued.push(input);
			},
			getActiveRun() {
				return undefined;
			},
		},
		registry: {
			getProject() {
				return {
					sidecar: { enabled: true },
					personas: { master: { id: 'master', displayName: 'Rex Master' } },
				};
			},
		},
		sendToGateway(_gatewayId, env) {
			sent.push(env);
		},
		...overrides,
	};

	return { deps, sent, commandCalls, masterInputs, queued };
}

const baseInput = {
	gatewayId: 'gw',
	conversation: { kind: 'discord' },
	projectId: 'proj',
	ui: { gatewayId: 'gw', kind: 'stream', id: 'main' },
	receivedAt: Date.now(),
};

test('input router uses command responder for /status', async () => {
	const { deps, sent, commandCalls, masterInputs, queued } = createDeps();
	const router = new InputRouter(deps);

	await router.routeInput('gw', { ...baseInput, content: '/status' });

	assert.equal(commandCalls.length, 1);
	assert.equal(masterInputs.length, 0);
	assert.equal(queued.length, 0);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].payload.content, 'status-ok');
});

test('input router batches held messages after run completion', async () => {
	const { deps, sent, masterInputs, queued } = createDeps();
	deps.master.decide = async (input) => {
		masterInputs.push(input);
		return {
			action: 'escalate',
			message: 'Queued for Blaster',
			escalation: { prompt: 'Run tests' },
		};
	};
	deps.runs.getActiveRun = () => ({ status: 'running' });

	const router = new InputRouter(deps);

	await router.routeInput('gw', { ...baseInput, content: 'first request' });
	await router.routeInput('gw', { ...baseInput, content: 'second request' });

	assert.equal(sent.length, 2);
	assert.equal(sent[0].payload.content.includes('Blaster'), true);

	await router.onRunCompleted('proj');

	assert.equal(masterInputs.length, 1);
	assert.equal(masterInputs[0].metadata.batchMode, 'true');
	assert.equal(masterInputs[0].content.includes('first request'), true);
	assert.equal(masterInputs[0].content.includes('second request'), true);
	assert.equal(queued.length, 1);
	assert.equal(queued[0].content.includes('Run tests'), true);
});
