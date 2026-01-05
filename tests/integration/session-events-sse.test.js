/**
 * Integration tests for SSE session event streaming.
 *
 * Validates:
 * - SSE stream sends an initial ack event with snapshot
 * - Subsequent data events are raw ControlPlaneSessionEvent payloads
 * - Attach mode is accepted and reflected in ack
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

function parseSseMessage(raw) {
	const lines = raw.split('\n');
	let event;
	const dataLines = [];
	for (const line of lines) {
		if (!line) continue;
		if (line.startsWith(':')) continue;
		if (line.startsWith('event:')) {
			event = line.slice('event:'.length).trim();
			continue;
		}
		if (line.startsWith('data:')) {
			dataLines.push(line.slice('data:'.length).trimStart());
		}
	}
	if (!event && dataLines.length === 0) return null;
	return { event, data: dataLines.join('\n') };
}

function createSseReader(res) {
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';

	async function next(timeoutMs = 5000) {
		const start = Date.now();
		for (;;) {
			const idx = buffer.indexOf('\n\n');
			if (idx !== -1) {
				const raw = buffer.slice(0, idx);
				buffer = buffer.slice(idx + 2);
				const msg = parseSseMessage(raw);
				if (msg) return msg;
				continue;
			}

			const readResult = await Promise.race([
				reader.read(),
				delay(50).then(() => ({ timeout: true })),
			]);
			if (readResult?.timeout) {
				if (Date.now() - start > timeoutMs) {
					throw new Error('Timed out waiting for SSE message');
				}
				continue;
			}

			const { value, done } = readResult;
			if (done) throw new Error('SSE stream closed');
			buffer += decoder.decode(value, { stream: true });
		}
	}

	async function close() {
		await reader.cancel();
	}

	return { next, close };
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-session-events-sse-itest-'));

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			CP_TOKEN: token,
			CP_PORT: String(port),
			CP_HOST: '127.0.0.1',
			CP_STATE_DIR: stateDir,
			CP_SESSION_BACKEND: 'mock',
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

async function createSpace() {
	const projectId = `space-${randomUUID().slice(0, 8)}`;
	const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-space-'));

	const res = await fetch(`${baseUrl}/admin/spaces`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({ projectId, rootDir }),
	});
	if (!res.ok) throw new Error(`Failed to create space: ${res.status}`);

	return { projectId, rootDir };
}

async function createSession(projectId) {
	const res = await fetch(`${baseUrl}/admin/runs`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			projectId,
			prompt: 'Create session for SSE',
			mode: 'detached',
			session: { policy: 'new', backendKind: 'mock' },
			metadata: { origin: 'itest' },
		}),
	});
	if (!res.ok) throw new Error(`Failed to create run: ${res.status}`);
	return await res.json();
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

test('SSE stream sends ack and raw session event payloads', { timeout: 20_000 }, async () => {
	const { projectId, rootDir } = await createSpace();
	const runPayload = await createSession(projectId);
	const sessionId = runPayload.sessionId;

	const res = await fetch(
		`${baseUrl}/admin/sessions/${sessionId}/events/stream?token=${token}`,
	);
	assert.equal(res.status, 200);

	const sse = createSseReader(res);
	const ackMsg = await sse.next();
	assert.equal(ackMsg.event, 'ack');

	const ack = JSON.parse(ackMsg.data);
	assert.equal(ack.projectId, projectId);
	assert.equal(ack.mode, 'watch');
	assert.equal(ack.streamId, sessionId);

	const client = createClient(`sse-producer-${randomUUID().slice(0, 6)}`);
	try {
		await client.connect();
		await once(client, 'cp.hello');

		client.send('gateway.session.input', {
			spaceId: projectId,
			sessionId,
			content: 'trigger sse event',
		});

		let eventPayload;
		for (;;) {
			const msg = await sse.next();
			if (msg.event) continue;
			eventPayload = JSON.parse(msg.data);
			break;
		}

		assert.equal(eventPayload.projectId, projectId);
		assert.equal(eventPayload.streamId, sessionId);
		assert.equal(typeof eventPayload.seq, 'number');
		assert.equal(typeof eventPayload.event?.type, 'string');
	} finally {
		await sse.close();
		client.close();
		await fs.rm(rootDir, { recursive: true, force: true });
	}
});

test('Public SSE stream sends ack', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createSpace();
	const runPayload = await createSession(projectId);
	const sessionId = runPayload.sessionId;

	const res = await fetch(`${baseUrl}/sessions/${sessionId}/events/stream?token=${token}`);
	assert.equal(res.status, 200);

	const sse = createSseReader(res);
	const ackMsg = await sse.next();
	assert.equal(ackMsg.event, 'ack');

	const ack = JSON.parse(ackMsg.data);
	assert.equal(ack.projectId, projectId);
	assert.equal(ack.mode, 'watch');
	assert.equal(ack.streamId, sessionId);

	await sse.close();
	await fs.rm(rootDir, { recursive: true, force: true });
});

test('SSE attach mode returns ack with runId', { timeout: 15_000 }, async () => {
	const { projectId, rootDir } = await createSpace();
	const runPayload = await createSession(projectId);
	const sessionId = runPayload.sessionId;
	const runId = runPayload.runId;

	const res = await fetch(
		`${baseUrl}/admin/sessions/${sessionId}/events/stream?token=${token}&mode=attach&runId=${runId}`,
	);
	assert.equal(res.status, 200);

	const sse = createSseReader(res);
	const ackMsg = await sse.next();
	assert.equal(ackMsg.event, 'ack');

	const ack = JSON.parse(ackMsg.data);
	assert.equal(ack.projectId, projectId);
	assert.equal(ack.mode, 'attach');
	assert.equal(ack.runId, runId);
	assert.equal(ack.streamId, sessionId);

	await sse.close();
	await fs.rm(rootDir, { recursive: true, force: true });
});
