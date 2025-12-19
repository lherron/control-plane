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

async function cpFetchJson(baseUrl, token, pathname, { method = 'GET', body } = {}) {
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

async function connectGateway(wsUrl, token, gatewayId) {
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-record-itest-'));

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

test('recording captures full hook payloads to JSONL', async () => {
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-record-proj-'));
	const projectId = `rec-${randomUUID().slice(0, 8)}`;
	try {
		await cpFetchJson(baseUrl, token, '/admin/projects', {
			method: 'POST',
			body: { projectId, rootDir, tmuxSession: `rex-${projectId}` },
		});

		const started = await cpFetchJson(baseUrl, token, '/debug/recordings/start', {
			method: 'POST',
			body: { projectId, name: 'itest-recording' },
		});
		assert.equal(started.projectId, projectId);
		assert.equal(started.status, 'recording');

		const big = 'x'.repeat(2048);
		const hook = {
			hook_event_name: 'PostToolUse',
			cwd: rootDir,
			tool_name: 'Task',
			tool_input: { description: 'subagent work' },
			tool_response: { stdout: big, nested: { ok: true } },
		};

		const meta = { hookRunId: randomUUID(), pid: 1, ts: Date.now(), host: 'itest' };
		const res = await fetch(`${baseUrl}/hooks/event`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-rex-token': token },
			body: JSON.stringify({ hook, meta }),
		});
		assert.equal(res.status, 204);

		const stopped = await cpFetchJson(baseUrl, token, '/debug/recordings/stop', {
			method: 'POST',
			body: { projectId },
		});
		assert.equal(stopped.status, 'stopped');
		assert.equal(typeof stopped.recordingId, 'string');

		const eventsPath = path.join(stateDir, 'recordings', stopped.recordingId, 'events.jsonl');
		const eventsRaw = await fs.readFile(eventsPath, 'utf-8');
		const lines = eventsRaw.trim().split('\n');
		assert.equal(lines.length, 1);
		const ev = JSON.parse(lines[0]);
		assert.equal(ev.source, '/hooks/event');
		assert.equal(ev.meta.hookRunId, meta.hookRunId);
		assert.equal(ev.hook.tool_response.stdout.length, big.length);
		assert.equal(ev.hook.tool_response.nested.ok, true);

		const metaPath = path.join(stateDir, 'recordings', stopped.recordingId, 'meta.json');
		const metaRaw = JSON.parse(await fs.readFile(metaPath, 'utf-8'));
		assert.equal(metaRaw.v, 1);
		assert.equal(metaRaw.hookCounts.PostToolUse, 1);
	} finally {
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('playback backend replays a recorded segment and completes a run', async () => {
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-playback-proj-'));
	const projectId = `pb-${randomUUID().slice(0, 8)}`;
	try {
		await cpFetchJson(baseUrl, token, '/admin/projects', {
			method: 'POST',
			body: { projectId, rootDir, tmuxSession: `rex-${projectId}` },
		});

		// Create a transcript for Stop-derived output capture.
		const assistantText = `playback-final-${randomUUID().slice(0, 8)}`;
		const transcriptPath = path.join(rootDir, `transcript-${randomUUID()}.jsonl`);
		await fs.writeFile(
			transcriptPath,
			`${JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } })}\n` +
				`${JSON.stringify({
					type: 'assistant',
					message: { content: [{ type: 'text', text: assistantText }] },
				})}\n`,
			'utf-8',
		);

		const started = await cpFetchJson(baseUrl, token, '/debug/recordings/start', {
			method: 'POST',
			body: { projectId, name: 'itest-playback' },
		});

		const now = Date.now();
		const mkIngress = (hook, tsOffset) => ({
			hook,
			meta: { hookRunId: randomUUID(), pid: 1, ts: now + tsOffset, host: 'itest' },
		});

		// Record a simple run: PreToolUse -> Stop
		await fetch(`${baseUrl}/hooks/event`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-rex-token': token },
			body: JSON.stringify(
				mkIngress(
					{
						hook_event_name: 'PreToolUse',
						cwd: rootDir,
						tool_name: 'Task',
						tool_input: { description: 'do thing' },
						tool_use_id: 'toolu-itest',
					},
					0,
				),
			),
		});

		await fetch(`${baseUrl}/hooks/event`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-rex-token': token },
			body: JSON.stringify(
				mkIngress(
					{
						hook_event_name: 'Stop',
						cwd: rootDir,
						transcript_path: transcriptPath,
					},
					25,
				),
			),
		});

		const stopped = await cpFetchJson(baseUrl, token, '/debug/recordings/stop', {
			method: 'POST',
			body: { projectId },
		});

		// Switch this project to playback mode.
		await cpFetchJson(baseUrl, token, '/admin/projects', {
			method: 'POST',
			body: {
				projectId,
				rootDir,
				sessionBackend: {
					kind: 'playback',
					recordingId: stopped.recordingId,
					speed: 1000,
					maxDelayMs: 0,
				},
			},
		});

		const gatewayId = `gw-${randomUUID().slice(0, 6)}`;
		const { ws, q } = await connectGateway(wsUrl, token, gatewayId);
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

			const final = await q.waitFor(
				(m) =>
					m.type === 'cp.render' &&
					m.payload?.frame?.phase === 'final' &&
					m.payload?.frame?.projectId === projectId,
				5_000,
			);

			assert.equal(final.payload.mustAck, true);
			assert.equal(final.payload.frame.blocks.at(-1).md, assistantText);

			ws.send(JSON.stringify(makeEnvelope('cp.ack', { ackOf: final.id })));
		} finally {
			ws.close();
		}
	} finally {
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

