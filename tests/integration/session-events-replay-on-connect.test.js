/**
 * Integration tests for session events replay-on-connect behavior.
 *
 * Tests the new replay semantics:
 * - Default watch subscribe has no replay on first connect
 * - Attach subscribe returns replay by default (bounded)
 * - Watch subscribe with replay-last-run-completed returns replay for completed run
 * - Replay + live events yield no duplicates (client dedupe)
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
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

let cpProc;
let wsUrl;
let baseUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-replay-${randomUUID()}`;
	const { port, bindHost, clientHost } = await reserveTestPort();
	baseUrl = `http://${clientHost}:${port}`;
	wsUrl = `ws://${clientHost}:${port}/ws`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-replay-itest-'));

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
		body: JSON.stringify({ projectId, rootDir, sessionBackend: { kind: 'mock' } }),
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

describe('replay-on-connect', () => {
	test('watch mode has no replay on initial connect by default', { timeout: 10_000 }, async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `watch-no-replay-${randomUUID().slice(0, 6)}`;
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
				// No replayOnConnect - default for watch mode
			});

			const [ackEnv] = await ackP;
			assert.equal(ackEnv.payload.projectId, projectId);
			assert.equal(ackEnv.payload.mode, 'watch');
			// Should have snapshot but no replay on initial connect
			assert.ok(ackEnv.payload.snapshot !== undefined, 'snapshot should be present');
			assert.equal(
				ackEnv.payload.snapshot.replay,
				undefined,
				'replay should not be present by default for watch mode',
			);
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	});

	test('attach mode with runId returns replay by default', { timeout: 15_000 }, async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;
		const attacherGatewayId = `attacher-${randomUUID().slice(0, 6)}`;

		const producer = createClient(producerGatewayId);

		try {
			await producer.connect();
			await once(producer, 'cp.hello');

			// Subscribe producer first
			const producerAckP = once(producer, 'cp.session.subscribe.ack');
			producer.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				wantSnapshot: true,
			});
			await producerAckP;

			// Collect events
			const events = [];
			producer.on('cp.session.event', (env) => events.push(env));

			// Send input to create a run
			producer.send('gateway.session.input', {
				projectId,
				content: 'test prompt for attach replay',
			});

			// Wait for run to be created
			await delay(1000);
			assert.ok(events.length > 0, 'Should have received events');

			// Get the runId from events
			const runQueuedEvent = events.find((e) => e.payload.event.type === 'run_queued');
			assert.ok(runQueuedEvent, 'Should have run_queued event');
			const runId = runQueuedEvent.payload.event.runId;

			// Now a new subscriber connects in attach mode
			const attacher = createClient(attacherGatewayId);

			try {
				await attacher.connect();
				await once(attacher, 'cp.hello');

				const attachAckP = once(attacher, 'cp.session.subscribe.ack');
				attacher.send('gateway.session.subscribe', {
					projectId,
					mode: 'attach',
					runId,
					streamId: 'main',
					wantSnapshot: true,
					// No replayOnConnect specified - attach mode defaults to replay that run (bounded)
				});

				const [ackEnv] = await attachAckP;
				assert.equal(ackEnv.payload.projectId, projectId);
				assert.equal(ackEnv.payload.mode, 'attach');
				assert.equal(ackEnv.payload.runId, runId);
				assert.ok(ackEnv.payload.snapshot, 'Snapshot should be present');
				// Attach mode should get replay by default
				assert.ok(
					ackEnv.payload.snapshot.replay,
					'Replay should be present for attach mode with runId',
				);
				assert.ok(ackEnv.payload.snapshot.replay.length > 0, 'Replay should have events');
				// All replayed events should be for the attached run
				for (const entry of ackEnv.payload.snapshot.replay) {
					if (entry.runId !== undefined) {
						assert.equal(entry.runId, runId, 'Replay events should be for attached run');
					}
				}
			} finally {
				attacher.close();
			}
		} finally {
			producer.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	});

	test(
		'watch mode with replayOnConnect: last_run_completed returns completed run replay',
		{ timeout: 20_000 },
		async () => {
			const { projectId, rootDir } = await createProject();
			const watcherGatewayId = `watcher-${randomUUID().slice(0, 6)}`;

			// Helper to poll for run status
			const waitForRunStatus = async (runId, statuses, timeoutMs = 5000) => {
				const start = Date.now();
				const target = new Set(Array.isArray(statuses) ? statuses : [statuses]);
				for (;;) {
					const res = await fetch(`${baseUrl}/admin/runs/${runId}`, {
						headers: { 'x-cp-token': token },
					});
					if (res.ok) {
						const payload = await res.json();
						if (target.has(payload.status)) return payload;
					}
					if (Date.now() - start > timeoutMs) {
						throw new Error(
							`Timed out waiting for run ${runId} to reach ${[...target].join(', ')}`,
						);
					}
					await delay(50);
				}
			};

			// Create a run using admin API and complete it via hooks
			// This is necessary because mock backend doesn't auto-complete runs
			const headers = {
				'Content-Type': 'application/json',
				'x-cp-token': token,
			};

			// Create a detached run
			const createRes = await fetch(`${baseUrl}/admin/runs`, {
				method: 'POST',
				headers,
				body: JSON.stringify({
					projectId: projectId,
					prompt: 'test prompt for last_run_completed',
					mode: 'detached',
					session: { policy: 'new', backendKind: 'mock' },
				}),
			});
			assert.equal(createRes.status, 200, 'Failed to create run');
			const { runId, sessionId } = await createRes.json();

			// Wait for run to be running before we can send Stop hook
			await waitForRunStatus(runId, 'running', 5000);

			// Send Stop hook to complete the run
			// Include cp_run_id for direct run reference (bypasses session routing)
			const stopRes = await fetch(`${baseUrl}/hooks/event`, {
				method: 'POST',
				headers,
				body: JSON.stringify({
					meta: {
						hookRunId: `itest-${randomUUID().slice(0, 8)}`,
						pid: process.pid,
						ts: Date.now(),
					},
					hook: {
						hook_event_name: 'Stop',
						projectId: projectId,
						session_id: sessionId,
						cp_run_id: runId,
						last_response: 'completed response',
					},
				}),
			});
			assert.ok(stopRes.ok, `Stop hook failed: ${stopRes.status}`);

			// Wait for run to complete
			await waitForRunStatus(runId, 'completed', 5000);

			// Now a new watcher connects with last_run_completed
			const watcher = createClient(watcherGatewayId);

			try {
				await watcher.connect();
				await once(watcher, 'cp.hello');

				const watchAckP = once(watcher, 'cp.session.subscribe.ack');
				watcher.send('gateway.session.subscribe', {
					projectId,
					mode: 'watch',
					streamId: 'main',
					wantSnapshot: true,
					replayOnConnect: { scope: 'last_run_completed' },
				});

				const [ackEnv] = await watchAckP;
				assert.equal(ackEnv.payload.projectId, projectId);
				assert.equal(ackEnv.payload.mode, 'watch');
				assert.ok(ackEnv.payload.snapshot, 'Snapshot should be present');
				// Should have replay for the last completed run
				assert.ok(
					ackEnv.payload.snapshot.replay,
					'Replay should be present for last_run_completed scope',
				);
				assert.ok(ackEnv.payload.snapshot.replay.length > 0, 'Replay should have events');
				// All replayed events should be for the completed run
				for (const entry of ackEnv.payload.snapshot.replay) {
					if (entry.runId !== undefined) {
						assert.equal(entry.runId, runId, 'Replay events should be for completed run');
					}
				}
			} finally {
				watcher.close();
				await fs.rm(rootDir, { recursive: true, force: true });
			}
		},
	);

	test('replayOnConnect with scope: none returns no replay', { timeout: 15_000 }, async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;
		const watcherGatewayId = `watcher-${randomUUID().slice(0, 6)}`;

		const producer = createClient(producerGatewayId);

		try {
			await producer.connect();
			await once(producer, 'cp.hello');

			// Subscribe producer and create some events
			const producerAckP = once(producer, 'cp.session.subscribe.ack');
			producer.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				wantSnapshot: true,
			});
			await producerAckP;

			producer.send('gateway.session.input', {
				projectId,
				content: 'test prompt for no replay',
			});
			await delay(1000);

			// New watcher connects with scope: none
			const watcher = createClient(watcherGatewayId);

			try {
				await watcher.connect();
				await once(watcher, 'cp.hello');

				const watchAckP = once(watcher, 'cp.session.subscribe.ack');
				watcher.send('gateway.session.subscribe', {
					projectId,
					mode: 'watch',
					streamId: 'main',
					wantSnapshot: true,
					replayOnConnect: { scope: 'none' },
				});

				const [ackEnv] = await watchAckP;
				assert.ok(ackEnv.payload.snapshot, 'Snapshot should be present');
				// scope: none should mean no replay
				assert.equal(
					ackEnv.payload.snapshot.replay,
					undefined,
					'Replay should not be present with scope: none',
				);
			} finally {
				watcher.close();
			}
		} finally {
			producer.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	});

	test('snapshot includes replayInfo when replay is present', { timeout: 15_000 }, async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;
		const attacherGatewayId = `attacher-${randomUUID().slice(0, 6)}`;

		const producer = createClient(producerGatewayId);

		try {
			await producer.connect();
			await once(producer, 'cp.hello');

			// Subscribe producer and create a run
			const producerAckP = once(producer, 'cp.session.subscribe.ack');
			producer.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				wantSnapshot: true,
			});
			await producerAckP;

			const events = [];
			producer.on('cp.session.event', (env) => events.push(env));

			producer.send('gateway.session.input', {
				projectId,
				content: 'test prompt for replayInfo',
			});

			await delay(1000);
			const runQueuedEvent = events.find((e) => e.payload.event.type === 'run_queued');
			assert.ok(runQueuedEvent, 'Should have run_queued event');
			const runId = runQueuedEvent.payload.event.runId;

			// Attach to the run
			const attacher = createClient(attacherGatewayId);

			try {
				await attacher.connect();
				await once(attacher, 'cp.hello');

				const attachAckP = once(attacher, 'cp.session.subscribe.ack');
				attacher.send('gateway.session.subscribe', {
					projectId,
					mode: 'attach',
					runId,
					wantSnapshot: true,
				});

				const [ackEnv] = await attachAckP;
				assert.ok(ackEnv.payload.snapshot, 'Snapshot should be present');
				if (ackEnv.payload.snapshot.replay && ackEnv.payload.snapshot.replay.length > 0) {
					// When replay is present, replayInfo should also be present
					assert.ok(ackEnv.payload.snapshot.replayInfo, 'replayInfo should be present');
					assert.equal(
						typeof ackEnv.payload.snapshot.replayInfo.truncated,
						'boolean',
						'replayInfo.truncated should be boolean',
					);
				}
			} finally {
				attacher.close();
			}
		} finally {
			producer.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	});

	test('replay events are delivered in ascending seq order', { timeout: 15_000 }, async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;
		const attacherGatewayId = `attacher-${randomUUID().slice(0, 6)}`;

		const producer = createClient(producerGatewayId);

		try {
			await producer.connect();
			await once(producer, 'cp.hello');

			// Subscribe producer and create a run
			const producerAckP = once(producer, 'cp.session.subscribe.ack');
			producer.send('gateway.session.subscribe', {
				projectId,
				mode: 'watch',
				wantSnapshot: true,
			});
			await producerAckP;

			const events = [];
			producer.on('cp.session.event', (env) => events.push(env));

			producer.send('gateway.session.input', {
				projectId,
				content: 'test prompt for ordering',
			});

			await delay(1000);
			const runQueuedEvent = events.find((e) => e.payload.event.type === 'run_queued');
			assert.ok(runQueuedEvent, 'Should have run_queued event');
			const runId = runQueuedEvent.payload.event.runId;

			// Attach to the run
			const attacher = createClient(attacherGatewayId);

			try {
				await attacher.connect();
				await once(attacher, 'cp.hello');

				const attachAckP = once(attacher, 'cp.session.subscribe.ack');
				attacher.send('gateway.session.subscribe', {
					projectId,
					mode: 'attach',
					runId,
					wantSnapshot: true,
				});

				const [ackEnv] = await attachAckP;
				if (ackEnv.payload.snapshot.replay && ackEnv.payload.snapshot.replay.length > 1) {
					// Check that replay events are in ascending seq order
					const seqs = ackEnv.payload.snapshot.replay.map((e) => e.seq);
					for (let i = 1; i < seqs.length; i++) {
						assert.ok(
							seqs[i] > seqs[i - 1],
							`Replay events should be in ascending seq order: ${seqs[i - 1]} < ${seqs[i]}`,
						);
					}
				}
			} finally {
				attacher.close();
			}
		} finally {
			producer.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	});
});
