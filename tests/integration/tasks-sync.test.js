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

async function runCommand(bin, args, env, cwd) {
	const child = spawn(bin, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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

async function runWrkqAdm(args, env) {
	const cleanEnv = { ...env, WRKQ_PROJECT_ROOT: '' };
	return await runCommand('wrkqadm', args, cleanEnv, wrkqCwd);
}

async function runWrkq(args, env) {
	const cleanEnv = { ...env };
	if (!Object.prototype.hasOwnProperty.call(cleanEnv, 'WRKQ_ACTOR')) {
		cleanEnv.WRKQ_ACTOR = 'itest-agent';
	}
	if (!Object.prototype.hasOwnProperty.call(cleanEnv, 'WRKQ_ACTOR_ID')) {
		cleanEnv.WRKQ_ACTOR_ID = 'itest-agent';
	}
	cleanEnv.WRKQ_PROJECT_ROOT = '';
	return await runCommand('wrkq', args, cleanEnv, wrkqCwd);
}

async function runTar(args, env) {
	return await runCommand('tar', args, env);
}

async function createProject({ baseDir, projectId, dbPath }) {
	const rootDir = path.join(baseDir, projectId);
	await fs.mkdir(rootDir, { recursive: true });
	const mkdir = await runWrkq(['mkdir', '-p', `${projectId}/inbox`, '--db', dbPath], process.env);
	assert.equal(mkdir.code, 0, mkdir.stderr);
	return { rootDir };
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
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-tasks-itest-'));
	wrkqCwd = stateDir;
	projectBase = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-tasks-projects-'));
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

test('admin/tasks exposes project-scoped tasks and cross-project list', async () => {
	const addProject = async (projectId, rootDir) => {
		const res = await fetch(`${baseUrl}/admin/projects`, {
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
				wrkqDisplayName: projectId,
			}),
		});
		assert.equal(res.status, 200);
	};

	const alpha = await createProject({
		baseDir: projectBase,
		projectId: 'tasks-alpha',
		dbPath: canonicalDbPath,
	});
	const beta = await createProject({
		baseDir: projectBase,
		projectId: 'tasks-beta',
		dbPath: canonicalDbPath,
	});

	await addProject('tasks-alpha', alpha.rootDir);
	await addProject('tasks-beta', beta.rootDir);

	const projectsRes = await fetch(`${baseUrl}/admin/tasks/projects`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(projectsRes.status, 200);
	const projectsJson = await projectsRes.json();
	const projectIds = new Set(projectsJson.projects.map((project) => project.id));
	assert.equal(projectIds.has('tasks-alpha'), true);
	assert.equal(projectIds.has('tasks-beta'), true);
	const alphaProject = projectsJson.projects.find((project) => project.id === 'tasks-alpha');
	assert.equal(alphaProject.path, 'tasks-alpha');

	const alphaTree = await fetch(`${baseUrl}/admin/tasks/tasks-alpha/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(alphaTree.status, 200);
	const alphaTreeJson = await alphaTree.json();
	const alphaInbox = findContainer(alphaTreeJson.containers, 'inbox');
	assert.ok(alphaInbox, 'expected alpha inbox');

	const betaTree = await fetch(`${baseUrl}/admin/tasks/tasks-beta/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(betaTree.status, 200);
	const betaTreeJson = await betaTree.json();
	const betaInbox = findContainer(betaTreeJson.containers, 'inbox');
	assert.ok(betaInbox, 'expected beta inbox');

	const createAlpha = await fetch(
		`${baseUrl}/admin/tasks/tasks-alpha/containers/${alphaInbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'alpha-agent',
			},
			body: JSON.stringify({ title: 'Alpha task', description: 'Alpha test task' }),
		},
	);
	assert.equal(createAlpha.status, 201);
	const alphaTask = (await createAlpha.json()).task;
	assert.equal(alphaTask.path.startsWith('inbox/'), true);
	assert.equal(alphaTask.path.includes('tasks-alpha/'), false);
	assert.equal(alphaTask.project.path.includes('tasks-alpha'), false);

	const createAlphaRoot = await fetch(
		`${baseUrl}/admin/tasks/tasks-alpha/containers/${alphaProject.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'alpha-agent',
			},
			body: JSON.stringify({ title: 'Alpha root task', description: 'Alpha root task' }),
		},
	);
	assert.equal(createAlphaRoot.status, 201);
	const alphaRootTask = (await createAlphaRoot.json()).task;
	assert.equal(alphaRootTask.path.includes('tasks-alpha/'), false);
	assert.equal(alphaRootTask.project.path, '');

	const createBeta = await fetch(
		`${baseUrl}/admin/tasks/tasks-beta/containers/${betaInbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'beta-agent',
			},
			body: JSON.stringify({ title: 'Beta task', description: 'Beta test task' }),
		},
	);
	assert.equal(createBeta.status, 201);
	const betaTask = (await createBeta.json()).task;
	assert.equal(betaTask.path.startsWith('inbox/'), true);
	assert.equal(betaTask.path.includes('tasks-beta/'), false);
	assert.equal(betaTask.project.path.includes('tasks-beta'), false);

	const alphaList = await fetch(`${baseUrl}/admin/tasks/tasks-alpha/tasks?filter=all`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(alphaList.status, 200);
	const alphaListJson = await alphaList.json();
	assert.equal(
		alphaListJson.tasks.some((task) => task.slug === alphaTask.slug),
		true,
	);
	assert.equal(
		alphaListJson.tasks.some((task) => task.slug === betaTask.slug),
		false,
	);

	const crossList = await fetch(`${baseUrl}/admin/tasks/tasks?filter=all`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(crossList.status, 200);
	const crossListJson = await crossList.json();
	const crossProjects = new Set(crossListJson.tasks.map((task) => task.projectId));
	assert.equal(crossProjects.has('tasks-alpha'), true);
	assert.equal(crossProjects.has('tasks-beta'), true);
});

test('admin/tasks auto-creates project root containers when missing', async () => {
	const projectId = 'tasks-empty';
	const rootDir = path.join(projectBase, projectId);
	await fs.mkdir(rootDir, { recursive: true });
	const res = await fetch(`${baseUrl}/admin/projects`, {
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
			wrkqDisplayName: projectId,
		}),
	});
	assert.equal(res.status, 200);

	const treeRes = await fetch(`${baseUrl}/admin/tasks/${projectId}/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected auto-created inbox container');
});

test('admin/tasks sync export/import handles bundles', async () => {
	const projectId = `sync-${randomUUID().slice(0, 8)}`;
	const project = await createProject({
		baseDir: projectBase,
		projectId,
		dbPath: canonicalDbPath,
	});

	const addProjectRes = await fetch(`${baseUrl}/admin/projects`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			projectId,
			rootDir: project.rootDir,
			wrkqDbPath: canonicalDbPath,
			wrkqEnabled: true,
			wrkqDisplayName: projectId,
		}),
	});
	assert.equal(addProjectRes.status, 200);

	const treeRes = await fetch(`${baseUrl}/admin/tasks/${projectId}/containers/tree`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(treeRes.status, 200);
	const treeJson = await treeRes.json();
	const inbox = findContainer(treeJson.containers, 'inbox');
	assert.ok(inbox, 'expected sync inbox');

	const createRes = await fetch(
		`${baseUrl}/admin/tasks/${projectId}/containers/${inbox.id}/tasks`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'x-wrkq-actor': 'sync-agent',
			},
			body: JSON.stringify({ title: 'Sync seed task' }),
		},
	);
	assert.equal(createRes.status, 201);

	const exportRes = await fetch(`${baseUrl}/admin/tasks/sync/export`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({
			projectId,
			scope: 'project',
			includeAttachments: false,
			includeEvents: false,
			includeRefs: false,
		}),
	});
	assert.equal(exportRes.status, 200);
	const exportBuffer = Buffer.from(await exportRes.arrayBuffer());

	const exportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-sync-export-'));
	const exportArchive = path.join(exportDir, 'export.tar.gz');
	await fs.writeFile(exportArchive, exportBuffer);
	const exportList = await runTar(['-tzf', exportArchive], process.env);
	assert.equal(exportList.code, 0, exportList.stderr);
	const exportEntries = exportList.stdout
		.split('\n')
		.map((entry) => entry.trim())
		.filter(Boolean)
		.map((entry) => entry.replace(/^\.\/?/, ''));
	assert.equal(exportEntries.includes('manifest.json'), true);
	assert.equal(exportEntries.includes('wrkq.db'), true);
	assert.equal(
		exportEntries.some((entry) => entry.startsWith('bundle/')),
		true,
	);

	const offlineDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-sync-offline-'));
	const offlineDb = path.join(offlineDir, 'wrkq.db');
	const offlineInit = await runWrkqAdm(['init', '--db', offlineDb], process.env);
	assert.equal(offlineInit.code, 0, offlineInit.stderr);
	const offlineActor = await runWrkqAdm(
		['actors', 'add', 'itest-agent', '--role', 'agent', '--db', offlineDb],
		process.env,
	);
	assert.equal(offlineActor.code, 0, offlineActor.stderr);
	const offlineMkdir = await runWrkq(
		['mkdir', '-p', `${projectId}/inbox`, '--db', offlineDb],
		process.env,
	);
	assert.equal(offlineMkdir.code, 0, offlineMkdir.stderr);

	const offlineSlug = `offline-${randomUUID().slice(0, 6)}`;
	const offlineTouch = await runWrkq(
		['touch', `${projectId}/inbox/${offlineSlug}`, '-t', 'Offline task', '--db', offlineDb],
		process.env,
	);
	assert.equal(offlineTouch.code, 0, offlineTouch.stderr);

	const bundleDir = path.join(offlineDir, 'bundle');
	await fs.mkdir(bundleDir, { recursive: true });
	const bundleCreate = await runWrkq(
		[
			'bundle',
			'create',
			'--out',
			bundleDir,
			'--project',
			projectId,
			'--no-events',
			'--db',
			offlineDb,
		],
		process.env,
	);
	assert.equal(bundleCreate.code, 0, bundleCreate.stderr);

	const importRoot = path.join(offlineDir, 'import');
	await fs.mkdir(importRoot, { recursive: true });
	await fs.cp(bundleDir, path.join(importRoot, 'bundle'), { recursive: true });
	const importArchive = path.join(offlineDir, 'bundle.tar.gz');
	const importTar = await runTar(['-czf', importArchive, '-C', importRoot, '.'], process.env);
	assert.equal(importTar.code, 0, importTar.stderr);

	const importRes = await fetch(`${baseUrl}/admin/tasks/sync/import`, {
		method: 'POST',
		headers: {
			'content-type': 'application/gzip',
			'x-cp-token': token,
		},
		body: await fs.readFile(importArchive),
	});
	assert.equal(importRes.status, 200);
	const importJson = await importRes.json();
	assert.equal(typeof importJson.applied, 'number');
	assert.equal(importJson.applied >= 1, true);

	const listRes = await fetch(`${baseUrl}/admin/tasks/${projectId}/tasks?filter=all`, {
		headers: { 'x-cp-token': token },
	});
	assert.equal(listRes.status, 200);
	const listJson = await listRes.json();
	assert.equal(
		listJson.tasks.some((task) => task.slug === offlineSlug),
		true,
	);

	await fs.rm(exportDir, { recursive: true, force: true });
	await fs.rm(offlineDir, { recursive: true, force: true });
});
