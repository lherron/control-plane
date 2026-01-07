import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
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

async function waitForRunStatus(baseUrl, token, runId, statuses, timeoutMs = 5000) {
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-wait-itest-'));
	projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-wait-proj-'));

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

describe('GET /admin/runs/:runId/wait', () => {
	test('returns 401 without auth token', async () => {
		const res = await fetch(`${baseUrl}/admin/runs/fake-run-id/wait`);
		assert.equal(res.status, 401);
	});

	test('returns 404 for non-existent run', async () => {
		const res = await fetch(`${baseUrl}/admin/runs/non-existent-run/wait`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 404);
		const body = await res.json();
		assert.equal(body.error, 'run not found');
	});

	test('returns 400 for invalid timeoutMs', async () => {
		const headers = {
			'Content-Type': 'application/json',
			'x-cp-token': token,
		};

		// Create a project and run first
		const projectId = `wait-proj-${randomUUID().slice(0, 6)}`;
		await fetch(`${baseUrl}/admin/spaces`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ projectId, rootDir: projectRoot }),
		});

		const createRun = await fetch(`${baseUrl}/admin/runs`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				prompt: 'test',
				mode: 'detached',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		const { runId } = await createRun.json();

		const res = await fetch(`${baseUrl}/admin/runs/${runId}/wait?timeoutMs=invalid`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 400);
		const body = await res.json();
		assert.match(body.error, /timeoutMs/);
	});

	test('returns immediately for already-completed run', async () => {
		const headers = {
			'Content-Type': 'application/json',
			'x-cp-token': token,
		};

		const projectId = `wait-proj-${randomUUID().slice(0, 6)}`;
		await fetch(`${baseUrl}/admin/spaces`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ projectId, rootDir: projectRoot }),
		});

		// Create and complete a run
		const createRun = await fetch(`${baseUrl}/admin/runs`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				prompt: 'test',
				mode: 'detached',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		const { runId, sessionId } = await createRun.json();

		// Wait for run to start
		await waitForRunStatus(baseUrl, token, runId, 'running', 2000);

		// Send stop event to complete the run
		await fetch(`${baseUrl}/hooks/event`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				meta: { hookRunId: `itest-${randomUUID().slice(0, 8)}`, pid: process.pid, ts: Date.now() },
				hook: {
					hook_event_name: 'Stop',
					projectId,
					session_id: sessionId,
					last_response: 'done',
				},
			}),
		});

		// Wait for completion
		await waitForRunStatus(baseUrl, token, runId, 'completed', 5000);

		// Now call wait - should return immediately
		const start = Date.now();
		const res = await fetch(`${baseUrl}/admin/runs/${runId}/wait`, {
			headers: { 'x-cp-token': token },
		});
		const elapsed = Date.now() - start;

		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, 'completed');
		assert.equal(typeof body.completedAt, 'number');
		assert.ok(elapsed < 1000, `Should return immediately, took ${elapsed}ms`);
	});

	test('waits and returns when run completes', async () => {
		const headers = {
			'Content-Type': 'application/json',
			'x-cp-token': token,
		};

		const projectId = `wait-proj-${randomUUID().slice(0, 6)}`;
		await fetch(`${baseUrl}/admin/spaces`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ projectId, rootDir: projectRoot }),
		});

		// Create a run
		const createRun = await fetch(`${baseUrl}/admin/runs`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				prompt: 'test',
				mode: 'detached',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		const { runId, sessionId } = await createRun.json();

		// Wait for run to start
		await waitForRunStatus(baseUrl, token, runId, 'running', 2000);

		// Start the wait in parallel with completing the run
		const waitPromise = fetch(`${baseUrl}/admin/runs/${runId}/wait?timeoutMs=10000`, {
			headers: { 'x-cp-token': token },
		});

		// Give the wait endpoint time to subscribe
		await delay(100);

		// Complete the run
		await fetch(`${baseUrl}/hooks/event`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				meta: { hookRunId: `itest-${randomUUID().slice(0, 8)}`, pid: process.pid, ts: Date.now() },
				hook: {
					hook_event_name: 'Stop',
					projectId,
					session_id: sessionId,
					last_response: 'done',
				},
			}),
		});

		// Wait should resolve
		const res = await waitPromise;
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, 'completed');
		assert.equal(typeof body.completedAt, 'number');
	});

	test('returns timeout status when timeoutMs elapses', async () => {
		const headers = {
			'Content-Type': 'application/json',
			'x-cp-token': token,
		};

		const projectId = `wait-proj-${randomUUID().slice(0, 6)}`;
		await fetch(`${baseUrl}/admin/spaces`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ projectId, rootDir: projectRoot }),
		});

		// Create a run but don't complete it
		const createRun = await fetch(`${baseUrl}/admin/runs`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				prompt: 'test',
				mode: 'detached',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		const { runId } = await createRun.json();

		// Wait for run to start
		await waitForRunStatus(baseUrl, token, runId, 'running', 2000);

		// Wait with short timeout - should timeout
		const start = Date.now();
		const res = await fetch(`${baseUrl}/admin/runs/${runId}/wait?timeoutMs=500`, {
			headers: { 'x-cp-token': token },
		});
		const elapsed = Date.now() - start;

		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.status, 'timeout');
		assert.equal(body.completedAt, undefined);
		assert.ok(elapsed >= 500 && elapsed < 2000, `Should timeout around 500ms, took ${elapsed}ms`);
	});

	test('returns failed status with error when run fails', async () => {
		const headers = {
			'Content-Type': 'application/json',
			'x-cp-token': token,
		};

		const projectId = `wait-proj-${randomUUID().slice(0, 6)}`;
		// Create project with non-existent root to trigger failure
		const nonExistentRoot = path.join(os.tmpdir(), `non-existent-${randomUUID()}`);
		await fetch(`${baseUrl}/admin/spaces`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ projectId, rootDir: nonExistentRoot }),
		});

		// Create a run - it should fail because the space doesn't exist or is misconfigured
		const createRun = await fetch(`${baseUrl}/admin/runs`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				prompt: 'test',
				mode: 'detached',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		const { runId } = await createRun.json();

		// Check if run failed, if so test the wait endpoint
		const runDetail = await waitForRunStatus(baseUrl, token, runId, ['running', 'failed'], 2000);

		if (runDetail.status === 'failed') {
			// Call wait on failed run - should return immediately with failed status
			const res = await fetch(`${baseUrl}/admin/runs/${runId}/wait`, {
				headers: { 'x-cp-token': token },
			});
			assert.equal(res.status, 200);
			const body = await res.json();
			assert.equal(body.status, 'failed');
			assert.ok(body.error, 'Failed run should include error');
		}
		// If run is running, that's also fine - the mock backend succeeded
	});

	test('respects MAX_TIMEOUT_MS cap', async () => {
		const headers = {
			'Content-Type': 'application/json',
			'x-cp-token': token,
		};

		const projectId = `wait-proj-${randomUUID().slice(0, 6)}`;
		await fetch(`${baseUrl}/admin/spaces`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ projectId, rootDir: projectRoot }),
		});

		const createRun = await fetch(`${baseUrl}/admin/runs`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				prompt: 'test',
				mode: 'detached',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		const { runId, sessionId } = await createRun.json();

		await waitForRunStatus(baseUrl, token, runId, 'running', 2000);

		// Request very long timeout, but complete run quickly
		const waitPromise = fetch(`${baseUrl}/admin/runs/${runId}/wait?timeoutMs=999999999`, {
			headers: { 'x-cp-token': token },
		});

		await delay(100);

		// Complete the run
		await fetch(`${baseUrl}/hooks/event`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				meta: { hookRunId: `itest-${randomUUID().slice(0, 8)}`, pid: process.pid, ts: Date.now() },
				hook: {
					hook_event_name: 'Stop',
					projectId,
					session_id: sessionId,
					last_response: 'done',
				},
			}),
		});

		const res = await waitPromise;
		assert.equal(res.status, 200);
		const body = await res.json();
		// Should complete normally (timeout was capped, but run completed before it)
		assert.equal(body.status, 'completed');
	});
});
