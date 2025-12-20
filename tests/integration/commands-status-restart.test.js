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
import WebSocket from 'ws';

function makeEnvelope(type, payload, trace) {
	return {
		v: 1,
		id: randomUUID(),
		ts: Date.now(),
		type,
		trace,
		payload,
	};
}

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

function createWsQueue(ws) {
	const messages = [];
	const waiters = new Set();

	ws.on('message', (data) => {
		const env = JSON.parse(data.toString());
		messages.push(env);
		for (const waiter of waiters) {
			if (!waiter.predicate(env)) continue;
			waiters.delete(waiter);
			clearTimeout(waiter.timeout);
			waiter.resolve(env);
		}
	});

	return {
		messages,
		waitFor(predicate, timeoutMs) {
			for (const env of messages) {
				if (predicate(env)) return Promise.resolve(env);
			}

			return new Promise((resolve, reject) => {
				const timeout = setTimeout(() => {
					waiters.delete(waiter);
					reject(new Error('Timed out waiting for WS message'));
				}, timeoutMs);

				const waiter = { predicate, resolve, timeout };
				waiters.add(waiter);
			});
		},
	};
}

let cpProc;
let baseUrl;
let wsUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	wsUrl = `ws://127.0.0.1:${port}/ws`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-cmd-itest-'));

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

async function cpFetchJson(pathname, { method = 'GET', body } = {}) {
	const res = await fetch(`${baseUrl}${pathname}`, {
		method,
		headers: {
			'content-type': 'application/json',
			'x-rex-token': token,
		},
		body: body ? JSON.stringify(body) : undefined,
	});
	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`${method} ${pathname} failed (${res.status}): ${text}`);
	}
	if (res.status === 204) return undefined;
	return await res.json();
}

async function connectGateway(gatewayId) {
	const ws = new WebSocket(wsUrl);
	await once(ws, 'open');
	const q = createWsQueue(ws);

	ws.send(
		JSON.stringify(
			makeEnvelope('gateway.hello', {
				gatewayId,
				kind: 'discord',
				capabilities: {
					supportsEdits: true,
					supportsButtons: true,
					supportsReactions: false,
					maxMessageChars: 2000,
				},
				authToken: token,
			}),
		),
	);

	await q.waitFor((m) => m.type === 'cp.hello', 5_000);
	await q.waitFor((m) => m.type === 'cp.bindings.snapshot', 5_000);
	return { ws, q };
}

function kv(frame, key) {
	const kvBlock = frame.blocks?.find((b) => b.t === 'kv');
	const item = kvBlock?.items?.find((i) => i.k === key);
	return item?.v;
}

test(
	'gateway command status/restart integrates with sidecar + session backend',
	{ timeout: 25_000 },
	async () => {
		const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-cmd-proj-'));
		const projectId = `cmd-${randomUUID().slice(0, 8)}`;
		try {
			await cpFetchJson('/admin/projects', {
				method: 'POST',
				// Use sessionBackend.kind = 'mock' to ensure mock backend is used for testing
				body: { projectId, rootDir, sessionBackend: { kind: 'mock' } },
			});

			const gatewayId = `gw-${randomUUID().slice(0, 6)}`;
			const { ws, q } = await connectGateway(gatewayId);
			try {
				const uiStatus1 = { gatewayId, kind: 'message', id: `s1-${randomUUID()}`, channelId: 'c1' };
				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui: uiStatus1,
								content: '/rex status',
								inputKind: 'command',
								command: { name: 'status' },
								receivedAt: Date.now(),
							},
						}),
					),
				);

				const status1 = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.ui?.id === uiStatus1.id &&
						m.payload?.frame?.phase === 'final',
					5_000,
				);
				assert.equal(status1.payload.frame.runId, 'oob');
				assert.equal(kv(status1.payload.frame, 'healthy'), 'false');

				const uiRun = { gatewayId, kind: 'message', id: `r-${randomUUID()}`, channelId: 'c1' };
				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui: uiRun,
								content: 'hello',
								receivedAt: Date.now(),
							},
						}),
					),
				);

				await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.ui?.id === uiRun.id &&
						m.payload?.frame?.phase === 'progress',
					5_000,
				);

				const uiStatus2 = { gatewayId, kind: 'message', id: `s2-${randomUUID()}`, channelId: 'c1' };
				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui: uiStatus2,
								content: '/rex status',
								inputKind: 'command',
								command: { name: 'status' },
								receivedAt: Date.now(),
							},
						}),
					),
				);

				const status2 = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.ui?.id === uiStatus2.id &&
						m.payload?.frame?.phase === 'final',
					5_000,
				);
				assert.equal(kv(status2.payload.frame, 'healthy'), 'true');
				// Mock backend doesn't have a tmuxSession, but tmuxSession field should still exist for the mock

				const uiRestart = { gatewayId, kind: 'message', id: `x-${randomUUID()}`, channelId: 'c1' };
				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui: uiRestart,
								content: '/rex restart',
								inputKind: 'command',
								command: { name: 'restart' },
								receivedAt: Date.now(),
							},
						}),
					),
				);

				const restart = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.ui?.id === uiRestart.id &&
						m.payload?.frame?.phase === 'final',
					5_000,
				);
				assert.equal(restart.payload.frame.runId, 'oob');
				assert.equal(restart.payload.frame.blocks[0].md, 'Restart requested');

				const uiStatus3 = { gatewayId, kind: 'message', id: `s3-${randomUUID()}`, channelId: 'c1' };
				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui: uiStatus3,
								content: '/rex status',
								inputKind: 'command',
								command: { name: 'status' },
								receivedAt: Date.now(),
							},
						}),
					),
				);

				const status3 = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.ui?.id === uiStatus3.id &&
						m.payload?.frame?.phase === 'final',
					5_000,
				);
				assert.equal(kv(status3.payload.frame, 'healthy'), 'false');
			} finally {
				ws.close();
			}
		} finally {
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);
