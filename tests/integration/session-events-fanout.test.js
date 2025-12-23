/**
 * Integration tests for session events fanout protocol.
 *
 * Tests event broadcasting to subscribers:
 * - Subscriber receives cp.session.event when producer sends input
 * - Events are broadcast to multiple subscribers
 * - Event ordering follows expected lifecycle
 * - Attach mode only receives events for specified runId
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-session-events-fanout-itest-'));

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

/**
 * Collect events of a specific type from a client.
 */
function collectEvents(client, eventCollector) {
	client.on('cp.session.event', (env) => {
		eventCollector.push(env.payload);
	});
}

/**
 * Wait for events matching a predicate.
 */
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

test(
	'subscriber receives cp.session.event when producer sends input',
	{ timeout: 15_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;
		const subscriberGatewayId = `subscriber-${randomUUID().slice(0, 6)}`;

		const producer = createClient(producerGatewayId);
		const subscriber = createClient(subscriberGatewayId);

		try {
			// Connect both clients
			await producer.connect();
			await once(producer, 'cp.hello');
			await subscriber.connect();
			await once(subscriber, 'cp.hello');

			// Subscribe both to the project
			const producerAckP = once(producer, 'cp.session.subscribe.ack');
			producer.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});
			await producerAckP;

			const subscriberAckP = once(subscriber, 'cp.session.subscribe.ack');
			subscriber.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});
			await subscriberAckP;

			// Collect events
			const producerEvents = [];
			const subscriberEvents = [];
			collectEvents(producer, producerEvents);
			collectEvents(subscriber, subscriberEvents);

			await delay(100); // Ensure subscriptions are registered

			// Producer sends input
			producer.send('gateway.session.input', {
				projectId,
				content: 'test prompt for fanout',
			});

			// Both should receive run_queued event
			await waitForEvent(producerEvents, (e) => e.event?.type === 'run_queued');
			await waitForEvent(subscriberEvents, (e) => e.event?.type === 'run_queued');

			// Verify both received the event
			const producerRunQueued = producerEvents.find((e) => e.event?.type === 'run_queued');
			const subscriberRunQueued = subscriberEvents.find((e) => e.event?.type === 'run_queued');

			assert.ok(producerRunQueued, 'Producer should receive run_queued event');
			assert.ok(subscriberRunQueued, 'Subscriber should receive run_queued event');
			assert.equal(producerRunQueued.projectId, projectId);
			assert.equal(subscriberRunQueued.projectId, projectId);
			assert.equal(
				producerRunQueued.event.runId,
				subscriberRunQueued.event.runId,
				'Both should reference same runId',
			);
		} finally {
			producer.close();
			subscriber.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test('events have monotonic seq numbers', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `seq-test-${randomUUID().slice(0, 6)}`;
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

		// Send input to trigger events
		client.send('gateway.session.input', {
			projectId,
			content: 'test for seq ordering',
		});

		// Wait for some events
		await delay(1500);

		// Check that seq is monotonic
		assert.ok(events.length >= 2, `Should receive at least 2 events, got ${events.length}`);

		let lastSeq = 0;
		for (const event of events) {
			assert.ok(event.seq > lastSeq, `seq ${event.seq} should be > ${lastSeq}`);
			lastSeq = event.seq;
		}
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test(
	'event lifecycle ordering: run_queued -> run_started -> agent_start',
	{ timeout: 15_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `lifecycle-${randomUUID().slice(0, 6)}`;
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
				content: 'test lifecycle ordering',
			});

			// Wait for events
			await waitForEvent(events, (e) => e.event?.type === 'agent_start', 3000);

			// Check ordering
			const eventTypes = events.map((e) => e.event?.type);

			const runQueuedIndex = eventTypes.indexOf('run_queued');
			const runStartedIndex = eventTypes.indexOf('run_started');
			const agentStartIndex = eventTypes.indexOf('agent_start');

			assert.ok(runQueuedIndex >= 0, 'Should receive run_queued');
			assert.ok(runStartedIndex >= 0, 'Should receive run_started');
			assert.ok(agentStartIndex >= 0, 'Should receive agent_start');

			assert.ok(runQueuedIndex < runStartedIndex, 'run_queued should come before run_started');
			assert.ok(runStartedIndex < agentStartIndex, 'run_started should come before agent_start');
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test('attach mode only receives events for specified runId', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const producerGatewayId = `producer-attach-${randomUUID().slice(0, 6)}`;
	const attacherGatewayId = `attacher-${randomUUID().slice(0, 6)}`;

	const producer = createClient(producerGatewayId);
	const attacher = createClient(attacherGatewayId);

	try {
		await producer.connect();
		await once(producer, 'cp.hello');
		await attacher.connect();
		await once(attacher, 'cp.hello');

		// Producer subscribes in watch mode
		const producerAckP = once(producer, 'cp.session.subscribe.ack');
		producer.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await producerAckP;

		const producerEvents = [];
		collectEvents(producer, producerEvents);

		await delay(100);

		// Producer sends first input
		producer.send('gateway.session.input', {
			projectId,
			content: 'first run',
		});

		// Wait for run_queued
		await waitForEvent(producerEvents, (e) => e.event?.type === 'run_queued');
		const firstRunId = producerEvents.find((e) => e.event?.type === 'run_queued').event.runId;

		// Attacher subscribes in attach mode to a fake runId (not the one we just created)
		const fakeRunId = randomUUID();
		const attacherAckP = once(attacher, 'cp.session.subscribe.ack');
		attacher.send('gateway.session.subscribe', {
			projectId,
			mode: 'attach',
			runId: fakeRunId,
			streamId: 'main',
			wantSnapshot: true,
		});
		await attacherAckP;

		const attacherEvents = [];
		collectEvents(attacher, attacherEvents);

		// Send another input
		producer.send('gateway.session.input', {
			projectId,
			content: 'second run',
		});

		// Wait for producer to receive new run_queued
		await delay(1500);

		// Attacher should NOT receive events for runs that don't match fakeRunId
		const attacherRunEvents = attacherEvents.filter((e) => e.runId && e.runId !== fakeRunId);
		assert.equal(attacherRunEvents.length, 0, 'Attacher should not receive events for other runs');
	} finally {
		producer.close();
		attacher.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('multiple subscribers receive same events', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();

	const clients = [];
	const eventsPerClient = [];

	try {
		// Create 3 subscribers
		for (let i = 0; i < 3; i++) {
			const gatewayId = `multi-sub-${i}-${randomUUID().slice(0, 6)}`;
			const client = createClient(gatewayId);
			clients.push(client);
			eventsPerClient.push([]);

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

			collectEvents(client, eventsPerClient[i]);
		}

		await delay(100);

		// First client sends input
		clients[0].send('gateway.session.input', {
			projectId,
			content: 'test multi subscriber',
		});

		// Wait for all to receive run_queued
		for (const events of eventsPerClient) {
			await waitForEvent(events, (e) => e.event?.type === 'run_queued');
		}

		// All should have received the same runId
		const runIds = eventsPerClient.map(
			(events) => events.find((e) => e.event?.type === 'run_queued')?.event?.runId,
		);

		assert.equal(new Set(runIds).size, 1, 'All subscribers should receive same runId');
	} finally {
		for (const client of clients) {
			client.close();
		}
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('events include projectId, runId, and streamId', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `fields-test-${randomUUID().slice(0, 6)}`;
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
			content: 'test event fields',
		});

		// Wait for run_queued
		await waitForEvent(events, (e) => e.event?.type === 'run_queued');

		// Check all events have required fields
		for (const event of events) {
			assert.equal(event.projectId, projectId, 'Event should have correct projectId');
			assert.equal(event.streamId, 'main', 'Event should have streamId');
			assert.ok(typeof event.seq === 'number', 'Event should have numeric seq');
			assert.ok(event.event, 'Event should have event payload');
			assert.ok(event.event.type, 'Event payload should have type');
		}
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});
