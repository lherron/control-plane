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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-perm-itest-'));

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

test(
	'Always allow stores policy and auto-allows subsequent PermissionRequest',
	{ timeout: 20_000 },
	async () => {
		const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-perm-proj-'));
		const projectId = `perm-${randomUUID().slice(0, 8)}`;
		try {
			await cpFetchJson('/admin/projects', {
				method: 'POST',
				body: { projectId, rootDir, tmuxSession: `rex-${projectId}` },
			});

			const gatewayId = `gw-${randomUUID().slice(0, 6)}`;
			const { ws, q } = await connectGateway(gatewayId);
			try {
				const ui = { gatewayId, kind: 'message', id: 'm1', channelId: 'c1' };
				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui,
								content: 'hello',
								receivedAt: Date.now(),
							},
						}),
					),
				);

				await q.waitFor(
					(m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'progress',
					5_000,
				);

				const toolName = 'Bash';
				const permissionFetch1 = fetch(`${baseUrl}/hooks/permission`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-rex-token': token },
					body: JSON.stringify({
						hook: {
							hook_event_name: 'PermissionRequest',
							cwd: rootDir,
							tool_name: toolName,
							tool_use_id: `tu-${randomUUID()}`,
						},
						meta: { hookRunId: 'hr1', pid: 1, ts: Date.now() },
					}),
				});

				const permRender = await q.waitFor(
					(m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'permission',
					5_000,
				);
				if (permRender.payload.mustAck) {
					ws.send(JSON.stringify(makeEnvelope('cp.ack', { ackOf: permRender.id })));
				}

				const frame = permRender.payload.frame;
				const always = frame.actions?.find((a) => a.kind === 'always_allow');
				assert.ok(always, 'expected always_allow action');

				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.action', {
							gatewayId,
							projectId: frame.projectId,
							runId: frame.runId,
							ui,
							actionId: always.id,
							actor: { userId: 'itest', display: 'itest' },
							at: Date.now(),
						}),
					),
				);

				const res1 = await permissionFetch1;
				assert.equal(res1.ok, true);
				const body1 = await res1.json();
				assert.equal(body1.decision, 'allow');

				const projects = await cpFetchJson('/admin/projects');
				const project = projects.find((p) => p.projectId === projectId);
				assert.ok(project);
				assert.equal(project.permissionPolicy.alwaysAllowTools.includes(toolName), true);

				const permissionFramesBefore = q.messages.filter(
					(m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'permission',
				).length;

				const res2 = await fetch(`${baseUrl}/hooks/permission`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-rex-token': token },
					body: JSON.stringify({
						hook: {
							hook_event_name: 'PermissionRequest',
							cwd: rootDir,
							tool_name: toolName,
							tool_use_id: `tu-${randomUUID()}`,
						},
						meta: { hookRunId: 'hr2', pid: 1, ts: Date.now() },
					}),
				});
				assert.equal(res2.ok, true);
				const body2 = await res2.json();
				assert.equal(body2.decision, 'allow');

				await delay(200);
				const permissionFramesAfter = q.messages.filter(
					(m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'permission',
				).length;
				assert.equal(permissionFramesAfter, permissionFramesBefore);
			} finally {
				ws.close();
			}
		} finally {
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);
