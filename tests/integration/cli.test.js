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

async function runCli(args, env) {
	const child = spawn(process.execPath, ['packages/cli/dist/index.js', ...args], {
		env,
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

let cpProc;
let baseUrl;
let token;
let stateDir;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-vnext-cli-itest-'));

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

test('cli can add/list/bind projects against control plane', async () => {
	const env = { ...process.env, REX_CP_URL: baseUrl, REX_TOKEN: token };

	const add = await runCli(['project', 'add', '/tmp/rexproj-cli', '--id', 'cli-proj'], env);
	assert.equal(add.code, 0, add.stderr);
	const added = JSON.parse(add.stdout);
	assert.equal(added.projectId, 'cli-proj');

	const list = await runCli(['project', 'list'], env);
	assert.equal(list.code, 0, list.stderr);
	const projects = JSON.parse(list.stdout);
	assert.equal(Array.isArray(projects), true);
	assert.equal(projects.length, 1);

	const bind = await runCli(
		['bind', 'discord', 'guild1', 'chan1', 'cli-proj', '--gateway', 'discord-main'],
		env,
	);
	assert.equal(bind.code, 0, bind.stderr);
	const binding = JSON.parse(bind.stdout);
	assert.equal(binding.projectId, 'cli-proj');

	const bindings = await runCli(['bind', 'list'], env);
	assert.equal(bindings.code, 0, bindings.stderr);
	const bindingsList = JSON.parse(bindings.stdout);
	assert.equal(Array.isArray(bindingsList), true);
	assert.equal(bindingsList.length, 1);

	const status = await runCli(['status'], env);
	assert.equal(status.code, 0, status.stderr);
	const statusJson = JSON.parse(status.stdout);
	assert.equal(typeof statusJson.serverTime, 'number');
	assert.equal(Array.isArray(statusJson.projects), true);

	const tail = await runCli(['tail-ledger', '--tail', '10'], env);
	assert.equal(tail.code, 0, tail.stderr);
	const tailJson = JSON.parse(tail.stdout);
	assert.equal(Array.isArray(tailJson), true);

	const unbind = await runCli(['bind', 'remove', binding.bindingId], env);
	assert.equal(unbind.code, 0, unbind.stderr);
	assert.equal(unbind.stdout.trim(), 'ok');

	const bindingsAfter = await runCli(['bind', 'list'], env);
	assert.equal(bindingsAfter.code, 0, bindingsAfter.stderr);
	const bindingsAfterList = JSON.parse(bindingsAfter.stdout);
	assert.equal(Array.isArray(bindingsAfterList), true);
	assert.equal(bindingsAfterList.length, 0);

	const remove = await runCli(['project', 'remove', 'cli-proj'], env);
	assert.equal(remove.code, 0, remove.stderr);
	assert.equal(remove.stdout.trim(), 'ok');

	const listAfter = await runCli(['project', 'list'], env);
	assert.equal(listAfter.code, 0, listAfter.stderr);
	const projectsAfter = JSON.parse(listAfter.stdout);
	assert.equal(Array.isArray(projectsAfter), true);
	assert.equal(projectsAfter.length, 0);
});
