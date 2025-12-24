/**
 * Integration tests for session events subscribe/ack/snapshot protocol.
 *
 * Tests the new event-stream-centric protocol:
 * - gateway.session.subscribe → cp.session.subscribe.ack
 * - Snapshot includes seq, runs, and optional replay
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-session-events-subscribe-itest-'));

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
		body: JSON.stringify({ projectId, rootDir }),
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

test(
	'gateway.session.subscribe returns cp.session.subscribe.ack with snapshot',
	{ timeout: 10_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `sub-test-${randomUUID().slice(0, 6)}`;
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

			const [ackEnv] = await ackP;
			assert.equal(ackEnv.payload.projectId, projectId);
			assert.equal(ackEnv.payload.mode, 'watch');
			assert.equal(ackEnv.payload.streamId, 'main');
			assert.ok(ackEnv.payload.snapshot !== undefined, 'snapshot should be present');
			assert.equal(typeof ackEnv.payload.snapshot.seq, 'number', 'snapshot should have seq');
			assert.ok(Array.isArray(ackEnv.payload.snapshot.runs), 'snapshot should have runs array');
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test(
	'gateway.session.subscribe with wantSnapshot=false returns no snapshot',
	{ timeout: 10_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `nosnapshot-${randomUUID().slice(0, 6)}`;
		const client = createClient(gatewayId);

		try {
			await client.connect();
			await once(client, 'cp.hello');

			const ackP = once(client, 'cp.session.subscribe.ack');
			client.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: false,
			});

			const [ackEnv] = await ackP;
			assert.equal(ackEnv.payload.projectId, projectId);
			assert.equal(
				ackEnv.payload.snapshot,
				undefined,
				'snapshot should not be present when wantSnapshot=false',
			);
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test('attach mode subscribe returns runId in ack', { timeout: 10_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `attach-${randomUUID().slice(0, 6)}`;
	const client = createClient(gatewayId);
	const targetRunId = randomUUID();

	try {
		await client.connect();
		await once(client, 'cp.hello');

		const ackP = once(client, 'cp.session.subscribe.ack');
		client.send('gateway.session.subscribe', {
			projectId,
			mode: 'attach',
			runId: targetRunId,
			streamId: 'main',
			wantSnapshot: true,
		});

		const [ackEnv] = await ackP;
		assert.equal(ackEnv.payload.projectId, projectId);
		assert.equal(ackEnv.payload.mode, 'attach');
		assert.equal(ackEnv.payload.runId, targetRunId);
		assert.equal(ackEnv.payload.streamId, 'main');
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('snapshot contains run summaries when runs exist', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;
	const subscriberGatewayId = `subscriber-${randomUUID().slice(0, 6)}`;

	const producer = createClient(producerGatewayId);

	try {
		await producer.connect();
		await once(producer, 'cp.hello');

		// Producer sends input to create a run
		// First collect events to confirm the run is created
		const events = [];
		producer.on('cp.session.event', (env) => events.push(env));

		// Subscribe producer first to get events
		const producerAckP = once(producer, 'cp.session.subscribe.ack');
		producer.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await producerAckP;

		// Send input via session.input
		producer.send('gateway.session.input', {
			projectId,
			content: 'test prompt for runs',
		});

		// Wait for some events to arrive (run_queued at minimum)
		await delay(1000);
		assert.ok(events.length > 0, 'Should receive at least one event');

		// Now a new subscriber connects and should get the run in snapshot
		const subscriber = createClient(subscriberGatewayId);

		try {
			await subscriber.connect();
			await once(subscriber, 'cp.hello');

			const ackP = once(subscriber, 'cp.session.subscribe.ack');
			subscriber.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});

			const [ackEnv] = await ackP;
			assert.ok(ackEnv.payload.snapshot, 'Ack should include snapshot');
			assert.ok(Array.isArray(ackEnv.payload.snapshot.runs), 'Snapshot should have runs array');
			assert.ok(ackEnv.payload.snapshot.runs.length > 0, 'Snapshot should have at least one run');

			const run = ackEnv.payload.snapshot.runs[0];
			assert.ok(run.runId, 'Run should have runId');
			assert.ok(run.status, 'Run should have status');
		} finally {
			subscriber.close();
		}
	} finally {
		producer.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('default streamId is main when not specified', { timeout: 10_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `default-stream-${randomUUID().slice(0, 6)}`;
	const client = createClient(gatewayId);

	try {
		await client.connect();
		await once(client, 'cp.hello');

		const ackP = once(client, 'cp.session.subscribe.ack');
		client.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			// No streamId specified
			wantSnapshot: true,
		});

		const [ackEnv] = await ackP;
		assert.equal(ackEnv.payload.streamId, 'main', 'Default streamId should be main');
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test(
	'multiple subscriptions to same project updates subscription',
	{ timeout: 10_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `multi-sub-${randomUUID().slice(0, 6)}`;
		const client = createClient(gatewayId);

		try {
			await client.connect();
			await once(client, 'cp.hello');

			// First subscribe in watch mode
			const ack1P = once(client, 'cp.session.subscribe.ack');
			client.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});
			const [ack1] = await ack1P;
			assert.equal(ack1.payload.mode, 'watch');

			// Second subscribe with attach mode to same project/stream
			const targetRunId = randomUUID();
			const ack2P = once(client, 'cp.session.subscribe.ack');
			client.send('gateway.session.subscribe', {
				projectId,
				mode: 'attach',
				runId: targetRunId,
				streamId: 'main',
				wantSnapshot: true,
			});
			const [ack2] = await ack2P;
			assert.equal(ack2.payload.mode, 'attach');
			assert.equal(ack2.payload.runId, targetRunId);
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);
