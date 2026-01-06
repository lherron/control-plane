import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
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

async function runWrkqAdm(args, env) {
	const child = spawn('wrkqadm', args, {
		env: { ...(env ?? {}), WRKQ_PROJECT_ROOT: '' },
		cwd: wrkqCwd,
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

function findContainer(nodes, slug) {
	for (const node of nodes) {
		if (node.slug === slug) return node;
		if (node.children) {
			const found = findContainer(node.children, slug);
			if (found) return found;
		}
	}
	return null;
}

function startGhosttyMock(port) {
	const requests = { creates: [], statusbars: [], outputs: [] };
	const server = http.createServer((req, res) => {
		const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
		const method = req.method ?? 'GET';
		if (method === 'GET' && url.pathname === '/api/v2/') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ ok: true }));
			return;
		}

		const respondJson = (status, body) => {
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(JSON.stringify(body));
		};

		const readBody = () =>
			new Promise((resolve) => {
				const chunks = [];
				req.on('data', (chunk) => chunks.push(chunk));
				req.on('end', () => {
					const raw = Buffer.concat(chunks).toString('utf-8').trim();
					if (!raw) return resolve({});
					try {
						resolve(JSON.parse(raw));
					} catch {
						resolve({});
					}
				});
			});

		if (method === 'POST' && url.pathname === '/api/v2/terminals') {
			readBody().then((body) => {
				requests.creates.push({ body });
				respondJson(200, {
					id: 'term-1',
					title: 'mock-terminal',
					kind: 'normal',
					focused: true,
					columns: 80,
					rows: 24,
					cell_width: 8,
					cell_height: 16,
				});
			});
			return;
		}

		if (
			method === 'POST' &&
			url.pathname.startsWith('/api/v2/terminals/') &&
			url.pathname.endsWith('/statusbar')
		) {
			readBody().then((body) => {
				const parts = url.pathname.split('/');
				const terminalId = parts[4];
				requests.statusbars.push({ terminalId, body });
				respondJson(200, { success: true });
			});
			return;
		}

		if (
			method === 'POST' &&
			url.pathname.startsWith('/api/v2/terminals/') &&
			url.pathname.endsWith('/output')
		) {
			readBody().then((body) => {
				const parts = url.pathname.split('/');
				const terminalId = parts[4];
				requests.outputs.push({ terminalId, body });
				respondJson(200, { success: true });
			});
			return;
		}

		respondJson(404, { error: 'not found' });
	});

	return { server, requests };
}

let cpProc;
let baseUrl;
let token;
let stateDir;
let projectBase;
let canonicalDbPath;
let wrkqCwd;
let ghosttyServer;
let ghosttyPort;
let ghosttyRequests;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	ghosttyPort = await getFreePort();
	const ghostty = startGhosttyMock(ghosttyPort);
	ghosttyServer = ghostty.server;
	ghosttyRequests = ghostty.requests;
	await new Promise((resolve) => ghosttyServer.listen(ghosttyPort, '127.0.0.1', resolve));

	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-terminal-launch-itest-'));
	wrkqCwd = stateDir;
	projectBase = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-terminal-launch-projects-'));
	canonicalDbPath = path.join(stateDir, 'wrkq.db');
	const init = await runWrkqAdm(['init', '--db', canonicalDbPath], process.env);
	assert.equal(init.code, 0, init.stderr);

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			CP_TOKEN: token,
			CP_PORT: String(port),
			CP_HOST: '127.0.0.1',
			CP_STATE_DIR: stateDir,
			CP_WRKQ_DB_PATH: canonicalDbPath,
			CP_SESSION_BACKEND: 'mock',
			GHOSTTY_API_HOST: '127.0.0.1',
			GHOSTTY_API_PORT: String(ghosttyPort),
			WRKQ_BIN: 'wrkq',
			WRKQADM_BIN: 'wrkqadm',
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
	if (ghosttyServer) {
		await new Promise((resolve) => ghosttyServer.close(() => resolve()));
	}
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (projectBase) await fs.rm(projectBase, { recursive: true, force: true });
});

test('POST /api/terminal/launch builds command and statusbar for wrkq triage', async () => {
	const projectId = 'wrkq-term';
	const rootDir = path.join(projectBase, projectId);
	await fs.mkdir(rootDir, { recursive: true });
	const canonicalRoot = await fs.realpath(rootDir);

	const addProjectRes = await fetch(`${baseUrl}/admin/projects`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			projectId,
			rootDir,
			wrkqDbPath: canonicalDbPath,
			wrkqEnabled: true,
			wrkqDisplayName: 'Term Project',
		}),
	});
	assert.equal(addProjectRes.status, 200);

	const treeRes = await fetch(`${baseUrl}/admin/wrkq/${projectId}/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected inbox container');

	const createTaskRes = await fetch(
		`${baseUrl}/admin/wrkq/${projectId}/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'test-agent',
			},
			body: JSON.stringify({
				title: 'Terminal Launch Task',
				description: 'Check terminal launch endpoint',
			}),
		},
	);
	assert.equal(createTaskRes.status, 201);
	const created = await createTaskRes.json();
	const task = created.task;
	assert.ok(task?.id, 'expected task id');

	const launchRes = await fetch(`${baseUrl}/api/terminal/launch`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			projectId,
			preset: 'wrkq.triage',
			task: { id: task.id },
			statusbar: { fgColor: '#ffffff', bgColor: '#000000' },
			foregroundColor: 'AABBCC',
			backgroundColor: '#112233',
		}),
	});
	assert.equal(launchRes.status, 200);
	const launchJson = await launchRes.json();
	assert.equal(launchJson.success, true);
	assert.equal(launchJson.terminalId, 'term-1');

	assert.equal(ghosttyRequests.creates.length, 1);
	const createdTerminal = ghosttyRequests.creates[0];
	assert.equal(createdTerminal.body.working_directory, canonicalRoot);
	assert.equal(createdTerminal.body.env.WRKQ_TASK_ID, task.id);
	assert.equal(createdTerminal.body.env.WRKQ_TASK_TITLE, task.title);
	assert.ok(createdTerminal.body.command.includes('clod'));
	assert.ok(
		createdTerminal.body.command.includes(`Task ${task.id}: Run /triage-shaping on:`),
	);
	assert.ok(createdTerminal.body.command.includes(`$(wrkq cat ${task.id})`));
	assert.ok(createdTerminal.body.command.includes('exec $SHELL -l'));

	assert.equal(ghosttyRequests.statusbars.length, 1);
	const statusbar = ghosttyRequests.statusbars[0];
	assert.equal(statusbar.terminalId, 'term-1');
	assert.equal(statusbar.body.left, `${task.id}: ${task.title}`);
	assert.equal(statusbar.body.center, 'triage');
	assert.equal(statusbar.body.right, 'Term Project');
	assert.equal(statusbar.body.visible, true);
	assert.equal(statusbar.body.fg, '#ffffff');
	assert.equal(statusbar.body.bg, '#000000');

	assert.equal(ghosttyRequests.outputs.length, 1);
	const output = ghosttyRequests.outputs[0];
	assert.equal(output.terminalId, 'term-1');
	assert.equal(
		output.body.data,
		'\x1b]10;#aabbcc\x07\x1b]11;#112233\x07',
	);
});
