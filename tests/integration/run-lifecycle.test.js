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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-run-itest-'));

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

async function postHookEvent(hook) {
	const res = await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', 'x-rex-token': token },
		body: JSON.stringify({
			hook,
			meta: { hookRunId: randomUUID(), pid: 1, ts: Date.now() },
		}),
	});
	assert.equal(res.status, 204);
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

async function writeTranscript(rootDir, assistantText) {
	const transcriptPath = path.join(rootDir, `transcript-${randomUUID()}.jsonl`);
	const lines = [
		JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } }),
		JSON.stringify({
			type: 'assistant',
			message: { content: [{ type: 'text', text: assistantText }] },
		}),
	];
	await fs.writeFile(transcriptPath, `${lines.join('\n')}\n`, 'utf-8');
	return transcriptPath;
}

test(
	'Stop hook completes run and final render includes transcript output',
	{ timeout: 20_000 },
	async () => {
		const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-run-proj-'));
		const projectId = `run-${randomUUID().slice(0, 8)}`;
		try {
			await cpFetchJson('/admin/projects', {
				method: 'POST',
				body: { projectId, rootDir, tmuxSession: `rex-${projectId}` },
			});

			const gatewayId = `gw-${randomUUID().slice(0, 6)}`;
			const { ws, q } = await connectGateway(gatewayId);
			try {
				const ui = { gatewayId, kind: 'message', id: `m-${randomUUID()}`, channelId: 'chan' };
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

				const progress = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.frame?.phase === 'progress' &&
						m.payload?.frame?.projectId === projectId,
					5_000,
				);
				const runId = progress.payload.frame.runId;
				const assistantText = `final-${randomUUID().slice(0, 8)}`;
				const transcriptPath = await writeTranscript(rootDir, assistantText);

				await postHookEvent({
					hook_event_name: 'Stop',
					cwd: rootDir,
					transcript_path: transcriptPath,
				});

				const final = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.frame?.phase === 'final' &&
						m.payload?.frame?.projectId === projectId &&
						m.payload?.frame?.runId === runId,
					5_000,
				);
				assert.equal(final.payload.mustAck, true);
				assert.equal(final.payload.frame.blocks[0].md, assistantText);

				ws.send(JSON.stringify(makeEnvelope('cp.ack', { ackOf: final.id })));
			} finally {
				ws.close();
			}
		} finally {
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);

test(
	'per-project run queue: second run stays queued until first Stop',
	{ timeout: 25_000 },
	async () => {
		const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-queue-proj-'));
		const projectId = `queue-${randomUUID().slice(0, 8)}`;
		try {
			await cpFetchJson('/admin/projects', {
				method: 'POST',
				body: { projectId, rootDir, tmuxSession: `rex-${projectId}` },
			});

			const gatewayId = `gw-${randomUUID().slice(0, 6)}`;
			const { ws, q } = await connectGateway(gatewayId);
			try {
				const ui = { gatewayId, kind: 'message', id: `m-${randomUUID()}`, channelId: 'chan' };
				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui,
								content: 'one',
								receivedAt: Date.now(),
							},
						}),
					),
				);

				const progress1 = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.frame?.phase === 'progress' &&
						m.payload?.frame?.projectId === projectId,
					5_000,
				);
				const run1 = progress1.payload.frame.runId;

				ws.send(
					JSON.stringify(
						makeEnvelope('gateway.input', {
							input: {
								gatewayId,
								conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
								projectId,
								ui,
								content: 'two',
								receivedAt: Date.now(),
							},
						}),
					),
				);

				const queued2 = await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.frame?.phase === 'queued' &&
						m.payload?.frame?.projectId === projectId &&
						m.payload?.frame?.runId !== run1,
					5_000,
				);
				const run2 = queued2.payload.frame.runId;

				await delay(200);
				assert.equal(
					q.messages.some(
						(m) =>
							m.type === 'cp.render' &&
							m.payload?.frame?.runId === run2 &&
							m.payload?.frame?.phase === 'progress',
					),
					false,
				);

				const transcript1 = await writeTranscript(rootDir, `out-${randomUUID().slice(0, 6)}`);
				await postHookEvent({
					hook_event_name: 'Stop',
					cwd: rootDir,
					transcript_path: transcript1,
				});

				await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.frame?.phase === 'final' &&
						m.payload?.frame?.runId === run1,
					5_000,
				);

				await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.frame?.phase === 'progress' &&
						m.payload?.frame?.runId === run2,
					5_000,
				);

				const transcript2 = await writeTranscript(rootDir, `out-${randomUUID().slice(0, 6)}`);
				await postHookEvent({
					hook_event_name: 'Stop',
					cwd: rootDir,
					transcript_path: transcript2,
				});

				await q.waitFor(
					(m) =>
						m.type === 'cp.render' &&
						m.payload?.frame?.phase === 'final' &&
						m.payload?.frame?.runId === run2,
					5_000,
				);
			} finally {
				ws.close();
			}
		} finally {
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);
