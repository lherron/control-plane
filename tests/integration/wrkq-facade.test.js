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

async function runWrkq(args, env) {
	const child = spawn('wrkq', args, {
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

async function createProject({ baseDir, projectId, dbPath }) {
	const rootDir = path.join(baseDir, projectId);
	await fs.mkdir(rootDir, { recursive: true });
	const mkdir = await runWrkq(['mkdir', '-p', `${projectId}/inbox`, '--db', dbPath], process.env);
	assert.equal(mkdir.code, 0, mkdir.stderr);
	return { rootDir, dbPath };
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

let cpProc;
let baseUrl;
let token;
let stateDir;
let projectBase;
let canonicalDbPath;
let wrkqCwd;

before(async () => {
	token = `itest-${randomUUID()}`;
	const port = await getFreePort();
	baseUrl = `http://127.0.0.1:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-wrkq-itest-'));
	wrkqCwd = stateDir;
	projectBase = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-wrkq-projects-'));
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
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (projectBase) await fs.rm(projectBase, { recursive: true, force: true });
});

test('wrkq facade supports actor directory + cross-project copy/move', async () => {
	const src = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-src',
		dbPath: canonicalDbPath,
	});
	const dest = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-dest',
		dbPath: canonicalDbPath,
	});

	const addProject = async (projectId, rootDir, dbPath) => {
		const res = await fetch(`${baseUrl}/admin/projects`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId,
				rootDir,
				wrkqDbPath: dbPath,
				wrkqEnabled: true,
				wrkqDisplayName: projectId,
			}),
		});
		assert.equal(res.status, 200);
	};

	await addProject('wrkq-src', src.rootDir, src.dbPath);
	await addProject('wrkq-dest', dest.rootDir, dest.dbPath);

	const actorRes = await fetch(`${baseUrl}/admin/wrkq/actors`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({ slug: 'test-agent', display_name: 'Test Agent', role: 'agent' }),
	});
	assert.equal(actorRes.status, 201);

	const listActors = await fetch(`${baseUrl}/admin/wrkq/actors`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(listActors.status, 200);
	const actorJson = await listActors.json();
	assert.equal(Array.isArray(actorJson.actors), true);
	assert.equal(
		actorJson.actors.some((actor) => actor.slug === 'test-agent'),
		true,
	);

	const treeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-src/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected inbox container');
	const destTreeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-dest/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(destTreeRes.status, 200);
	const destTreeJson = await destTreeRes.json();
	const destInbox = findContainer(destTreeJson.containers, 'inbox');
	assert.ok(destInbox, 'expected dest inbox container');

	const createTaskRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-src/containers/${inbox.id}/tasks`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
			'x-wrkq-actor': 'test-agent',
		},
		body: JSON.stringify({
			title: 'Move me',
			description: 'Cross project move test',
			labels: ['copier'],
		}),
	});
	assert.equal(createTaskRes.status, 201);
	const created = await createTaskRes.json();
	const sourceTask = created.task;

	const commentRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-src/tasks/${sourceTask.id}/comments`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
			'x-wrkq-actor': 'test-agent',
		},
		body: JSON.stringify({ body: 'Copy me too' }),
	});
	assert.equal(commentRes.status, 201);

	const watchRes = await runWrkq(
		['watch', '--ndjson', '--since', '0', '--follow=false', '--db', src.dbPath],
		process.env,
	);
	assert.equal(watchRes.code, 0);
	const watchEvents = watchRes.stdout
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.startsWith('{'))
		.map((line) => JSON.parse(line));
	assert.equal(
		watchEvents.some(
			(event) => event.event_type === 'task.created' && event.resource_id === sourceTask.id,
		),
		true,
	);

	const copyRes = await fetch(`${baseUrl}/admin/wrkq/tasks/wrkq-src:${sourceTask.id}/copy`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
			'x-wrkq-actor': 'test-agent',
		},
		body: JSON.stringify({
			toProjectId: 'wrkq-dest',
			toContainerPath: 'inbox',
			preserveAssignee: false,
		}),
	});
	assert.equal(copyRes.status, 200);
	const copied = await copyRes.json();
	assert.equal(copied.destination.project.id, destInbox.id);

	const destCommentsRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-dest/tasks/${copied.destination.id}/comments`,
		{ headers: { 'x-cp-token': token } },
	);
	assert.equal(destCommentsRes.status, 200);
	const destCommentsJson = await destCommentsRes.json();
	assert.equal(destCommentsJson.comments.length >= 1, true);

	const actorList = await runWrkqAdm(['actors', 'ls', '--json', '--db', dest.dbPath], process.env);
	assert.equal(actorList.code, 0);
	const actorRows = JSON.parse(actorList.stdout);
	assert.equal(
		actorRows.some((actor) => actor.slug === 'test-agent'),
		true,
	);

	const updateReq = fetch(`${baseUrl}/admin/wrkq/wrkq-src/tasks/${sourceTask.id}`, {
		method: 'PATCH',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
			'x-wrkq-actor': 'test-agent',
		},
		body: JSON.stringify({ title: 'Move me (updated)' }),
	});
	const cliCreate = runWrkq(
		['touch', 'wrkq-src/inbox/cli-task', '-t', 'CLI task', '--db', src.dbPath],
		process.env,
	);
	const [updateRes, cliResult] = await Promise.all([updateReq, cliCreate]);
	assert.equal(updateRes.status, 200);
	assert.equal(cliResult.code, 0, cliResult.stderr);

	const listLive = await fetch(`${baseUrl}/admin/wrkq/wrkq-src/tasks?source=live`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(listLive.status, 200);
	const listLiveJson = await listLive.json();
	assert.equal(
		listLiveJson.tasks.some((task) => task.slug === 'cli-task'),
		true,
	);

	const moveRes = await fetch(`${baseUrl}/admin/wrkq/tasks/wrkq-src:${sourceTask.id}/move`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
			'x-wrkq-actor': 'test-agent',
		},
		body: JSON.stringify({
			toProjectId: 'wrkq-dest',
			toContainerPath: 'inbox',
			preserveAssignee: false,
		}),
	});
	assert.equal(moveRes.status, 200);
	const moved = await moveRes.json();
	assert.equal(moved.source.state, 'deleted');

	await delay(200);
	const indexRes = await fetch(`${baseUrl}/admin/wrkq/tasks`, { headers: { 'x-cp-token': token } });
	assert.equal(indexRes.status, 200);
	const indexJson = await indexRes.json();
	assert.equal(indexJson.tasks.length >= 1, true);

	const inboxLive = await fetch(`${baseUrl}/admin/wrkq/inbox?source=live`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(inboxLive.status, 200);
	const inboxJson = await inboxLive.json();
	const inboxProjects = new Set(inboxJson.tasks.map((task) => task.projectId));
	assert.equal(inboxProjects.has('wrkq-src'), true);
	assert.equal(inboxProjects.has('wrkq-dest'), true);

	const metricsRes = await fetch(`${baseUrl}/admin/wrkq/metrics`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(metricsRes.status, 200);
	const metricsJson = await metricsRes.json();
	assert.equal(typeof metricsJson.cli.totalCalls, 'number');
});

test('wrkq cross-project move round-trip restores slug without conflict', async () => {
	const src = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-rt-src',
		dbPath: canonicalDbPath,
	});
	const dest = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-rt-dest',
		dbPath: canonicalDbPath,
	});

	const addProject = async (projectId, rootDir, dbPath) => {
		const res = await fetch(`${baseUrl}/admin/projects`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				projectId,
				rootDir,
				wrkqDbPath: dbPath,
				wrkqEnabled: true,
				wrkqDisplayName: projectId,
			}),
		});
		assert.equal(res.status, 200);
	};

	await addProject('wrkq-rt-src', src.rootDir, src.dbPath);
	await addProject('wrkq-rt-dest', dest.rootDir, dest.dbPath);

	await fetch(`${baseUrl}/admin/wrkq/actors`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({ slug: 'rt-agent', display_name: 'Round Trip Agent', role: 'agent' }),
	});

	const srcTreeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-rt-src/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(srcTreeRes.status, 200);
	const srcTreeJson = await srcTreeRes.json();
	const srcInbox = findContainer(srcTreeJson.containers, 'inbox');
	assert.ok(srcInbox, 'expected src inbox');

	const destTreeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-rt-dest/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(destTreeRes.status, 200);
	const destTreeJson = await destTreeRes.json();
	const destInbox = findContainer(destTreeJson.containers, 'inbox');
	assert.ok(destInbox, 'expected dest inbox');

	const slug = `roundtrip-${randomUUID().slice(0, 8)}`;
	const createRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-rt-src/containers/${srcInbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'rt-agent',
			},
			body: JSON.stringify({
				title: `Roundtrip ${slug}`,
				slug,
				description: 'Round-trip move test',
			}),
		},
	);
	assert.equal(createRes.status, 201);
	const created = await createRes.json();
	const sourceTask = created.task;

	const move1 = await fetch(`${baseUrl}/admin/wrkq/tasks/wrkq-rt-src:${sourceTask.id}/move`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
			'x-wrkq-actor': 'rt-agent',
		},
		body: JSON.stringify({
			toProjectId: 'wrkq-rt-dest',
			toContainerPath: destInbox.path,
			preserveAssignee: false,
		}),
	});
	assert.equal(move1.status, 200);
	const move1Json = await move1.json();
	assert.equal(move1Json.destination.slug, slug);
	assert.equal(move1Json.destination.uuid, sourceTask.uuid);

	const move2 = await fetch(
		`${baseUrl}/admin/wrkq/tasks/wrkq-rt-dest:${move1Json.destination.id}/move`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'rt-agent',
			},
			body: JSON.stringify({
				toProjectId: 'wrkq-rt-src',
				toContainerPath: srcInbox.path,
				preserveAssignee: false,
			}),
		},
	);
	assert.equal(move2.status, 200);
	const move2Json = await move2.json();
	assert.equal(move2Json.destination.slug, slug);
	assert.equal(move2Json.destination.uuid, sourceTask.uuid);

	const move3 = await fetch(
		`${baseUrl}/admin/wrkq/tasks/wrkq-rt-src:${move2Json.destination.id}/move`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'rt-agent',
			},
			body: JSON.stringify({
				toProjectId: 'wrkq-rt-dest',
				toContainerPath: destInbox.path,
				preserveAssignee: false,
			}),
		},
	);
	assert.equal(move3.status, 200);
	const move3Json = await move3.json();
	assert.equal(move3Json.destination.slug, slug);
	assert.equal(move3Json.destination.uuid, sourceTask.uuid);
});
