/**
 * Integration tests for session events permission request/decision flow.
 *
 * Tests:
 * - permission_request event is emitted when hook triggers permission
 * - permission_decision event is emitted on gateway.session.action
 * - Decision types: allow, deny, always_allow
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { GatewayWsClient } from '@lherron/gateway-core';

async function getFreePort() {
	return await new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.on('error', reject);
		srv.listen(0, '127.0.0.1', () => {
			const addr = srv.address();
			if (!addr || typeof addr === 'string') return reject(new Error('Failed to get port'));
			srv.close((err) => (err ? reject(err) : resolve(addr.port)));
		});
	});
}

async function waitForHealth(url, timeoutMs) {
	const start = Date.now();
	for (;;) {
		try {
			const res = await fetch(url);
			if (res.ok) return;
		} catch {
			// ignore
		}
		if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${url}`);
		await delay(50);
	}
}

let cpProc;
let wsUrl;
let baseUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	wsUrl = `ws://127.0.0.1:${port}/ws`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-session-events-permission-itest-'));

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			REX_TOKEN: token,
			REX_CP_PORT: String(port),
			REX_CP_HOST: '127.0.0.1',
			REX_STATE_DIR: stateDir,
			REX_SESSION_BACKEND: 'mock',
		},
	});
	cpProc.stderr.on('data', (d) => process.stderr.write(d));

	await waitForHealth(`${baseUrl}/health`, 10_000);
});

after(async () => {
	if (cpProc && !cpProc.killed) {
		cpProc.kill('SIGTERM');
		await Promise.race([once(cpProc, 'exit'), delay(2_000)]);
		if (!cpProc.killed) cpProc.kill('SIGKILL');
	}
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
});

async function createProject() {
	const projectId = `proj-${randomUUID().slice(0, 8)}`;
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-proj-'));

	const res = await fetch(`${baseUrl}/admin/projects`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-rex-token': token,
		},
		body: JSON.stringify({ projectId, rootDir, permissionPolicy: { alwaysAllowTools: [] } }),
	});
	if (!res.ok) throw new Error(`Failed to create project: ${res.status}`);

	return { projectId, rootDir };
}

function createClient(gatewayId) {
	return new GatewayWsClient({
		url: wsUrl,
		hello: {
			gatewayId,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 10000,
			},
			authToken: token,
		},
	});
}

function collectEvents(client, eventCollector) {
	client.on('cp.session.event', (env) => {
		eventCollector.push(env.payload);
	});
}

async function waitForEvent(events, predicate, timeoutMs = 5000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		const match = events.find(predicate);
		if (match) return match;
		await delay(50);
	}
	throw new Error(
		`Timed out waiting for event. Received: ${JSON.stringify(events.map((e) => e.event?.type))}`,
	);
}

async function postPermissionRequest(rootDir, toolName, toolUseId) {
	return fetch(`${baseUrl}/hooks/permission`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', 'x-rex-token': token },
		body: JSON.stringify({
			hook: {
				hook_event_name: 'PermissionRequest',
				cwd: rootDir,
				tool_name: toolName,
				tool_use_id: toolUseId,
			},
			meta: { hookRunId: randomUUID(), pid: 1, ts: Date.now() },
		}),
	});
}

test(
	'permission_request event is emitted when permission is requested',
	{ timeout: 20_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `perm-req-${randomUUID().slice(0, 6)}`;
		const client = createClient(gatewayId);

		try {
			await client.connect();
			await once(client, 'cp.hello');

			// Subscribe to session events
			const ackP = once(client, 'cp.session.subscribe.ack');
			client.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});
			await ackP;

			const events = [];
			collectEvents(client, events);

			await delay(100);

			// Start a run first
			client.send('gateway.session.input', {
				projectId,
				content: 'test permission',
			});

			// Wait for run to start
			await waitForEvent(events, (e) => e.event?.type === 'run_started');

			// Trigger a permission request
			const toolUseId = `tu-${randomUUID()}`;
			const permissionFetch = postPermissionRequest(rootDir, 'Bash', toolUseId);

			// Should receive permission_request event
			const permReqEvent = await waitForEvent(
				events,
				(e) => e.event?.type === 'permission_request',
				5000,
			);

			assert.equal(permReqEvent.event.type, 'permission_request');
			assert.equal(permReqEvent.event.toolUseId, toolUseId);
			assert.equal(permReqEvent.event.toolName, 'Bash');
			assert.ok(permReqEvent.event.requestId, 'Should have requestId');
			assert.ok(Array.isArray(permReqEvent.event.actions), 'Should have actions array');
			assert.ok(permReqEvent.event.actions.length > 0, 'Should have at least one action');

			// Find approve action and send decision (action kind is 'approve', not 'allow')
			const allowAction = permReqEvent.event.actions.find((a) => a.kind === 'approve');
			assert.ok(allowAction, 'Should have approve action');

			client.send('gateway.session.action', {
				projectId,
				runId: permReqEvent.runId,
				actionId: allowAction.id,
				actor: { userId: 'test', display: 'Test User' },
				at: Date.now(),
			});

			// Wait for permission_decision event
			const decisionEvent = await waitForEvent(
				events,
				(e) => e.event?.type === 'permission_decision',
				5000,
			);

			assert.equal(decisionEvent.event.type, 'permission_decision');
			assert.equal(decisionEvent.event.toolUseId, toolUseId);
			assert.equal(decisionEvent.event.decision, 'allow');
			assert.equal(decisionEvent.event.source, 'user');

			// Permission request should complete successfully
			const permRes = await permissionFetch;
			assert.equal(permRes.ok, true);
			const body = await permRes.json();
			assert.equal(body.decision, 'allow');
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test('permission_decision with deny is emitted correctly', { timeout: 20_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `perm-deny-${randomUUID().slice(0, 6)}`;
	const client = createClient(gatewayId);

	try {
		await client.connect();
		await once(client, 'cp.hello');

		const ackP = once(client, 'cp.session.subscribe.ack');
		client.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await ackP;

		const events = [];
		collectEvents(client, events);

		await delay(100);

		// Start a run
		client.send('gateway.session.input', {
			projectId,
			content: 'test deny',
		});

		await waitForEvent(events, (e) => e.event?.type === 'run_started');

		// Trigger permission request
		const toolUseId = `tu-${randomUUID()}`;
		const permissionFetch = postPermissionRequest(rootDir, 'Write', toolUseId);

		// Wait for permission_request event
		const permReqEvent = await waitForEvent(
			events,
			(e) => e.event?.type === 'permission_request',
			5000,
		);

		// Find deny action and send decision
		const denyAction = permReqEvent.event.actions.find((a) => a.kind === 'deny');
		assert.ok(denyAction, 'Should have deny action');

		client.send('gateway.session.action', {
			projectId,
			runId: permReqEvent.runId,
			actionId: denyAction.id,
			actor: { userId: 'test', display: 'Test User' },
			at: Date.now(),
		});

		// Wait for permission_decision event with deny
		const decisionEvent = await waitForEvent(
			events,
			(e) => e.event?.type === 'permission_decision',
			5000,
		);

		assert.equal(decisionEvent.event.decision, 'deny');
		assert.equal(decisionEvent.event.toolUseId, toolUseId);

		const permRes = await permissionFetch;
		assert.equal(permRes.ok, true);
		const body = await permRes.json();
		assert.equal(body.decision, 'deny');
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test(
	'always_allow stores policy and auto-allows subsequent requests',
	{ timeout: 25_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `perm-always-${randomUUID().slice(0, 6)}`;
		const client = createClient(gatewayId);
		const toolName = 'Edit';

		try {
			await client.connect();
			await once(client, 'cp.hello');

			const ackP = once(client, 'cp.session.subscribe.ack');
			client.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});
			await ackP;

			const events = [];
			collectEvents(client, events);

			await delay(100);

			// Start a run
			client.send('gateway.session.input', {
				projectId,
				content: 'test always allow',
			});

			await waitForEvent(events, (e) => e.event?.type === 'run_started');

			// First permission request - choose always_allow
			const toolUseId1 = `tu-${randomUUID()}`;
			const permissionFetch1 = postPermissionRequest(rootDir, toolName, toolUseId1);

			const permReqEvent1 = await waitForEvent(
				events,
				(e) => e.event?.type === 'permission_request',
				5000,
			);

			const alwaysAllowAction = permReqEvent1.event.actions.find((a) => a.kind === 'always_allow');
			assert.ok(alwaysAllowAction, 'Should have always_allow action');

			client.send('gateway.session.action', {
				projectId,
				runId: permReqEvent1.runId,
				actionId: alwaysAllowAction.id,
				actor: { userId: 'test', display: 'Test User' },
				at: Date.now(),
			});

			// Wait for decision with always_allow
			const decisionEvent1 = await waitForEvent(
				events,
				(e) => e.event?.type === 'permission_decision',
				5000,
			);
			assert.equal(decisionEvent1.event.decision, 'always_allow');

			const permRes1 = await permissionFetch1;
			assert.equal(permRes1.ok, true);

			// Clear permission_request events to detect new ones
			const prevPermReqCount = events.filter((e) => e.event?.type === 'permission_request').length;

			// Second permission request for same tool - should auto-allow
			const toolUseId2 = `tu-${randomUUID()}`;
			const permRes2 = await postPermissionRequest(rootDir, toolName, toolUseId2);

			assert.equal(permRes2.ok, true);
			const body2 = await permRes2.json();
			assert.equal(body2.decision, 'allow', 'Second request should be auto-allowed');

			// Wait a bit and check no new permission_request event was emitted (it was auto-allowed)
			await delay(500);
			const newPermReqCount = events.filter((e) => e.event?.type === 'permission_request').length;

			// Should have a permission_decision with source='policy' for the auto-allowed one
			const autoDecision = events.find(
				(e) =>
					e.event?.type === 'permission_decision' &&
					e.event?.toolUseId === toolUseId2 &&
					e.event?.source === 'policy',
			);
			assert.ok(autoDecision, 'Should have auto-allowed decision with source=policy');
			assert.equal(
				newPermReqCount,
				prevPermReqCount,
				'No new permission_request should be sent for auto-allowed',
			);
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test('permission_request includes action details', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `perm-actions-${randomUUID().slice(0, 6)}`;
	const client = createClient(gatewayId);

	try {
		await client.connect();
		await once(client, 'cp.hello');

		const ackP = once(client, 'cp.session.subscribe.ack');
		client.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await ackP;

		const events = [];
		collectEvents(client, events);

		await delay(100);

		client.send('gateway.session.input', {
			projectId,
			content: 'test actions',
		});

		await waitForEvent(events, (e) => e.event?.type === 'run_started');

		const toolUseId = `tu-${randomUUID()}`;
		const permissionFetch = postPermissionRequest(rootDir, 'Bash', toolUseId);

		const permReqEvent = await waitForEvent(
			events,
			(e) => e.event?.type === 'permission_request',
			5000,
		);

		// Verify action structure
		const actions = permReqEvent.event.actions;
		assert.ok(actions.length >= 2, 'Should have at least allow and deny actions');

		for (const action of actions) {
			assert.ok(action.id, 'Action should have id');
			assert.ok(action.kind, 'Action should have kind');
			assert.ok(action.label, 'Action should have label');
		}

		// Verify expected action kinds (approve, deny, always_allow)
		const kinds = new Set(actions.map((a) => a.kind));
		assert.ok(kinds.has('approve'), 'Should have approve action');
		assert.ok(kinds.has('deny'), 'Should have deny action');

		// Send approve to complete the request
		const allowAction = actions.find((a) => a.kind === 'approve');
		client.send('gateway.session.action', {
			projectId,
			runId: permReqEvent.runId,
			actionId: allowAction.id,
			actor: { userId: 'test', display: 'Test' },
			at: Date.now(),
		});

		await permissionFetch;
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('permission events reference correct runId and projectId', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `perm-ids-${randomUUID().slice(0, 6)}`;
	const client = createClient(gatewayId);

	try {
		await client.connect();
		await once(client, 'cp.hello');

		const ackP = once(client, 'cp.session.subscribe.ack');
		client.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await ackP;

		const events = [];
		collectEvents(client, events);

		await delay(100);

		client.send('gateway.session.input', {
			projectId,
			content: 'test ids',
		});

		// Get the runId from run_started event
		const runStarted = await waitForEvent(events, (e) => e.event?.type === 'run_started');
		const runId = runStarted.event.runId;

		const toolUseId = `tu-${randomUUID()}`;
		const permissionFetch = postPermissionRequest(rootDir, 'Read', toolUseId);

		const permReqEvent = await waitForEvent(
			events,
			(e) => e.event?.type === 'permission_request',
			5000,
		);

		// Verify envelope has correct projectId and runId
		assert.equal(
			permReqEvent.projectId,
			projectId,
			'permission_request should have correct projectId',
		);
		assert.equal(permReqEvent.runId, runId, 'permission_request should have correct runId');

		// Event payload should also have these
		assert.equal(permReqEvent.event.projectId, projectId, 'Event payload should have projectId');
		assert.equal(permReqEvent.event.runId, runId, 'Event payload should have runId');

		const allowAction = permReqEvent.event.actions.find((a) => a.kind === 'approve');
		client.send('gateway.session.action', {
			projectId,
			runId: permReqEvent.runId,
			actionId: allowAction.id,
			actor: { userId: 'test', display: 'Test' },
			at: Date.now(),
		});

		const decisionEvent = await waitForEvent(
			events,
			(e) => e.event?.type === 'permission_decision',
			5000,
		);
		assert.equal(
			decisionEvent.projectId,
			projectId,
			'permission_decision should have correct projectId',
		);
		assert.equal(decisionEvent.runId, runId, 'permission_decision should have correct runId');

		await permissionFetch;
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});
