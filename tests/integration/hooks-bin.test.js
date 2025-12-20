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

async function runHook(stdinObj, env) {
	const child = spawn(process.execPath, ['packages/hooks-bin/dist/index.js'], {
		env,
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
	child.stdin.write(JSON.stringify(stdinObj));
	child.stdin.end();
	const [code] = await once(child, 'exit');
	return { code, stdout, stderr };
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-hooks-itest-'));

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
	'rex-hook PermissionRequest blocks and prints decision-control JSON',
	{ timeout: 15_000 },
	async () => {
		await cpFetchJson(baseUrl, token, '/admin/projects', {
			method: 'POST',
			body: { projectId: 'hookproj', rootDir: '/tmp/rexproj-hook', tmuxSession: 'rex-hookproj' },
		});

		const gatewayId = `discord-it-${randomUUID().slice(0, 6)}`;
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

		const ui = { gatewayId, kind: 'message', id: 'm1', channelId: 'c1' };
		ws.send(
			JSON.stringify(
				makeEnvelope('gateway.input', {
					input: {
						gatewayId,
						conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
						projectId: 'hookproj',
						ui,
						content: 'hello',
						receivedAt: Date.now(),
					},
				}),
			),
		);

		await q.waitFor((m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'progress', 5_000);

		const hookPromise = runHook(
			{
				hook_event_name: 'PermissionRequest',
				cwd: '/tmp/rexproj-hook',
				tool_name: 'Bash',
				tool_use_id: 'tu-hook',
			},
			{
				...process.env,
				REX_CP_URL: baseUrl,
				REX_TOKEN: token,
			},
		);

		const permRender = await q.waitFor(
			(m) => m.type === 'cp.render' && m.payload?.frame?.phase === 'permission',
			5_000,
		);

		const approve = permRender.payload.frame.actions?.find((a) => a.kind === 'approve');
		assert.ok(approve, 'expected approve action');

		ws.send(
			JSON.stringify(
				makeEnvelope('gateway.action', {
					gatewayId,
					projectId: permRender.payload.frame.projectId,
					runId: permRender.payload.frame.runId,
					ui,
					actionId: approve.id,
					actor: { userId: 'itest', display: 'itest' },
					at: Date.now(),
				}),
			),
		);

		const hookResult = await hookPromise;
		assert.equal(hookResult.code, 0, hookResult.stderr);
		const out = JSON.parse(hookResult.stdout);
		assert.equal(out.hookSpecificOutput.hookEventName, 'PermissionRequest');
		assert.equal(out.hookSpecificOutput.decision.behavior, 'allow');

		ws.close();
	},
);

test(
	'rex-hook posts /hooks/event for Notification (non-blocking)',
	{ timeout: 10_000 },
	async () => {
		await cpFetchJson(baseUrl, token, '/admin/projects', {
			method: 'POST',
			body: {
				projectId: 'hookevent',
				rootDir: '/tmp/rexproj-hookevent',
				tmuxSession: 'rex-hookevent',
			},
		});

		const hookResult = await runHook(
			{
				hook_event_name: 'Notification',
				cwd: '/tmp/rexproj-hookevent',
				message: 'hi',
			},
			{
				...process.env,
				REX_CP_URL: baseUrl,
				REX_TOKEN: token,
				REX_HOOK_EVENT_TIMEOUT_MS: '2000',
			},
		);
		assert.equal(hookResult.code, 0, hookResult.stderr);

		const deadline = Date.now() + 5_000;
		while (Date.now() < deadline) {
			const ledger = await cpFetchJson(baseUrl, token, '/debug/ledger?tail=500');
			const found = ledger.find(
				(e) => e.k === 'hook.event' && e.projectId === 'hookevent' && e.hook === 'Notification',
			);
			if (found) return;
			await delay(50);
		}

		throw new Error('Did not observe hook.event Notification in ledger');
	},
);
