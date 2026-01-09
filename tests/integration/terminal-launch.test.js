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
	// Verify runId is returned and is a valid UUID
	assert.ok(launchJson.runId, 'expected runId in response');
	assert.match(
		launchJson.runId,
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		'runId should be a valid UUID',
	);

	assert.equal(ghosttyRequests.creates.length, 1);
	const createdTerminal = ghosttyRequests.creates[0];
	assert.equal(createdTerminal.body.working_directory, canonicalRoot);
	assert.equal(createdTerminal.body.env.WRKQ_TASK_ID, task.id);
	assert.equal(createdTerminal.body.env.WRKQ_TASK_TITLE, task.title);
	// Verify CP_RUN_ID is passed to the terminal environment
	assert.equal(
		createdTerminal.body.env.CP_RUN_ID,
		launchJson.runId,
		'CP_RUN_ID should equal returned runId',
	);
	assert.ok(createdTerminal.body.command.includes('clod'));
	assert.ok(createdTerminal.body.command.includes(`Task ${task.id}: Run /triage-shaping on:`));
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
	assert.equal(output.body.data, '\x1b]10;#aabbcc\x07\x1b]11;#112233\x07');
});

test('terminal run lifecycle: hook with cp_run_id activates launched run', async () => {
	// Reset ghostty request tracking
	ghosttyRequests.creates.length = 0;
	ghosttyRequests.statusbars.length = 0;
	ghosttyRequests.outputs.length = 0;

	const projectId = 'lifecycle-term';
	const rootDir = path.join(projectBase, projectId);
	await fs.mkdir(rootDir, { recursive: true });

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
			wrkqDisplayName: 'Lifecycle Project',
		}),
	});
	assert.equal(addProjectRes.status, 200);

	// Create a task for the terminal launch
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
				title: 'Lifecycle Test Task',
				description: 'Test terminal run lifecycle',
			}),
		},
	);
	assert.equal(createTaskRes.status, 201);
	const created = await createTaskRes.json();
	const task = created.task;

	// Launch terminal - this creates a run in 'launched' state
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
		}),
	});
	assert.equal(launchRes.status, 200);
	const launchJson = await launchRes.json();
	assert.equal(launchJson.success, true);
	const runId = launchJson.runId;
	assert.ok(runId, 'expected runId in response');

	// Check initial run status - should be 'launched'
	const initialRunRes = await fetch(`${baseUrl}/admin/runs/${runId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(initialRunRes.status, 200);
	const initialRun = await initialRunRes.json();
	assert.equal(initialRun.status, 'launched', 'run should start in launched state');
	assert.equal(initialRun.projectId, projectId);

	// Send a hook event with cp_run_id to activate the run
	// Use PreToolUse event which updates toolHistory
	const sessionIdForHooks = randomUUID();
	const toolUseId = randomUUID();
	const hookPayload = {
		meta: {
			hookRunId: randomUUID(),
			pid: process.pid,
			ts: Date.now(),
		},
		hook: {
			hook_event_name: 'PreToolUse',
			session_id: sessionIdForHooks,
			cwd: rootDir,
			cp_run_id: runId,
			tool_name: 'Bash',
			tool_use_id: toolUseId,
			tool_input: { command: 'echo hello' },
		},
	};

	const hookRes = await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify(hookPayload),
	});
	assert.equal(hookRes.status, 204);

	// Give a moment for the async event processing
	await delay(100);

	// Check run status - should now be 'running'
	const activatedRunRes = await fetch(`${baseUrl}/admin/runs/${runId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(activatedRunRes.status, 200);
	const activatedRun = await activatedRunRes.json();
	assert.equal(activatedRun.status, 'running', 'run should transition to running after first hook');

	// Verify tool history is captured
	assert.ok(activatedRun.toolHistory, 'should have tool history');
	assert.equal(activatedRun.toolHistory.length, 1, 'should have one tool in history');
	assert.equal(activatedRun.toolHistory[0].toolName, 'Bash', 'tool name should be Bash');

	// Send another hook event to verify continued tracking
	const secondToolUseId = randomUUID();
	const secondHookPayload = {
		meta: {
			hookRunId: randomUUID(),
			pid: process.pid,
			ts: Date.now(),
		},
		hook: {
			hook_event_name: 'PreToolUse',
			session_id: sessionIdForHooks,
			cwd: rootDir,
			cp_run_id: runId,
			tool_name: 'Read',
			tool_use_id: secondToolUseId,
			tool_input: { file_path: '/some/file.txt' },
		},
	};

	const secondHookRes = await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify(secondHookPayload),
	});
	assert.equal(secondHookRes.status, 204);

	await delay(50);

	// Verify second tool is in history
	const finalRunRes = await fetch(`${baseUrl}/admin/runs/${runId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(finalRunRes.status, 200);
	const finalRun = await finalRunRes.json();
	assert.equal(finalRun.toolHistory.length, 2, 'should have two tools in history');
	assert.equal(finalRun.toolHistory[1].toolName, 'Read', 'second tool should be Read');
});

test('terminal run wait endpoint: waits for launched run to complete', async () => {
	// Reset ghostty request tracking
	ghosttyRequests.creates.length = 0;
	ghosttyRequests.statusbars.length = 0;
	ghosttyRequests.outputs.length = 0;

	const projectId = 'wait-term';
	const rootDir = path.join(projectBase, projectId);
	await fs.mkdir(rootDir, { recursive: true });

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
			wrkqDisplayName: 'Wait Project',
		}),
	});
	assert.equal(addProjectRes.status, 200);

	// Create a task for the terminal launch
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
				title: 'Wait Test Task',
				description: 'Test terminal run wait endpoint',
			}),
		},
	);
	assert.equal(createTaskRes.status, 201);
	const created = await createTaskRes.json();
	const task = created.task;

	// Launch terminal - this creates a run in 'launched' state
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
		}),
	});
	assert.equal(launchRes.status, 200);
	const launchJson = await launchRes.json();
	assert.equal(launchJson.success, true);
	const runId = launchJson.runId;
	assert.ok(runId, 'expected runId in response');

	// Verify run starts in 'launched' state
	const initialRunRes = await fetch(`${baseUrl}/admin/runs/${runId}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(initialRunRes.status, 200);
	const initialRun = await initialRunRes.json();
	assert.equal(initialRun.status, 'launched', 'run should start in launched state');

	// Start waiting for run completion in parallel
	const waitPromise = fetch(`${baseUrl}/admin/runs/${runId}/wait?timeoutMs=10000`, {
		headers: { 'x-cp-token': token },
	});

	// Give the wait endpoint time to subscribe
	await delay(100);

	// Send hook to activate the run
	const sessionIdForHooks = randomUUID();
	await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			meta: { hookRunId: randomUUID(), pid: process.pid, ts: Date.now() },
			hook: {
				hook_event_name: 'PreToolUse',
				session_id: sessionIdForHooks,
				cwd: rootDir,
				cp_run_id: runId,
				tool_name: 'Bash',
				tool_use_id: randomUUID(),
				tool_input: { command: 'echo hello' },
			},
		}),
	});

	await delay(50);

	// Send Stop hook to complete the run with finalOutput
	const finalOutput = 'Task completed successfully with detailed output.';
	await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			meta: { hookRunId: randomUUID(), pid: process.pid, ts: Date.now() },
			hook: {
				hook_event_name: 'Stop',
				session_id: sessionIdForHooks,
				cwd: rootDir,
				cp_run_id: runId,
				last_response: finalOutput,
			},
		}),
	});

	// Wait should resolve with completion data
	const waitRes = await waitPromise;
	assert.equal(waitRes.status, 200);
	const waitBody = await waitRes.json();

	// Verify response includes expected fields
	assert.equal(waitBody.status, 'completed', 'wait should return completed status');
	assert.equal(typeof waitBody.completedAt, 'number', 'wait should return completedAt');
	assert.equal(waitBody.finalOutput, finalOutput, 'wait should return finalOutput');
	// sdkSessionId may or may not be present depending on backend
});

test('terminal run wait endpoint: returns immediately for already completed run', async () => {
	// Reset ghostty request tracking
	ghosttyRequests.creates.length = 0;
	ghosttyRequests.statusbars.length = 0;
	ghosttyRequests.outputs.length = 0;

	const projectId = 'wait-complete';
	const rootDir = path.join(projectBase, projectId);
	await fs.mkdir(rootDir, { recursive: true });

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
			wrkqDisplayName: 'Complete Project',
		}),
	});
	assert.equal(addProjectRes.status, 200);

	// Create a task
	const treeRes = await fetch(`${baseUrl}/admin/wrkq/${projectId}/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');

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
				title: 'Already Complete Task',
				description: 'Test immediate return for completed run',
			}),
		},
	);
	const created = await createTaskRes.json();
	const task = created.task;

	// Launch terminal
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
		}),
	});
	const launchJson = await launchRes.json();
	const runId = launchJson.runId;

	// Activate and complete the run before calling wait
	const sessionIdForHooks = randomUUID();
	await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			meta: { hookRunId: randomUUID(), pid: process.pid, ts: Date.now() },
			hook: {
				hook_event_name: 'PreToolUse',
				session_id: sessionIdForHooks,
				cwd: rootDir,
				cp_run_id: runId,
				tool_name: 'Bash',
				tool_use_id: randomUUID(),
				tool_input: { command: 'echo test' },
			},
		}),
	});

	await delay(50);

	const finalOutput = 'Pre-completed task output.';
	await fetch(`${baseUrl}/hooks/event`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			meta: { hookRunId: randomUUID(), pid: process.pid, ts: Date.now() },
			hook: {
				hook_event_name: 'Stop',
				session_id: sessionIdForHooks,
				cwd: rootDir,
				cp_run_id: runId,
				last_response: finalOutput,
			},
		}),
	});

	// Wait for run to be marked completed
	await delay(100);

	// Now call wait on already completed run - should return immediately
	const start = Date.now();
	const waitRes = await fetch(`${baseUrl}/admin/runs/${runId}/wait`, {
		headers: { 'x-cp-token': token },
	});
	const elapsed = Date.now() - start;

	assert.equal(waitRes.status, 200);
	const waitBody = await waitRes.json();
	assert.equal(waitBody.status, 'completed');
	assert.equal(typeof waitBody.completedAt, 'number');
	assert.ok(elapsed < 1000, `Should return immediately for completed run, took ${elapsed}ms`);
});

test('terminal run wait endpoint: times out for launched run that never completes', async () => {
	// Reset ghostty request tracking
	ghosttyRequests.creates.length = 0;

	const projectId = 'wait-timeout';
	const rootDir = path.join(projectBase, projectId);
	await fs.mkdir(rootDir, { recursive: true });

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
			wrkqDisplayName: 'Timeout Project',
		}),
	});
	assert.equal(addProjectRes.status, 200);

	// Create a task
	const treeRes = await fetch(`${baseUrl}/admin/wrkq/${projectId}/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');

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
				title: 'Timeout Task',
				description: 'Test wait timeout',
			}),
		},
	);
	const created = await createTaskRes.json();
	const task = created.task;

	// Launch terminal - creates run in 'launched' state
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
		}),
	});
	const launchJson = await launchRes.json();
	const runId = launchJson.runId;

	// Call wait with short timeout - run is in 'launched' state and will never complete
	const start = Date.now();
	const waitRes = await fetch(`${baseUrl}/admin/runs/${runId}/wait?timeoutMs=500`, {
		headers: { 'x-cp-token': token },
	});
	const elapsed = Date.now() - start;

	assert.equal(waitRes.status, 200);
	const waitBody = await waitRes.json();
	assert.equal(waitBody.status, 'timeout', 'should return timeout for non-completing run');
	assert.equal(waitBody.completedAt, undefined, 'timeout should not have completedAt');
	assert.ok(elapsed >= 500 && elapsed < 2000, `Should timeout around 500ms, took ${elapsed}ms`);
});
