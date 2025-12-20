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

let cpProc;
let baseUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-sessionobs-itest-'));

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

test(
	'hook events can be routed to project by session_id after first observation',
	{ timeout: 10_000 },
	async () => {
		const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-sessionobs-proj-'));
		const projectId = `sess-${randomUUID().slice(0, 8)}`;
		try {
			await cpFetchJson(baseUrl, token, '/admin/projects', {
				method: 'POST',
				body: { projectId, rootDir, tmuxSession: `rex-${projectId}` },
			});

			const sessionId = randomUUID();

			const res1 = await fetch(`${baseUrl}/hooks/event`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-rex-token': token },
				body: JSON.stringify({
					hook: { hook_event_name: 'SessionStart', cwd: rootDir, session_id: sessionId },
					meta: { hookRunId: 'hr1', pid: 1, ts: Date.now() },
				}),
			});
			assert.equal(res1.status, 204);

			const res2 = await fetch(`${baseUrl}/hooks/event`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-rex-token': token },
				body: JSON.stringify({
					hook: { hook_event_name: 'Notification', session_id: sessionId, message: 'hi' },
					meta: { hookRunId: 'hr2', pid: 1, ts: Date.now() },
				}),
			});
			assert.equal(res2.status, 204);

			const ledger = await cpFetchJson(baseUrl, token, '/debug/ledger?tail=2000');
			const events = ledger.filter((e) => e.k === 'hook.event' && e.projectId === projectId);
			assert.equal(
				events.some((e) => e.hook === 'SessionStart'),
				true,
			);
			assert.equal(
				events.some((e) => e.hook === 'Notification'),
				true,
			);
		} finally {
			await fs.rm(rootDir, { recursive: true, force: true });
		}
	},
);
