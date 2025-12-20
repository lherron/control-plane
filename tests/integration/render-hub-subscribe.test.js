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

import { GatewayWsClient } from '@rex/gateway-core';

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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-subscribe-itest-'));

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

test(
	'gateway.subscribe returns cp.subscribe.ack',
	{ timeout: 10_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const gatewayId = `sub-test-${randomUUID().slice(0, 6)}`;
		const client = new GatewayWsClient({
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

		try {
			await client.connect();
			await once(client, 'cp.hello');

			const ackP = once(client, 'cp.subscribe.ack');
			client.send('gateway.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});

			const [ackEnv] = await ackP;
			assert.equal(ackEnv.payload.projectId, projectId);
			assert.equal(ackEnv.payload.mode, 'watch');
			assert.equal(ackEnv.payload.streamId, 'main');
		} finally {
			client.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test(
	'subscriber receives cp.render when producer sends input',
	{ timeout: 15_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-${randomUUID().slice(0, 6)}`;
		const subscriberGatewayId = `subscriber-${randomUUID().slice(0, 6)}`;

		const producer = new GatewayWsClient({
			url: wsUrl,
			hello: {
				gatewayId: producerGatewayId,
				kind: 'discord',
				capabilities: {
					supportsEdits: true,
					supportsButtons: true,
					supportsReactions: false,
					maxMessageChars: 2000,
				},
				authToken: token,
			},
		});

		const subscriber = new GatewayWsClient({
			url: wsUrl,
			hello: {
				gatewayId: subscriberGatewayId,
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

		try {
			const producerHelloP = once(producer, 'cp.hello');
			await producer.connect();
			await producerHelloP;

			const subscriberHelloP = once(subscriber, 'cp.hello');
			await subscriber.connect();
			await subscriberHelloP;

			// Subscribe to the project
			const ackP = once(subscriber, 'cp.subscribe.ack');
			subscriber.send('gateway.subscribe', {
				projectId,
				mode: 'watch',
				streamId: 'main',
				wantSnapshot: true,
			});
			const [ack] = await ackP;
			assert.equal(ack.payload.projectId, projectId);

			// Set up render collection
			const producerRenders = [];
			const subscriberRenders = [];
			producer.on('cp.render', (env) => producerRenders.push(env));
			subscriber.on('cp.render', (env) => subscriberRenders.push(env));

			// Small delay to ensure subscription is fully registered
			await delay(100);

			// Producer sends input which triggers a run
			producer.send('gateway.input', {
				input: {
					gatewayId: producerGatewayId,
					conversation: { kind: 'discord', channelId: 'ch1' },
					projectId,
					ui: { gatewayId: producerGatewayId, kind: 'message', id: 'msg1', channelId: 'ch1' },
					content: 'hello',
					receivedAt: Date.now(),
				},
			});

			// Wait for renders to arrive
			await delay(2000);

			// Producer should receive render with its own ui handle
			assert.ok(producerRenders.length > 0, `Producer should receive at least one render (got ${producerRenders.length})`);
			const producerUi = producerRenders[0].payload.ui;
			assert.equal(producerUi.gatewayId, producerGatewayId);
			assert.equal(producerUi.kind, 'message');

			// Subscriber should receive render with stream ui handle
			assert.ok(subscriberRenders.length > 0, `Subscriber should receive at least one render (got ${subscriberRenders.length})`);
			const subscriberUi = subscriberRenders[0].payload.ui;
			assert.equal(subscriberUi.gatewayId, subscriberGatewayId);
			assert.equal(subscriberUi.kind, 'stream');
			assert.equal(subscriberUi.id, 'main');
		} finally {
			producer.close();
			subscriber.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test(
	'subscriber receives snapshot when subscribing to project with cached frame',
	{ timeout: 10_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-snap-${randomUUID().slice(0, 6)}`;
		const subscriberGatewayId = `subscriber-snap-${randomUUID().slice(0, 6)}`;

		const producer = new GatewayWsClient({
			url: wsUrl,
			hello: {
				gatewayId: producerGatewayId,
				kind: 'discord',
				capabilities: {
					supportsEdits: true,
					supportsButtons: true,
					supportsReactions: false,
					maxMessageChars: 2000,
				},
				authToken: token,
			},
		});

		try {
			await producer.connect();
			await once(producer, 'cp.hello');

			// Producer sends input which triggers a run and creates a cached frame
			const renderP = Promise.race([once(producer, 'cp.render'), delay(5000).then(() => [null])]);
			producer.send('gateway.input', {
				input: {
					gatewayId: producerGatewayId,
					conversation: { kind: 'discord', channelId: 'ch2' },
					projectId,
					ui: { gatewayId: producerGatewayId, kind: 'message', id: 'msg2', channelId: 'ch2' },
					content: 'test prompt for snapshot',
					receivedAt: Date.now(),
				},
			});

			const [renderEnv] = await renderP;
			assert.ok(renderEnv, 'Producer should receive initial render');

			// Now a new subscriber connects and should get the snapshot
			const subscriber = new GatewayWsClient({
				url: wsUrl,
				hello: {
					gatewayId: subscriberGatewayId,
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

			try {
				await subscriber.connect();
				await once(subscriber, 'cp.hello');

				const ackP = once(subscriber, 'cp.subscribe.ack');
				subscriber.send('gateway.subscribe', {
					projectId,
					mode: 'watch',
					streamId: 'main',
					wantSnapshot: true,
				});

				const [ackEnv] = await ackP;
				assert.ok(ackEnv.payload.snapshot, 'Ack should include snapshot');
				assert.equal(ackEnv.payload.snapshot.projectId, projectId);
			} finally {
				subscriber.close();
			}
		} finally {
			producer.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test(
	'attach mode only receives renders for specified runId',
	{ timeout: 15_000 },
	async () => {
		const { projectId, rootDir } = await createProject();
		const producerGatewayId = `producer-attach-${randomUUID().slice(0, 6)}`;
		const subscriberGatewayId = `subscriber-attach-${randomUUID().slice(0, 6)}`;

		const producer = new GatewayWsClient({
			url: wsUrl,
			hello: {
				gatewayId: producerGatewayId,
				kind: 'discord',
				capabilities: {
					supportsEdits: true,
					supportsButtons: true,
					supportsReactions: false,
					maxMessageChars: 2000,
				},
				authToken: token,
			},
		});

		const subscriber = new GatewayWsClient({
			url: wsUrl,
			hello: {
				gatewayId: subscriberGatewayId,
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

		try {
			const producerHelloP = once(producer, 'cp.hello');
			await producer.connect();
			await producerHelloP;

			const subscriberHelloP = once(subscriber, 'cp.hello');
			await subscriber.connect();
			await subscriberHelloP;

			// Subscribe in attach mode to a non-existent runId
			const fakeRunId = randomUUID();
			const ackP = once(subscriber, 'cp.subscribe.ack');
			subscriber.send('gateway.subscribe', {
				projectId,
				mode: 'attach',
				runId: fakeRunId,
				streamId: 'main',
				wantSnapshot: true,
			});

			const [ackEnv] = await ackP;
			assert.equal(ackEnv.payload.mode, 'attach');
			// No snapshot for non-existent run
			assert.equal(ackEnv.payload.snapshot, undefined);

			// Collect subscriber renders
			const subscriberRenders = [];
			subscriber.on('cp.render', (env) => subscriberRenders.push(env));

			// Small delay to ensure subscription is registered
			await delay(100);

			// Producer sends input creating a run (different from fakeRunId)
			producer.send('gateway.input', {
				input: {
					gatewayId: producerGatewayId,
					conversation: { kind: 'discord', channelId: 'ch4' },
					projectId,
					ui: { gatewayId: producerGatewayId, kind: 'message', id: 'msg4', channelId: 'ch4' },
					content: 'a run',
					receivedAt: Date.now(),
				},
			});

			// Wait for render to potentially arrive
			await delay(1000);

			// Subscriber should NOT receive renders since it's attached to a different runId
			assert.equal(
				subscriberRenders.length,
				0,
				'Subscriber in attach mode should not receive renders for different runId',
			);
		} finally {
			producer.close();
			subscriber.close();
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);
