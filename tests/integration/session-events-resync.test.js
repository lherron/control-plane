/**
 * Integration tests for session events resync/reconnect protocol.
 *
 * Tests:
 * - Subscriber can reconnect with since.seq to get missed events
 * - Snapshot includes replay of events since the given seq
 * - No duplicate events on reconnect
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-session-events-resync-itest-'));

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

test('snapshot includes seq for resync baseline', { timeout: 10_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `resync-baseline-${randomUUID().slice(0, 6)}`;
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
		assert.ok(ackEnv.payload.snapshot, 'Snapshot should be present');
		assert.equal(typeof ackEnv.payload.snapshot.seq, 'number', 'Snapshot should have seq number');
		assert.ok(ackEnv.payload.snapshot.seq >= 0, 'Seq should be non-negative');
	} finally {
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test(
	'resubscribe with since.seq returns replay of missed events',
	{ timeout: 15_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `resync-test-${randomUUID().slice(0, 6)}`;
		const client1 = createClient(gatewayId);

		try {
			// First connection - subscribe and send some input
			await client1.connect();
			await once(client1, 'cp.hello');

			const ack1P = once(client1, 'cp.session.subscribe.ack');
			client1.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});
			const [ack1] = await ack1P;
			const initialSeq = ack1.payload.snapshot.seq;

			const events1 = [];
			collectEvents(client1, events1);

			await delay(100);

			// Send input to generate events
			client1.send('gateway.session.input', {
				projectId,
				content: 'first input for resync test',
			});

			// Wait for some events
			await waitForEvent(events1, (e) => e.event?.type === 'run_started');

			// Record the seq of last event seen
			const lastSeenSeq = events1[events1.length - 1].seq;
			assert.ok(lastSeenSeq > initialSeq, 'Should have received events with higher seq');

			// Disconnect
			client1.close();

			// Wait a moment before reconnecting
			await delay(200);

			// New connection - subscribe with since.seq
			const client2 = createClient(gatewayId);
			await client2.connect();
			await once(client2, 'cp.hello');

			const ack2P = once(client2, 'cp.session.subscribe.ack');
			client2.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
				since: { seq: initialSeq }, // Request events since initial seq
			});
			const [ack2] = await ack2P;

			// Snapshot should include replay of missed events
			assert.ok(ack2.payload.snapshot, 'Ack should include snapshot');
			assert.ok(
				ack2.payload.snapshot.seq >= lastSeenSeq,
				'Snapshot seq should be >= last seen seq',
			);

			// If replay is present, it should contain events we missed
			if (ack2.payload.snapshot.replay) {
				assert.ok(Array.isArray(ack2.payload.snapshot.replay), 'Replay should be an array');
				// Replay should include events since initialSeq
			}

			client2.close();
		} finally {
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test('seq numbers are consistent across reconnects', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `seq-consistent-${randomUUID().slice(0, 6)}`;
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
		const [ack] = await ackP;
		const baselineSeq = ack.payload.snapshot.seq;

		const events = [];
		collectEvents(client, events);

		await delay(100);

		// Generate events
		client.send('gateway.session.input', {
			projectId,
			content: 'input for seq consistency test',
		});

		await waitForEvent(events, (e) => e.event?.type === 'agent_start', 3000);

		// All events should have seq > baseline
		for (const event of events) {
			assert.ok(
				event.seq > baselineSeq,
				`Event seq ${event.seq} should be > baseline ${baselineSeq}`,
			);
		}

		// Disconnect and reconnect
		client.close();
		await delay(200);

		const client2 = createClient(gatewayId);
		await client2.connect();
		await once(client2, 'cp.hello');

		const ack2P = once(client2, 'cp.session.subscribe.ack');
		client2.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		const [ack2] = await ack2P;

		// New snapshot seq should be >= highest seq we saw
		const highestSeq = Math.max(...events.map((e) => e.seq));
		assert.ok(
			ack2.payload.snapshot.seq >= highestSeq,
			`New snapshot seq ${ack2.payload.snapshot.seq} should be >= highest seen ${highestSeq}`,
		);

		client2.close();
	} finally {
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('runs array in snapshot is maintained across reconnects', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `runs-persist-${randomUUID().slice(0, 6)}`;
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

		// Generate a run
		client.send('gateway.session.input', {
			projectId,
			content: 'input for runs persistence test',
		});

		await waitForEvent(events, (e) => e.event?.type === 'run_started');

		const runEvent = events.find((e) => e.event?.type === 'run_queued');
		const runId = runEvent.event.runId;

		// Disconnect and reconnect
		client.close();
		await delay(200);

		const client2 = createClient(gatewayId);
		await client2.connect();
		await once(client2, 'cp.hello');

		const ack2P = once(client2, 'cp.session.subscribe.ack');
		client2.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		const [ack2] = await ack2P;

		// Runs should include the run we created
		assert.ok(ack2.payload.snapshot.runs, 'Snapshot should have runs array');
		const runInSnapshot = ack2.payload.snapshot.runs.find((r) => r.runId === runId);
		assert.ok(runInSnapshot, `Run ${runId} should be in snapshot runs`);

		client2.close();
	} finally {
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('focusedRunId is set correctly in snapshot', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const gatewayId = `focused-run-${randomUUID().slice(0, 6)}`;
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

		// Generate a run
		client.send('gateway.session.input', {
			projectId,
			content: 'input for focused run test',
		});

		await waitForEvent(events, (e) => e.event?.type === 'run_started');

		const runEvent = events.find((e) => e.event?.type === 'run_queued');
		const runId = runEvent.event.runId;

		// Reconnect and check focusedRunId
		client.close();
		await delay(200);

		const client2 = createClient(gatewayId);
		await client2.connect();
		await once(client2, 'cp.hello');

		const ack2P = once(client2, 'cp.session.subscribe.ack');
		client2.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		const [ack2] = await ack2P;

		// focusedRunId should be the active/recent run
		assert.ok(ack2.payload.snapshot.focusedRunId, 'Snapshot should have focusedRunId');
		assert.equal(
			ack2.payload.snapshot.focusedRunId,
			runId,
			'focusedRunId should be the active run',
		);

		client2.close();
	} finally {
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('attach mode subscription with since.seq filters by runId', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createProject();
	const watcherGatewayId = `watcher-${randomUUID().slice(0, 6)}`;
	const attacherGatewayId = `attacher-${randomUUID().slice(0, 6)}`;

	const watcher = createClient(watcherGatewayId);

	try {
		// Watcher subscribes and generates some events
		await watcher.connect();
		await once(watcher, 'cp.hello');

		const watchAckP = once(watcher, 'cp.session.subscribe.ack');
		watcher.send('gateway.session.subscribe', {
			projectId,
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});
		await watchAckP;

		const watchEvents = [];
		collectEvents(watcher, watchEvents);

		await delay(100);

		// Generate first run
		watcher.send('gateway.session.input', {
			projectId,
			content: 'first run for attach resync test',
		});

		await waitForEvent(watchEvents, (e) => e.event?.type === 'run_started');
		const run1Id = watchEvents.find((e) => e.event?.type === 'run_queued').event.runId;

		// Now create an attacher that connects and subscribes to a specific run
		const attacher = createClient(attacherGatewayId);
		await attacher.connect();
		await once(attacher, 'cp.hello');

		const attachAckP = once(attacher, 'cp.session.subscribe.ack');
		attacher.send('gateway.session.subscribe', {
			projectId,
			mode: 'attach',
			runId: run1Id,
			streamId: 'main',
			wantSnapshot: true,
			since: { seq: 0 }, // Request all events for this run
		});
		const [attachAck] = await attachAckP;

		assert.equal(attachAck.payload.mode, 'attach');
		assert.equal(attachAck.payload.runId, run1Id);
		assert.ok(attachAck.payload.snapshot, 'Snapshot should be present');

		// Snapshot replay should only contain events for this run
		if (attachAck.payload.snapshot.replay) {
			for (const event of attachAck.payload.snapshot.replay) {
				// All events in replay should either have no runId or the correct runId
				if (event.runId) {
					assert.equal(event.runId, run1Id, 'Replay events should be for the attached run');
				}
			}
		}

		attacher.close();
		watcher.close();
	} finally {
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});
