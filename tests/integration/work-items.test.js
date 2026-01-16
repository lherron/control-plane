/**
 * Integration tests for work-item creation, role/transition enforcement,
 * lock conflicts, and event streaming.
 *
 * These tests initialize a real WRKQ database using wrkqadm commands
 * (see wrkq-facade.test.js for the original pattern). The work-item API
 * is tightly coupled to WRKQ task management for caching task state.
 *
 * The unit tests in packages/control-plane/src/tests/work-item-coordinator.test.ts
 * and work-items-repository.test.ts provide coverage for the core work-item
 * and lock management functionality without WRKQ integration.
 */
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

// =============================================================================
// Helper Functions
// =============================================================================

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

async function runWrkqAdm(args, cwd, env) {
	const child = spawn('wrkqadm', args, {
		env: { ...(env ?? {}), WRKQ_PROJECT_ROOT: '' },
		cwd,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let stdout = '';
	let stderr = '';
	child.stdout.on('data', (d) => {
		stdout += d.toString('utf-8');
	});
	child.stderr.on('data', (d) => {
		stderr += d.toString('utf-8');
	});
	const [code] = await once(child, 'exit');
	return { code, stdout, stderr };
}

async function runWrkq(args, cwd, env) {
	const mergedEnv = { ...(env ?? {}), WRKQ_PROJECT_ROOT: '' };
	if (!Object.prototype.hasOwnProperty.call(mergedEnv, 'WRKQ_ACTOR')) {
		mergedEnv.WRKQ_ACTOR = 'itest-agent';
	}
	const child = spawn('wrkq', args, {
		env: mergedEnv,
		cwd,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	let stdout = '';
	let stderr = '';
	child.stdout.on('data', (d) => {
		stdout += d.toString('utf-8');
	});
	child.stderr.on('data', (d) => {
		stderr += d.toString('utf-8');
	});
	const [code] = await once(child, 'exit');
	return { code, stdout, stderr };
}

// =============================================================================
// Module-level state
// =============================================================================

let cpProc;
let baseUrl;
let token;
let stateDir;
let projectRoot;
let wrkqDbPath;

// =============================================================================
// Setup and Teardown
// =============================================================================

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-work-items-itest-'));
	projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-work-items-proj-'));

	// Initialize a real WRKQ database for work-item creation
	wrkqDbPath = path.join(stateDir, 'work-items-wrkq.db');
	const init = await runWrkqAdm(['init', '--db', wrkqDbPath], stateDir, process.env);
	assert.equal(init.code, 0, `wrkqadm init failed: ${init.stderr}`);
	const addActor = await runWrkqAdm(
		['actors', 'add', 'itest-agent', '--role', 'agent', '--db', wrkqDbPath],
		stateDir,
		process.env,
	);
	assert.equal(addActor.code, 0, `wrkqadm actors add failed: ${addActor.stderr}`);

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			CP_TOKEN: token,
			CP_PORT: String(port),
			CP_HOST: '127.0.0.1',
			CP_STATE_DIR: stateDir,
			CP_WRKQ_DB_PATH: wrkqDbPath,
			CP_SESSION_BACKEND: 'mock',
			WRKQ_BIN: 'wrkq',
			WRKQADM_BIN: 'wrkqadm',
		},
	});

	cpProc.stderr.on('data', (d) => process.stderr.write(d));
	await waitForHealth(`${baseUrl}/health`, 10_000);

	// Create a project for tests
	const createProject = await fetch(`${baseUrl}/admin/projects`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			projectId: 'work-item-test',
			rootDir: projectRoot,
		}),
	});
	assert.ok(createProject.ok, `Failed to create project: ${await createProject.text()}`);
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

// =============================================================================
// Work Item Creation Tests
// =============================================================================

describe('Work Item Creation (POST /work-items/by-wrkq)', () => {
	test('creates a work item from WRKQ task', async () => {
		const taskUuid = randomUUID();
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid,
					taskId: 'T-00001',
				},
				allowedRoles: ['triager', 'implementer', 'reviewer'],
			}),
		});

		assert.equal(res.status, 201, `Unexpected status: ${await res.clone().text()}`);
		const data = await res.json();
		assert.ok(data.workItem.workItemId, 'workItemId should exist');
		assert.equal(data.workItem.projectId, 'work-item-test');
		assert.equal(data.created, true);
		assert.ok(Array.isArray(data.roles), 'roles should be an array');
		assert.ok(data.roles.length >= 3, 'should have at least 3 roles');
	});

	test('returns existing work item for same task', async () => {
		const taskUuid = randomUUID();

		// First creation
		const res1 = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid,
					taskId: 'T-00002',
				},
			}),
		});
		assert.equal(res1.status, 201, `Unexpected status: ${await res1.clone().text()}`);
		const data1 = await res1.json();

		// Second creation with same task
		const res2 = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid,
					taskId: 'T-00002',
				},
			}),
		});
		assert.equal(res2.status, 200); // 200 instead of 201
		const data2 = await res2.json();

		assert.equal(data2.workItem.workItemId, data1.workItem.workItemId);
		assert.equal(data2.created, false);
	});

	test('returns 404 for non-existent project', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'non-existent-project',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid: randomUUID(),
					taskId: 'T-00003',
				},
			}),
		});
		assert.equal(res.status, 404);
	});
});

// =============================================================================
// Work Item Retrieval Tests
// =============================================================================

describe('Work Item Retrieval', () => {
	let testWorkItemId;

	before(async () => {
		// Create a work item for retrieval tests
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid: randomUUID(),
					taskId: 'T-00010',
				},
				allowedRoles: ['triager', 'implementer'],
			}),
		});
		const data = await res.json();
		testWorkItemId = data.workItem.workItemId;
	});

	test('GET /work-items lists work items', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items?projectId=work-item-test`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 200);
		const data = await res.json();
		assert.ok(Array.isArray(data.workItems), 'workItems should be an array');
		assert.ok(data.workItems.length >= 1, 'should have at least 1 work item');
	});

	test('GET /work-items/:workItemId returns work item with roles and status', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${testWorkItemId}`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 200);
		const data = await res.json();
		assert.equal(data.workItemId, testWorkItemId);
		assert.ok(Array.isArray(data.roles), 'roles should be an array');
		assert.ok(data.status, 'status should exist');
	});

	test('GET /work-items/:workItemId/roles lists role bindings', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${testWorkItemId}/roles`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 200);
		const data = await res.json();
		assert.ok(Array.isArray(data.roles), 'roles should be an array');
	});

	test('returns 404 for non-existent work item', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/non-existent-id`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 404);
	});
});

// =============================================================================
// Lock Management Tests
// =============================================================================

describe('Lock Management', () => {
	let lockTestWorkItemId;

	before(async () => {
		// Create a work item for lock tests
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid: randomUUID(),
					taskId: 'T-00020',
				},
			}),
		});
		const data = await res.json();
		lockTestWorkItemId = data.workItem.workItemId;
	});

	test('acquires exclusive lock', async () => {
		const holderRunId = randomUUID();
		const res = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				resource: 'wrkq_task_write',
				mode: 'exclusive',
				holderRunId,
				ttlMs: 60000,
			}),
		});
		assert.equal(res.status, 201);
		const lock = await res.json();
		assert.ok(lock.lockId, 'lockId should exist');
		assert.equal(lock.resource, 'wrkq_task_write');
		assert.equal(lock.mode, 'exclusive');
		assert.equal(lock.holderRunId, holderRunId);

		// Release the lock for other tests
		const releaseRes = await fetch(
			`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks/${lock.lockId}/release`,
			{
				method: 'POST',
				headers: { 'x-cp-token': token },
			},
		);
		assert.equal(releaseRes.status, 200);
	});

	test('acquires multiple shared locks', async () => {
		const holderRunId1 = randomUUID();
		const holderRunId2 = randomUUID();

		// First shared lock
		const res1 = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				resource: 'repo_read',
				mode: 'shared',
				holderRunId: holderRunId1,
				ttlMs: 60000,
			}),
		});
		assert.equal(res1.status, 201);
		const lock1 = await res1.json();

		// Second shared lock
		const res2 = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				resource: 'repo_read',
				mode: 'shared',
				holderRunId: holderRunId2,
				ttlMs: 60000,
			}),
		});
		assert.equal(res2.status, 201);
		const lock2 = await res2.json();

		assert.notEqual(lock1.lockId, lock2.lockId);

		// Clean up
		await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks/${lock1.lockId}/release`, {
			method: 'POST',
			headers: { 'x-cp-token': token },
		});
		await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks/${lock2.lockId}/release`, {
			method: 'POST',
			headers: { 'x-cp-token': token },
		});
	});

	test('returns 409 for conflicting exclusive lock', async () => {
		const holderRunId1 = randomUUID();
		const holderRunId2 = randomUUID();

		// First exclusive lock
		const res1 = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				resource: 'repo_write',
				mode: 'exclusive',
				holderRunId: holderRunId1,
				ttlMs: 60000,
			}),
		});
		assert.equal(res1.status, 201);
		const lock1 = await res1.json();

		// Attempt second exclusive lock - should conflict
		const res2 = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				resource: 'repo_write',
				mode: 'exclusive',
				holderRunId: holderRunId2,
				ttlMs: 60000,
			}),
		});
		assert.equal(res2.status, 409);
		const conflictData = await res2.json();
		assert.ok(conflictData.error, 'error message should exist');
		assert.ok(conflictData.conflicts, 'conflicts array should exist');

		// Clean up
		await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks/${lock1.lockId}/release`, {
			method: 'POST',
			headers: { 'x-cp-token': token },
		});
	});

	test('renews lock TTL', async () => {
		const holderRunId = randomUUID();

		// Acquire lock
		const acquireRes = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				resource: 'integration',
				mode: 'exclusive',
				holderRunId,
				ttlMs: 10000,
			}),
		});
		const lock = await acquireRes.json();
		const originalExpiry = lock.expiresAt;

		// Renew lock
		const renewRes = await fetch(
			`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks/${lock.lockId}/renew`,
			{
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-cp-token': token,
				},
				body: JSON.stringify({ ttlMs: 60000 }),
			},
		);
		assert.equal(renewRes.status, 200);
		const renewed = await renewRes.json();
		assert.ok(renewed.expiresAt > originalExpiry, 'expiry should be extended');

		// Clean up
		await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks/${lock.lockId}/release`, {
			method: 'POST',
			headers: { 'x-cp-token': token },
		});
	});

	test('lists active locks', async () => {
		const holderRunId = randomUUID();

		// Acquire a lock
		const acquireRes = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				resource: 'wrkq_task_write',
				mode: 'exclusive',
				holderRunId,
				ttlMs: 60000,
			}),
		});
		const lock = await acquireRes.json();

		// List locks
		const listRes = await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(listRes.status, 200);
		const data = await listRes.json();
		assert.ok(Array.isArray(data.locks), 'locks should be an array');
		assert.ok(
			data.locks.some((l) => l.lockId === lock.lockId),
			'should include the acquired lock',
		);

		// Clean up
		await fetch(`${baseUrl}/admin/work-items/${lockTestWorkItemId}/locks/${lock.lockId}/release`, {
			method: 'POST',
			headers: { 'x-cp-token': token },
		});
	});
});

// =============================================================================
// Event Streaming Tests
// =============================================================================

describe('Event Streaming', () => {
	let eventTestWorkItemId;

	before(async () => {
		// Create a work item for event tests
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid: randomUUID(),
					taskId: 'T-00030',
				},
			}),
		});
		const data = await res.json();
		eventTestWorkItemId = data.workItem.workItemId;
	});

	test('appends event to work item', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${eventTestWorkItemId}/events`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				type: 'note',
				payload: { message: 'Test event' },
			}),
		});
		assert.equal(res.status, 201);
		const event = await res.json();
		assert.ok(event.eventId, 'eventId should exist');
		assert.equal(event.type, 'note');
		assert.equal(event.workItemId, eventTestWorkItemId);
	});

	test('lists events for work item', async () => {
		// Append a few events
		for (let i = 0; i < 3; i++) {
			await fetch(`${baseUrl}/admin/work-items/${eventTestWorkItemId}/events`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'x-cp-token': token,
				},
				body: JSON.stringify({
					type: 'note',
					payload: { message: `Event ${i}` },
				}),
			});
		}

		// List events
		const res = await fetch(`${baseUrl}/admin/work-items/${eventTestWorkItemId}/events`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 200);
		const data = await res.json();
		assert.ok(Array.isArray(data.events), 'events should be an array');
		assert.ok(data.events.length >= 3, 'should have at least 3 events');
	});

	test('SSE stream returns existing events and keepalive', async () => {
		// Start SSE stream
		const controller = new AbortController();
		const timeoutId = setTimeout(() => controller.abort(), 5000);

		const res = await fetch(
			`${baseUrl}/admin/work-items/${eventTestWorkItemId}/events?stream=true`,
			{
				headers: { 'x-cp-token': token },
				signal: controller.signal,
			},
		);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('content-type'), 'text/event-stream');

		// Read some data from the stream
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let text = '';

		try {
			const { value, done } = await reader.read();
			if (!done && value) {
				text = decoder.decode(value);
			}
		} catch (err) {
			// AbortError is expected
		} finally {
			clearTimeout(timeoutId);
			controller.abort();
			reader.releaseLock();
		}

		// Should have received some data
		assert.ok(text.includes('data:'), 'should receive SSE data');
	});
});

// =============================================================================
// Work Item Run Tests
// =============================================================================

describe('Work Item Runs', () => {
	let runTestWorkItemId;

	before(async () => {
		// Create a work item for run tests
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid: randomUUID(),
					taskId: 'T-00040',
				},
				allowedRoles: ['triager', 'implementer', 'reviewer'],
			}),
		});
		const data = await res.json();
		runTestWorkItemId = data.workItem.workItemId;
	});

	test('starts a run with valid role', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${runTestWorkItemId}/runs`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				roleName: 'triager',
				kind: 'triage',
				prompt: 'Triage this task',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		assert.equal(res.status, 201);
		const data = await res.json();
		assert.ok(data.runId, 'runId should exist');
		assert.ok(data.sessionId, 'sessionId should exist');
		assert.equal(data.workItemId, runTestWorkItemId);
		assert.equal(data.roleName, 'triager');
		assert.equal(data.kind, 'triage');
	});

	test('rejects run with invalid role for kind', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${runTestWorkItemId}/runs`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				roleName: 'reviewer',
				kind: 'implement', // reviewer can't do 'implement' kind
				prompt: 'Implement this',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		assert.equal(res.status, 400);
		const data = await res.json();
		assert.ok(data.error, 'error message should exist');
	});

	test('lists runs for work item', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${runTestWorkItemId}/runs`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 200);
		const data = await res.json();
		assert.ok(Array.isArray(data.runs), 'runs should be an array');
	});
});

// =============================================================================
// Task Patch Apply Tests
// =============================================================================

describe('Task Patch Apply (POST /work-items/:workItemId/apply)', () => {
	let applyTestWorkItemId;
	let applyTestTaskUuid;

	before(async () => {
		// Create inbox container using wrkq CLI (will be used for creating tasks)
		const mkdir = await runWrkq(
			['mkdir', '-p', 'apply-test/inbox', '--db', wrkqDbPath],
			stateDir,
			process.env,
		);
		// Ignore error if container already exists
		if (mkdir.code !== 0 && !mkdir.stderr.includes('exists')) {
			assert.fail(`wrkq mkdir failed: ${mkdir.stderr}`);
		}

		// Create a task using wrkq touch
		const touch = await runWrkq(
			[
				'touch',
				'apply-test/inbox/apply-task',
				'-t',
				'Apply Test Task',
				'-d',
				'Test task for apply endpoint',
				'--state',
				'draft',
				'--db',
				wrkqDbPath,
			],
			stateDir,
			process.env,
		);
		assert.equal(touch.code, 0, `wrkq touch failed: ${touch.stderr}`);

		// Get the task UUID from the created task
		const cat = await runWrkq(
			['cat', '--json', 'apply-test/inbox/apply-task', '--db', wrkqDbPath],
			stateDir,
			process.env,
		);
		assert.equal(cat.code, 0, `wrkq cat failed: ${cat.stderr}`);
		const tasks = JSON.parse(cat.stdout);
		assert.ok(tasks.length > 0, 'Expected at least one task');
		applyTestTaskUuid = tasks[0].uuid;

		// Create a work item for the task
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid: applyTestTaskUuid,
				},
				allowedRoles: ['triager', 'implementer', 'reviewer'],
			}),
		});
		assert.equal(res.status, 201, `Failed to create work item: ${await res.clone().text()}`);
		const data = await res.json();
		applyTestWorkItemId = data.workItem.workItemId;
	});

	test('applies task patch with valid triager role', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${applyTestWorkItemId}/apply`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				roleName: 'triager',
				actorSlug: 'itest-agent',
				patch: {
					state: 'open',
					comment: 'Task triaged and opened',
				},
			}),
		});
		assert.equal(res.status, 200, `Unexpected status: ${await res.clone().text()}`);
		const data = await res.json();
		assert.ok(data.task, 'task should be returned');
		assert.equal(data.task.state, 'open', 'state should be updated');
		assert.equal(data.workItemId, applyTestWorkItemId);
	});

	test('applies label update with implementer role', async () => {
		// Implementer role has wrkqMutations: 'state_transitions' which allows labels
		const res = await fetch(`${baseUrl}/admin/work-items/${applyTestWorkItemId}/apply`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				roleName: 'implementer',
				actorSlug: 'itest-agent',
				patch: {
					labels: ['in-review', 'backend'],
				},
			}),
		});
		assert.equal(res.status, 200, `Unexpected status: ${await res.clone().text()}`);
		const data = await res.json();
		assert.ok(data.task, 'task should be returned');
	});

	test('returns 403 when role cannot make transition', async () => {
		// Reviewer cannot transition from open to in_progress
		const res = await fetch(`${baseUrl}/admin/work-items/${applyTestWorkItemId}/apply`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				roleName: 'reviewer',
				actorSlug: 'itest-agent',
				patch: {
					state: 'in_progress',
				},
			}),
		});
		assert.equal(res.status, 403, `Expected 403, got ${res.status}`);
		const data = await res.json();
		assert.ok(data.error, 'error message should exist');
	});

	test('returns 409 when lock required but not held', async () => {
		// Request with runId but no lock held
		const fakeRunId = randomUUID();
		const res = await fetch(`${baseUrl}/admin/work-items/${applyTestWorkItemId}/apply`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				roleName: 'triager',
				runId: fakeRunId, // providing runId triggers lock check
				actorSlug: 'itest-agent',
				patch: {
					comment: 'This should fail',
				},
			}),
		});
		assert.equal(res.status, 409, `Expected 409, got ${res.status}`);
		const data = await res.json();
		assert.ok(data.error, 'error message should exist');
		assert.ok(data.error.includes('lock'), 'error should mention lock');
	});

	test('returns 404 for non-existent work item', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/non-existent-id/apply`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				roleName: 'triager',
				actorSlug: 'itest-agent',
				patch: { comment: 'Test' },
			}),
		});
		assert.equal(res.status, 404);
	});
});

// =============================================================================
// Work Item Update Tests
// =============================================================================

describe('Work Item Updates', () => {
	let updateTestWorkItemId;

	before(async () => {
		// Create a work item for update tests
		const res = await fetch(`${baseUrl}/admin/work-items/by-wrkq`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: 'work-item-test',
				sourceRef: {
					dbPath: wrkqDbPath,
					taskUuid: randomUUID(),
					taskId: 'T-00050',
				},
				blackboard: { plan: 'Initial plan' },
			}),
		});
		const data = await res.json();
		updateTestWorkItemId = data.workItem.workItemId;
	});

	test('updates blackboard', async () => {
		const res = await fetch(`${baseUrl}/admin/work-items/${updateTestWorkItemId}`, {
			method: 'PATCH',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				blackboard: { plan: 'Updated plan', notes: ['Note 1'] },
			}),
		});
		assert.equal(res.status, 200);
		const data = await res.json();
		assert.equal(data.blackboard.plan, 'Updated plan');
		assert.ok(data.blackboard.notes, 'notes should exist');
	});

	test('archives work item', async () => {
		const archivedAt = Date.now();
		const res = await fetch(`${baseUrl}/admin/work-items/${updateTestWorkItemId}`, {
			method: 'PATCH',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ archivedAt }),
		});
		assert.equal(res.status, 200);
		const data = await res.json();
		assert.ok(data.archivedAt, 'archivedAt should be set');
	});
});
