import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { GatewayWsClient } from '@lherron/gateway-core';
import { reserveTestPort } from '../helpers/net.js';
import { gracefulShutdown } from '../helpers/shutdown.js';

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

async function waitForSessionEventType(client, type, timeoutMs = 5000) {
	const start = Date.now();
	for (;;) {
		const elapsed = Date.now() - start;
		if (elapsed > timeoutMs) {
			throw new Error(`Timed out waiting for cp.session.event type=${type}`);
		}
		const [eventEnv] = await once(client, 'cp.session.event');
		if (eventEnv.payload?.event?.type === type) {
			return eventEnv;
		}
	}
}

let cpProc;
let wsUrl;
let baseUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-${randomUUID()}`;
	const { port, bindHost, clientHost } = await reserveTestPort();
	baseUrl = `http://${clientHost}:${port}`;
	wsUrl = `ws://${clientHost}:${port}/ws`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-terminal-itest-'));

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			CP_TOKEN: token,
			CP_PORT: String(port),
			CP_HOST: bindHost,
			CP_STATE_DIR: stateDir,
			CP_SESSION_BACKEND: 'mock',
		},
	});
	cpProc.stderr.on('data', (d) => process.stderr.write(d));

	await waitForHealth(`${baseUrl}/health`, 10_000);
});

after(async () => {
	await gracefulShutdown(cpProc);
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
});

async function createProject() {
	const projectId = `space-${randomUUID().slice(0, 8)}`;
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-project-'));

	const res = await fetch(`${baseUrl}/admin/projects`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({ projectId, rootDir }),
	});
	if (!res.ok) throw new Error(`Failed to create project: ${res.status}`);

	return { projectId, rootDir };
}

test('terminal gateway connects with kind=terminal', { timeout: 10_000 }, async () => {
	const gatewayId = `terminal-${randomUUID().slice(0, 6)}`;
	const client = new GatewayWsClient({
		url: wsUrl,
		hello: {
			gatewayId,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 100000,
			},
			authToken: token,
		},
	});

	try {
		const helloP = once(client, 'cp.hello');
		await client.connect();
		const [helloEnv] = await helloP;
		assert.equal(helloEnv.payload.protocolVersion, 2);
	} finally {
		client.close();
	}
});

test('terminal gateway receives snapshot on session subscribe', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const terminalGatewayId = `terminal-${randomUUID().slice(0, 6)}`;

	const terminal = new GatewayWsClient({
		url: wsUrl,
		hello: {
			gatewayId: terminalGatewayId,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 100000,
			},
			authToken: token,
		},
	});

	try {
		const terminalHelloP = once(terminal, 'cp.hello');
		await terminal.connect();
		await terminalHelloP;

		// Subscribe using session events protocol
		const ackP = once(terminal, 'cp.session.subscribe.ack');
		terminal.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			wantSnapshot: true,
		});

		const [ackEnv] = await ackP;
		assert.ok(ackEnv.payload.snapshot, 'Should receive snapshot in subscribe ack');
		assert.equal(ackEnv.payload.projectId, projectId);
	} finally {
		terminal.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('terminal gateway can send input to start a run', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `terminal-${randomUUID().slice(0, 6)}`;

	const client = new GatewayWsClient({
		url: wsUrl,
		hello: {
			gatewayId,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 100000,
			},
			authToken: token,
		},
	});

	try {
		const helloP = once(client, 'cp.hello');
		await client.connect();
		await helloP;

		// Subscribe first using session events protocol
		const ackP = once(client, 'cp.session.subscribe.ack');
		client.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			wantSnapshot: true,
		});
		await ackP;

		// Send input to start a run using session events
		const eventP = once(client, 'cp.session.event');
		client.send('gateway.session.input', {
			projectId,
			content: 'test prompt from terminal',
		});

		void eventP;
		const eventEnv = await waitForSessionEventType(client, 'run_queued');
		assert.ok(eventEnv.payload.event, 'Should receive session event');
		assert.equal(eventEnv.payload.event.type, 'run_queued');
		assert.ok(eventEnv.payload.event.runId, 'Event should have runId');
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('terminal gateway can send action for permission approval', { timeout: 20_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `terminal-${randomUUID().slice(0, 6)}`;

	const client = new GatewayWsClient({
		url: wsUrl,
		hello: {
			gatewayId,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 100000,
			},
			authToken: token,
		},
	});

	try {
		const helloP = once(client, 'cp.hello');
		await client.connect();
		await helloP;

		// Subscribe first
		const ackP = once(client, 'cp.session.subscribe.ack');
		client.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			wantSnapshot: true,
		});
		await ackP;

		// Start a run that will trigger a permission request
		const eventP = once(client, 'cp.session.event');
		client.send('gateway.session.input', {
			projectId,
			content: 'run something that needs permission',
		});

		void eventP;
		const eventEnv = await waitForSessionEventType(client, 'run_queued');
		const runId = eventEnv.payload.event?.runId;
		assert.ok(runId, 'Should have runId in event');

		// Send an action (the mock backend may or may not handle it, but it shouldn't crash)
		client.send('gateway.session.action', {
			projectId,
			runId,
			actionId: 'perm:test:allow',
			at: Date.now(),
		});

		// Give control plane a moment to process
		await delay(200);

		// Just verify we're still connected after sending action
		assert.ok(
			client.readyState === 1 || client.ws?.readyState === 1,
			'Client should still be connected after action',
		);
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('terminal gateway handles connection loss gracefully', { timeout: 15_000 }, async () => {
	const gatewayId = `terminal-${randomUUID().slice(0, 6)}`;

	const client = new GatewayWsClient({
		url: wsUrl,
		hello: {
			gatewayId,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 100000,
			},
			authToken: token,
		},
	});

	try {
		const helloP = once(client, 'cp.hello');
		await client.connect();
		await helloP;

		// Manually close connection to simulate disconnect
		const closeP = once(client, 'close');
		client.close();
		await closeP;

		// Verify the close event was emitted
		assert.ok(true, 'Client emitted close event on disconnect');
	} finally {
		// Client already closed
	}
});
