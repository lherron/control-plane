import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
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

async function cpFetchJson(baseUrl, token, pathname, { method = 'GET', body } = {}) {
	const res = await fetch(`${baseUrl}${pathname}`, {
		method,
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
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

/**
 * Run hooks-bin with the given hook JSON as stdin input.
 * Returns the exit code and any stdout/stderr.
 */
async function runHooksBin(hookJson, env) {
	const hooksBinPath = path.resolve('packages/hooks-bin/dist/index.js');
	const mergedEnv = { ...process.env, ...env };
	const envOverrides = env ?? {};
	if (!Object.prototype.hasOwnProperty.call(envOverrides, 'CP_RUN_ID')) {
		mergedEnv.CP_RUN_ID = undefined;
	}
	if (!Object.prototype.hasOwnProperty.call(envOverrides, 'CP_TERMINAL_ID')) {
		mergedEnv.CP_TERMINAL_ID = undefined;
	}
	const child = spawn(process.execPath, [hooksBinPath], {
		env: mergedEnv,
		stdio: ['pipe', 'pipe', 'pipe'],
	});

	let stdout = '';
	let stderr = '';
	child.stdout.on('data', (d) => {
		stdout += d.toString('utf-8');
	});
	child.stderr.on('data', (d) => {
		stderr += d.toString('utf-8');
	});

	child.stdin.write(JSON.stringify(hookJson));
	child.stdin.end();

	const [code] = await once(child, 'exit');
	return { code, stdout, stderr };
}

let cpProc;
let baseUrl;
let token;
let stateDir;
let rootDir;
let spaceId;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-hooksbin-itest-'));
	rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-hooksbin-space-'));
	spaceId = `hooksbin-${randomUUID().slice(0, 8)}`;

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

	await cpFetchJson(baseUrl, token, '/admin/spaces', {
		method: 'POST',
		body: { spaceId, rootDir },
	});
});

after(async () => {
	if (cpProc && !cpProc.killed) {
		cpProc.kill('SIGTERM');
		await Promise.race([once(cpProc, 'exit'), delay(2_000)]);
		if (!cpProc.killed) cpProc.kill('SIGKILL');
	}
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (rootDir) await fs.rm(rootDir, { recursive: true, force: true });
});

test(
	'hooks-bin augments hook with CP_RUN_ID and CP_TERMINAL_ID from env',
	{ timeout: 10_000 },
	async () => {
		const testRunId = `run-${randomUUID().slice(0, 8)}`;
		const testTerminalId = `term-${randomUUID().slice(0, 8)}`;

		const hook = {
			hook_event_name: 'SessionStart',
			session_id: `session-${randomUUID().slice(0, 8)}`,
			cwd: rootDir,
		};

		const result = await runHooksBin(hook, {
			CP_URL: baseUrl,
			CP_TOKEN: token,
			CP_RUN_ID: testRunId,
			CP_TERMINAL_ID: testTerminalId,
		});

		assert.equal(result.code, 0, `hooks-bin should exit 0, stderr: ${result.stderr}`);

		// Give CP a moment to process the hook event
		await delay(100);

		// Check the ledger for the hook event with augmented fields
		const ledger = await cpFetchJson(baseUrl, token, '/debug/ledger?tail=200');
		const found = ledger.find(
			(e) => e.k === 'hook.event' && e.hook === 'SessionStart' && e.spaceId === spaceId,
		);

		assert.ok(found, 'expected a hook.event ledger entry');
		assert.equal(found.cpRunId, testRunId, 'ledger entry should have cpRunId from augmented hook');
		assert.equal(
			found.cpTerminalId,
			testTerminalId,
			'ledger entry should have cpTerminalId from augmented hook',
		);
	},
);

test(
	'hooks-bin does not add cp_run_id/cp_terminal_id when env vars are not set',
	{ timeout: 10_000 },
	async () => {
		const hook = {
			hook_event_name: 'Stop',
			session_id: `session-${randomUUID().slice(0, 8)}`,
			cwd: rootDir,
		};

		const result = await runHooksBin(hook, {
			CP_URL: baseUrl,
			CP_TOKEN: token,
			// Explicitly NOT setting CP_RUN_ID or CP_TERMINAL_ID
		});

		assert.equal(result.code, 0, `hooks-bin should exit 0, stderr: ${result.stderr}`);

		// Give CP a moment to process the hook event
		await delay(100);

		// Check the ledger for the hook event without augmented fields
		const ledger = await cpFetchJson(baseUrl, token, '/debug/ledger?tail=200');
		const found = ledger.find(
			(e) => e.k === 'hook.event' && e.hook === 'Stop' && e.spaceId === spaceId,
		);

		assert.ok(found, 'expected a hook.event ledger entry');
		assert.equal(
			found.cpRunId,
			undefined,
			'ledger entry should NOT have cpRunId when env var not set',
		);
		assert.equal(
			found.cpTerminalId,
			undefined,
			'ledger entry should NOT have cpTerminalId when env var not set',
		);
	},
);

test(
	'hook-event-bus resolves run from cp_run_id and attributes hook correctly',
	{ timeout: 15_000 },
	async () => {
		// Create a run via API
		const createRunRes = await fetch(`${baseUrl}/admin/runs`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId: spaceId,
				prompt: 'test terminal hook',
				mode: 'detached',
				session: { policy: 'new', backendKind: 'mock' },
			}),
		});
		assert.equal(createRunRes.status, 200, 'should create run');
		const { runId, sessionId } = await createRunRes.json();
		assert.ok(runId, 'should have runId');
		assert.ok(sessionId, 'should have sessionId');

		// Wait for run to start
		await delay(200);

		// Send hook with cp_run_id set to the created run
		const hook = {
			hook_event_name: 'Notification',
			session_id: `different-session-${randomUUID().slice(0, 8)}`,
			cwd: rootDir,
			message: 'test notification from terminal',
		};

		const result = await runHooksBin(hook, {
			CP_URL: baseUrl,
			CP_TOKEN: token,
			CP_RUN_ID: runId,
		});

		assert.equal(result.code, 0, `hooks-bin should exit 0, stderr: ${result.stderr}`);

		// Give CP a moment to process the hook event
		await delay(100);

		// Check the ledger for the hook event - it should have runId set from cp_run_id resolution
		const ledger = await cpFetchJson(baseUrl, token, '/debug/ledger?tail=200');
		const found = ledger.find(
			(e) =>
				e.k === 'hook.event' &&
				e.hook === 'Notification' &&
				e.cpRunId === runId &&
				e.spaceId === spaceId,
		);

		assert.ok(found, 'expected a hook.event ledger entry with cpRunId');
		assert.equal(found.runId, runId, 'ledger entry runId should match the created run');
	},
);
