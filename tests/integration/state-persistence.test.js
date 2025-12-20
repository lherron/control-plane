import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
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

async function startCp({ token, port, stateDir }) {
	const baseUrl = `http://127.0.0.1:${port}`;
	const proc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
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
	proc.stderr.on('data', (d) => process.stderr.write(d));
	await waitForHealth(`${baseUrl}/health`, 10_000);
	return { proc, baseUrl };
}

async function stopCp(proc) {
	if (!proc || proc.killed) return;
	proc.kill('SIGTERM');
	await Promise.race([once(proc, 'exit'), delay(2_000)]);
	if (!proc.killed) proc.kill('SIGKILL');
}

let stateDir;
let rootDir;

after(async () => {
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (rootDir) await fs.rm(rootDir, { recursive: true, force: true });
});

test(
	'projects and bindings persist across control-plane restarts',
	{ timeout: 20_000 },
	async () => {
		stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-state-itest-'));
		rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-state-proj-'));
		const token = `itest-${randomUUID()}`;

		const projectId = `persist-${randomUUID().slice(0, 8)}`;
		const gatewayId = `discord-${randomUUID().slice(0, 6)}`;
		const bindingId = randomUUID();

		const port1 = await getFreePort();
		const { proc: cp1, baseUrl: url1 } = await startCp({ token, port: port1, stateDir });
		try {
			await cpFetchJson(url1, token, '/admin/projects', {
				method: 'POST',
				body: { projectId, rootDir, tmuxSession: `rex-${projectId}` },
			});
			await cpFetchJson(url1, token, '/admin/bindings', {
				method: 'POST',
				body: {
					binding: {
						bindingId,
						gatewayId,
						conversation: { kind: 'discord', workspaceId: 'g1', channelId: 'c1' },
						projectId,
						createdAt: Date.now(),
					},
				},
			});
		} finally {
			await stopCp(cp1);
		}

		const port2 = await getFreePort();
		const { proc: cp2, baseUrl: url2 } = await startCp({ token, port: port2, stateDir });
		try {
			const projects = await cpFetchJson(url2, token, '/admin/projects');
			assert.equal(
				projects.some((p) => p.projectId === projectId),
				true,
			);

			const bindings = await cpFetchJson(url2, token, '/admin/bindings');
			const binding = bindings.find((b) => b.bindingId === bindingId);
			assert.ok(binding);
			assert.equal(binding.projectId, projectId);
			assert.equal(binding.gatewayId, gatewayId);
		} finally {
			await stopCp(cp2);
		}
	},
);
