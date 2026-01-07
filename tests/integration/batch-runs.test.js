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

async function waitForRunStatus(runId, statuses, timeoutMs = 5000) {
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
			throw new Error(`Timed out waiting for run ${runId} to reach ${[...target].join(', ')}`);
		}
		await delay(50);
	}
}

let cpProc;
let baseUrl;
let token;
let stateDir;
let projectRoot;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-batch-itest-'));
	projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-batch-proj-'));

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
	if (projectRoot) await fs.rm(projectRoot, { recursive: true, force: true });
});

test('POST /admin/runs creates detached session and rejects resume before completion', async () => {
	const headers = {
		'Content-Type': 'application/json',
		'x-cp-token': token,
	};

	const createSpace = await fetch(`${baseUrl}/admin/spaces`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ projectId: 'batch-proj', rootDir: projectRoot }),
	});
	assert.equal(createSpace.status, 200);

	const createRun = await fetch(`${baseUrl}/admin/runs`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			projectId: 'batch-proj',
			prompt: 'Summarize this task.',
			mode: 'detached',
			session: { policy: 'new', backendKind: 'mock' },
			metadata: { origin: 'itest' },
		}),
	});
	assert.equal(createRun.status, 200);
	const runPayload = await createRun.json();
	assert.equal(typeof runPayload.runId, 'string');
	assert.equal(typeof runPayload.sessionId, 'string');

	const sessionRes = await fetch(`${baseUrl}/admin/sessions/${runPayload.sessionId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(sessionRes.status, 200);
	const sessionJson = await sessionRes.json();
	assert.equal(sessionJson.projectId, 'batch-proj');
	assert.equal(sessionJson.backendKind, 'mock');

	const runDetailRes = await fetch(`${baseUrl}/admin/runs/${runPayload.runId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(runDetailRes.status, 200);
	const runDetail = await runDetailRes.json();
	assert.equal(runDetail.projectId, 'batch-proj');
	assert.notEqual(runDetail.status, 'failed');

	const resumeRun = await fetch(`${baseUrl}/admin/runs`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			projectId: 'batch-proj',
			prompt: 'Resume.',
			mode: 'detached',
			session: { policy: 'resume', sessionId: runPayload.sessionId },
		}),
	});
	assert.equal(resumeRun.status, 409);
});

test('POST /admin/runs with session.name sets session name', async () => {
	const headers = {
		'Content-Type': 'application/json',
		'x-cp-token': token,
	};

	const projectId = `batch-name-${randomUUID().slice(0, 6)}`;
	const createSpace = await fetch(`${baseUrl}/admin/spaces`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ projectId, rootDir: projectRoot }),
	});
	assert.equal(createSpace.status, 200);

	// Test 1: With custom name
	const customName = 'My Custom Session';
	const createRun = await fetch(`${baseUrl}/admin/runs`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			projectId,
			prompt: 'Test prompt.',
			mode: 'detached',
			session: { policy: 'new', backendKind: 'mock', name: customName },
		}),
	});
	assert.equal(createRun.status, 200);
	const runPayload = await createRun.json();

	const sessionRes = await fetch(`${baseUrl}/admin/sessions/${runPayload.sessionId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(sessionRes.status, 200);
	const sessionJson = await sessionRes.json();
	assert.equal(sessionJson.name, customName, 'session name should match provided name');

	// Test 2: Without name should fall back to "Batch <timestamp>"
	const createRun2 = await fetch(`${baseUrl}/admin/runs`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			projectId,
			prompt: 'Another test prompt.',
			mode: 'detached',
			session: { policy: 'new', backendKind: 'mock' },
		}),
	});
	assert.equal(createRun2.status, 200);
	const runPayload2 = await createRun2.json();

	const sessionRes2 = await fetch(`${baseUrl}/admin/sessions/${runPayload2.sessionId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(sessionRes2.status, 200);
	const sessionJson2 = await sessionRes2.json();
	assert.ok(
		sessionJson2.name.startsWith('Batch '),
		`session name should start with "Batch " when not provided, got: ${sessionJson2.name}`,
	);
});

test('POST /admin/runs can resume after completion', async () => {
	const headers = {
		'Content-Type': 'application/json',
		'x-cp-token': token,
	};

	const projectId = `batch-proj-${randomUUID().slice(0, 6)}`;
	const createSpace = await fetch(`${baseUrl}/admin/spaces`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ projectId, rootDir: projectRoot }),
	});
	assert.equal(createSpace.status, 200);

	const createRun = await fetch(`${baseUrl}/admin/runs`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			projectId,
			prompt: 'Summarize this task.',
			mode: 'detached',
			session: { policy: 'new', backendKind: 'mock' },
			metadata: { origin: 'itest' },
		}),
	});
	assert.equal(createRun.status, 200);
	const runPayload = await createRun.json();

	await waitForRunStatus(runPayload.runId, 'running', 2000);

	const stopEvent = await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			meta: {
				hookRunId: `itest-${randomUUID().slice(0, 8)}`,
				pid: process.pid,
				ts: Date.now(),
				host: 'itest',
			},
			hook: {
				hook_event_name: 'Stop',
				projectId,
				session_id: runPayload.sessionId,
				last_response: 'done',
			},
		}),
	});
	assert.equal(stopEvent.status, 204);

	const runDetail = await waitForRunStatus(runPayload.runId, 'completed', 5000);
	assert.equal(runDetail.status, 'completed');

	const resumeRun = await fetch(`${baseUrl}/admin/runs`, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			projectId,
			prompt: 'Resume.',
			mode: 'detached',
			session: { policy: 'resume', sessionId: runPayload.sessionId },
		}),
	});
	assert.equal(resumeRun.status, 200);
	const resumePayload = await resumeRun.json();
	assert.equal(typeof resumePayload.runId, 'string');
	assert.equal(resumePayload.sessionId, runPayload.sessionId);
});
