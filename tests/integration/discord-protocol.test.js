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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-itest-'));

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'pipe', 'pipe'],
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

test('ws handshake returns cp.hello + bindings snapshot', async () => {
	const gatewayId = `discord-it-${randomUUID().slice(0, 6)}`;
	const { ws, q } = await connectGateway(gatewayId);
	try {
		const snap = await q.waitFor((m) => m.type === 'cp.bindings.snapshot', 5_000);
		assert.equal(Array.isArray(snap.payload.bindings), true);
	} finally {
		ws.close();
	}
});

test('bindings list returns admin-created binding for gateway', async () => {
	const gatewayId = `discord-it-${randomUUID().slice(0, 6)}`;
	const { ws, q } = await connectGateway(gatewayId);
	try {
		await cpFetchJson('/admin/projects', {
			method: 'POST',
			body: { projectId: 'testproj', rootDir: '/tmp/rexproj', tmuxSession: 'rex-testproj' },
		});
		await cpFetchJson('/admin/bindings', {
			method: 'POST',
			body: {
				binding: {
					bindingId: randomUUID(),
					gatewayId,
					conversation: { kind: 'discord', workspaceId: 'guild1', channelId: 'chan1' },
					projectId: 'testproj',
					createdAt: Date.now(),
				},
			},
		});

		ws.send(JSON.stringify(makeEnvelope('gateway.bindings.list', {})));
		const snap = await q.waitFor(
			(m) =>
				m.type === 'cp.bindings.snapshot' &&
				Array.isArray(m.payload?.bindings) &&
				m.payload.bindings.some((b) => b.projectId === 'testproj'),
			5_000,
		);
		assert.equal(snap.payload.bindings.length, 1);
		assert.equal(snap.payload.bindings[0].projectId, 'testproj');
	} finally {
		ws.close();
	}
});

test('gateway.bindings.upsert stores binding and triggers updated snapshot', async () => {
	const gatewayId = `discord-it-${randomUUID().slice(0, 6)}`;
	const { ws, q } = await connectGateway(gatewayId);
	try {
		await cpFetchJson('/admin/projects', {
			method: 'POST',
			body: { projectId: 'testproj3', rootDir: '/tmp/rexproj3', tmuxSession: 'rex-testproj3' },
		});

		const bindingId = randomUUID();
		ws.send(
			JSON.stringify(
				makeEnvelope('gateway.bindings.upsert', {
					binding: {
						bindingId,
						gatewayId,
						conversation: { kind: 'discord', workspaceId: 'guild1', channelId: 'chan2' },
						projectId: 'testproj3',
						createdAt: Date.now(),
					},
				}),
			),
		);

		const snap = await q.waitFor(
			(m) =>
				m.type === 'cp.bindings.snapshot' &&
				Array.isArray(m.payload?.bindings) &&
				m.payload.bindings.some((b) => b.bindingId === bindingId),
			5_000,
		);
		assert.equal(snap.payload.bindings.length, 1);

		const bindingId2 = randomUUID();
		ws.send(
			JSON.stringify(
				makeEnvelope('gateway.bindings.upsert', {
					binding: {
						bindingId: bindingId2,
						gatewayId,
						conversation: { kind: 'discord', workspaceId: 'guild1', channelId: 'chan2' },
						projectId: 'testproj3',
						createdAt: Date.now(),
					},
				}),
			),
		);

		const snap2 = await q.waitFor(
			(m) =>
				m.type === 'cp.bindings.snapshot' &&
				Array.isArray(m.payload?.bindings) &&
				m.payload.bindings.some((b) => b.bindingId === bindingId2),
			5_000,
		);
		assert.equal(snap2.payload.bindings.length, 1);
		assert.equal(snap2.payload.bindings[0].bindingId, bindingId2);

		const bindings = await cpFetchJson('/admin/bindings');
		assert.equal(
			bindings.some((b) => b.bindingId === bindingId),
			false,
		);
		assert.equal(
			bindings.some((b) => b.bindingId === bindingId2),
			true,
		);
	} finally {
		ws.close();
	}
});

test('permission request blocks until gateway decision', { timeout: 15_000 }, async () => {
	const gatewayId = `discord-it-${randomUUID().slice(0, 6)}`;
	const { ws, q } = await connectGateway(gatewayId);
	try {
		await cpFetchJson('/admin/projects', {
			method: 'POST',
			body: { projectId: 'testproj2', rootDir: '/tmp/rexproj2', tmuxSession: 'rex-testproj2' },
		});

		const ui = { gatewayId, kind: 'message', id: 'msg1', channelId: 'chan1' };
		ws.send(
			JSON.stringify(
				makeEnvelope('gateway.input', {
					input: {
						gatewayId,
						conversation: { kind: 'discord', workspaceId: 'guild1', channelId: 'chan1' },
						projectId: 'testproj2',
						ui,
						content: 'hello',
						receivedAt: Date.now(),
					},
				}),
			),
		);

		await q.waitFor((m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'progress', 5_000);

		const permissionFetch = fetch(`${baseUrl}/hooks/permission`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-rex-token': token },
			body: JSON.stringify({
				hook: {
					hook_event_name: 'PermissionRequest',
					cwd: '/tmp/rexproj2',
					tool_name: 'Bash',
					tool_use_id: 'tu-perm',
				},
				meta: { hookRunId: 'hr-perm', pid: 1, ts: Date.now() },
			}),
		});

		const early = await Promise.race([
			permissionFetch.then(() => 'resolved'),
			delay(100).then(() => 'pending'),
		]);
		assert.equal(early, 'pending');

		const permRender = await q.waitFor(
			(m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'permission',
			5_000,
		);

		if (permRender.payload.mustAck) {
			ws.send(JSON.stringify(makeEnvelope('cp.ack', { ackOf: permRender.id })));
		}

		const frame = permRender.payload.frame;
		const approve = frame.actions?.find((a) => a.kind === 'approve');
		assert.ok(approve, 'expected approve action');

		ws.send(
			JSON.stringify(
				makeEnvelope('gateway.action', {
					gatewayId,
					projectId: frame.projectId,
					runId: frame.runId,
					ui,
					actionId: approve.id,
					actor: { userId: 'itest', display: 'itest' },
					at: Date.now(),
				}),
			),
		);

		const res = await permissionFetch;
		assert.equal(res.ok, true);
		const body = await res.json();
		assert.equal(body.decision, 'allow');
	} finally {
		ws.close();
	}
});
