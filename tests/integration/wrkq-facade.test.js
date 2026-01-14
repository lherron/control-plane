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
	const mergedEnv = { ...(env ?? {}) };
	if (!Object.prototype.hasOwnProperty.call(mergedEnv, 'WRKQ_ACTOR')) {
		mergedEnv.WRKQ_ACTOR = 'itest-agent';
	}
	if (!Object.prototype.hasOwnProperty.call(mergedEnv, 'WRKQ_ACTOR_ID')) {
		mergedEnv.WRKQ_ACTOR_ID = 'itest-agent';
	}
	const child = spawn('wrkq', args, {
		env: { ...mergedEnv, WRKQ_PROJECT_ROOT: '' },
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
	const addActor = await runWrkqAdm(
		['actors', 'add', 'itest-agent', '--role', 'agent', '--db', canonicalDbPath],
		process.env,
	);
	assert.equal(addActor.code, 0, addActor.stderr);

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
	const sameDb = src.dbPath === dest.dbPath;
	assert.equal(moved.source.state, sameDb ? 'open' : 'deleted');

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

test('task detail includes blocked_by array for incomplete blocking tasks', async () => {
	const proj = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-blocked',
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

	await addProject('wrkq-blocked', proj.rootDir, proj.dbPath);

	// Get inbox container
	const treeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-blocked/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected inbox container');

	// Create blocker task
	const blockerRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-blocked/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Blocker Task',
				description: 'This task blocks another',
			}),
		},
	);
	assert.equal(blockerRes.status, 201);
	const blockerJson = await blockerRes.json();
	const blockerTask = blockerJson.task;

	// Create blocked task
	const blockedRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-blocked/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Blocked Task',
				description: 'This task is blocked by another',
			}),
		},
	);
	assert.equal(blockedRes.status, 201);
	const blockedJson = await blockedRes.json();
	const blockedTask = blockedJson.task;

	// Create blocking relation: blocker blocks blocked
	const relationRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-blocked/tasks/${blockerTask.id}/relations`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				to_task_uuid: blockedTask.uuid,
				kind: 'blocks',
			}),
		},
	);
	assert.equal(relationRes.status, 201);

	// Fetch blocked task detail - should have blocker in blocked_by
	const detailRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-blocked/tasks/${blockedTask.id}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(detailRes.status, 200);
	const detailJson = await detailRes.json();

	assert.ok(Array.isArray(detailJson.task.blocked_by), 'blocked_by should be an array');
	assert.equal(detailJson.task.blocked_by.length, 1, 'should have one blocker');
	assert.equal(detailJson.task.blocked_by[0].id, blockerTask.id);
	assert.equal(detailJson.task.blocked_by[0].title, 'Blocker Task');
	assert.ok(detailJson.task.blocked_by[0].state, 'blocker should have state');

	// Complete the blocker task
	const completeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-blocked/tasks/${blockerTask.id}`, {
		method: 'PATCH',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({ state: 'completed' }),
	});
	assert.equal(completeRes.status, 200);

	// Fetch blocked task detail again - blocked_by should now be empty
	const detailRes2 = await fetch(`${baseUrl}/admin/wrkq/wrkq-blocked/tasks/${blockedTask.id}`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(detailRes2.status, 200);
	const detailJson2 = await detailRes2.json();

	assert.ok(Array.isArray(detailJson2.task.blocked_by), 'blocked_by should still be an array');
	assert.equal(
		detailJson2.task.blocked_by.length,
		0,
		'blocked_by should be empty when blocker is completed',
	);
});

test('task list endpoint includes blocked_by array for blocked tasks', async () => {
	const proj = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-list-blocked',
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

	await addProject('wrkq-list-blocked', proj.rootDir, proj.dbPath);

	// Get inbox container
	const treeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-list-blocked/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected inbox container');

	// Create blocker task
	const blockerRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-list-blocked/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'List Blocker Task',
				description: 'This task blocks another',
			}),
		},
	);
	assert.equal(blockerRes.status, 201);
	const blockerJson = await blockerRes.json();
	const blockerTask = blockerJson.task;

	// Create blocked task
	const blockedRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-list-blocked/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'List Blocked Task',
				description: 'This task is blocked by another',
			}),
		},
	);
	assert.equal(blockedRes.status, 201);
	const blockedJson = await blockedRes.json();
	const blockedTask = blockedJson.task;

	// Create blocking relation: blocker blocks blocked
	const relationRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-list-blocked/tasks/${blockerTask.id}/relations`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				to_task_uuid: blockedTask.uuid,
				kind: 'blocks',
			}),
		},
	);
	assert.equal(relationRes.status, 201);

	// Fetch task list - blocked task should have blocked_by populated
	const listRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-list-blocked/tasks?source=live`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(listRes.status, 200);
	const listJson = await listRes.json();

	// Find the blocked task in the list
	const blockedInList = listJson.tasks.find((t) => t.id === blockedTask.id);
	assert.ok(blockedInList, 'blocked task should be in list');
	assert.ok(Array.isArray(blockedInList.blocked_by), 'blocked_by should be an array');
	assert.equal(blockedInList.blocked_by.length, 1, 'should have one blocker');
	assert.equal(blockedInList.blocked_by[0].id, blockerTask.id);
	assert.equal(blockedInList.blocked_by[0].title, 'List Blocker Task');
	assert.ok(blockedInList.blocked_by[0].state, 'blocker should have state');

	// Find the blocker task in the list - it should have empty blocked_by
	const blockerInList = listJson.tasks.find((t) => t.id === blockerTask.id);
	assert.ok(blockerInList, 'blocker task should be in list');
	assert.ok(Array.isArray(blockerInList.blocked_by), 'blocked_by should be an array');
	assert.equal(blockerInList.blocked_by.length, 0, 'blocker should have no blockers');

	// Complete the blocker task
	const completeRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-list-blocked/tasks/${blockerTask.id}`,
		{
			method: 'PATCH',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ state: 'completed' }),
		},
	);
	assert.equal(completeRes.status, 200);

	// Fetch task list again - blocked_by should now be empty for blocked task
	const listRes2 = await fetch(`${baseUrl}/admin/wrkq/wrkq-list-blocked/tasks?source=live`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(listRes2.status, 200);
	const listJson2 = await listRes2.json();

	const blockedInList2 = listJson2.tasks.find((t) => t.id === blockedTask.id);
	assert.ok(blockedInList2, 'blocked task should still be in list');
	assert.ok(Array.isArray(blockedInList2.blocked_by), 'blocked_by should still be an array');
	assert.equal(
		blockedInList2.blocked_by.length,
		0,
		'blocked_by should be empty when blocker is completed',
	);
});

test('container batch triage endpoint partitions tasks by eligibility', async () => {
	const proj = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-batch-triage',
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

	await addProject('wrkq-batch-triage', proj.rootDir, proj.dbPath);

	// Get inbox container
	const treeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-batch-triage/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected inbox container');

	// Create an open task (eligible for triage)
	const openTaskRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-triage/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Open Task',
				description: 'This task is open and eligible',
				state: 'open',
			}),
		},
	);
	assert.equal(openTaskRes.status, 201);
	const openTaskJson = await openTaskRes.json();
	const openTask = openTaskJson.task;

	// Create a completed task (not eligible)
	const completedTaskRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-triage/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Completed Task',
				description: 'This task is completed',
				state: 'completed',
			}),
		},
	);
	assert.equal(completedTaskRes.status, 201);
	const completedTaskJson = await completedTaskRes.json();
	const completedTask = completedTaskJson.task;

	// Create a blocker task
	const blockerTaskRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-triage/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Blocker Task',
				description: 'This task blocks another',
				state: 'open',
			}),
		},
	);
	assert.equal(blockerTaskRes.status, 201);
	const blockerTaskJson = await blockerTaskRes.json();
	const blockerTask = blockerTaskJson.task;

	// Create a blocked task
	const blockedTaskRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-triage/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Blocked Task',
				description: 'This task is blocked',
				state: 'open',
			}),
		},
	);
	assert.equal(blockedTaskRes.status, 201);
	const blockedTaskJson = await blockedTaskRes.json();
	const blockedTask = blockedTaskJson.task;

	// Create blocking relation: blocker blocks blockedTask
	const relationRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-triage/tasks/${blockerTask.id}/relations`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				to_task_uuid: blockedTask.uuid,
				kind: 'blocks',
			}),
		},
	);
	assert.equal(relationRes.status, 201);

	// Call batch triage with dryRun to test partitioning without starting runs
	const triageRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-triage/containers/${inbox.id}/triage`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ dryRun: true }),
		},
	);
	assert.equal(triageRes.status, 200);
	const triageJson = await triageRes.json();

	// Check response shape
	assert.ok(Array.isArray(triageJson.started), 'started should be array');
	assert.ok(Array.isArray(triageJson.skipped), 'skipped should be array');
	assert.ok(Array.isArray(triageJson.blocked), 'blocked should be array');

	// Check that open unblocked tasks are in started
	// Note: openTask and blockerTask are both open and unblocked
	const startedIds = triageJson.started.map((item) => item.taskId);
	assert.ok(startedIds.includes(openTask.id), 'open task should be in started');
	assert.ok(startedIds.includes(blockerTask.id), 'blocker task should be in started');

	// Check that completed task is in skipped
	const skippedIds = triageJson.skipped.map((item) => item.taskId);
	assert.ok(skippedIds.includes(completedTask.id), 'completed task should be in skipped');

	// Check that blocked task is in blocked array
	const blockedIds = triageJson.blocked.map((item) => item.taskId);
	assert.ok(blockedIds.includes(blockedTask.id), 'blocked task should be in blocked');

	// Check that blocked item has blockedBy array
	const blockedItem = triageJson.blocked.find((item) => item.taskId === blockedTask.id);
	assert.ok(blockedItem, 'blocked item should exist');
	assert.ok(Array.isArray(blockedItem.blockedBy), 'blockedBy should be array');
	assert.ok(blockedItem.blockedBy.includes(blockerTask.id), 'blockedBy should include blocker id');

	// In dry run mode, started items should have placeholder values
	const startedItem = triageJson.started.find((item) => item.taskId === openTask.id);
	assert.ok(startedItem, 'started item should exist');
	assert.equal(startedItem.runId, 'dry-run', 'dry run should have placeholder runId');
	assert.equal(startedItem.sessionId, 'dry-run', 'dry run should have placeholder sessionId');
});

test('container batch triage returns 404 for non-existent container', async () => {
	// Use existing project from previous test
	const triageRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-triage/containers/non-existent-container/triage`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({}),
		},
	);
	assert.equal(triageRes.status, 404);
});

test('container batch triage handles empty container', async () => {
	const proj = await createProject({
		baseDir: projectBase,
		projectId: 'wrkq-batch-empty',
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

	await addProject('wrkq-batch-empty', proj.rootDir, proj.dbPath);

	// Get inbox container (will be empty since we just created the project)
	const treeRes = await fetch(`${baseUrl}/admin/wrkq/wrkq-batch-empty/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected inbox container');

	// Call batch triage on empty container
	const triageRes = await fetch(
		`${baseUrl}/admin/wrkq/wrkq-batch-empty/containers/${inbox.id}/triage`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ dryRun: true }),
		},
	);
	assert.equal(triageRes.status, 200);
	const triageJson = await triageRes.json();

	// All arrays should be empty
	assert.equal(triageJson.started.length, 0, 'started should be empty');
	assert.equal(triageJson.skipped.length, 0, 'skipped should be empty');
	assert.equal(triageJson.blocked.length, 0, 'blocked should be empty');
});
