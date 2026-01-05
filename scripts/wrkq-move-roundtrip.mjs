#!/usr/bin/env node
import process from 'node:process';

const DEFAULT_BASE_URL = 'http://127.0.0.1:18420';
const DEFAULT_SOURCE_PROJECT = 'dnd-friends';
const DEFAULT_DEST_PROJECT = 'agent-spaces';
const DEFAULT_ACTOR = 'move-repro';
const DEFAULT_CONTAINER_SLUG = 'inbox';

function parseArgs(argv) {
	const args = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--help' || arg === '-h') {
			args.help = true;
			continue;
		}
		if (!arg.startsWith('--')) {
			throw new Error(`Unexpected argument: ${arg}`);
		}
		const next = argv[i + 1];
		switch (arg) {
			case '--base-url':
				args.baseUrl = next;
				i += 1;
				break;
			case '--token':
				args.token = next;
				i += 1;
				break;
			case '--source':
				args.sourceProjectId = next;
				i += 1;
				break;
			case '--dest':
				args.destProjectId = next;
				i += 1;
				break;
			case '--actor':
				args.actorSlug = next;
				i += 1;
				break;
			case '--container':
				args.containerSlug = next;
				i += 1;
				break;
			default:
				throw new Error(`Unknown option: ${arg}`);
		}
	}
	return args;
}

function usage() {
	return [
		'wrkq move round-trip repro',
		'',
		'Usage:',
		'  node scripts/wrkq-move-roundtrip.mjs --token $CP_TOKEN',
		'',
		'Options:',
		'  --base-url   Control-plane base URL (default http://127.0.0.1:18420)',
		'  --token      REX token (or set CP_TOKEN)',
		'  --source     Source project id (default dnd-friends)',
		'  --dest       Destination project id (default agent-spaces)',
		'  --actor      Actor slug for WRKQ (default move-repro)',
		'  --container  Container slug to use (default inbox)',
	].join('\n');
}

function normalizeBaseUrl(url) {
	return url.replace(/\/+$/, '');
}

function slugify(value) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 120);
}

function findContainerBySlug(nodes, slug) {
	for (const node of nodes) {
		if (node.slug === slug) return node;
		if (node.children) {
			const found = findContainerBySlug(node.children, slug);
			if (found) return found;
		}
	}
	return null;
}

async function requestJson(baseUrl, path, { method = 'GET', headers, body, expect = [200] } = {}) {
	const url = `${baseUrl}${path}`;
	const res = await fetch(url, {
		method,
		headers,
		body: body ? JSON.stringify(body) : undefined,
	});
	const text = await res.text();
	let json = null;
	if (text) {
		try {
			json = JSON.parse(text);
		} catch {
			json = null;
		}
	}
	if (!expect.includes(res.status)) {
		const detail = json ?? text;
		const error = new Error(`Request failed ${res.status} ${res.statusText} (${method} ${path})`);
		error.status = res.status;
		error.detail = detail;
		throw error;
	}
	return { status: res.status, json, text };
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) {
		console.log(usage());
		return;
	}

	const baseUrl = normalizeBaseUrl(
		args.baseUrl || process.env.CP_URL || process.env.CP_BASE_URL || DEFAULT_BASE_URL,
	);
	const token = args.token || process.env.CP_TOKEN;
	const sourceProjectId = args.sourceProjectId || DEFAULT_SOURCE_PROJECT;
	const destProjectId = args.destProjectId || DEFAULT_DEST_PROJECT;
	const actorSlug = args.actorSlug || process.env.WRKQ_ACTOR || DEFAULT_ACTOR;
	const containerSlug = args.containerSlug || DEFAULT_CONTAINER_SLUG;

	if (!token) {
		console.error('Missing REX token. Pass --token or set CP_TOKEN.');
		process.exitCode = 1;
		return;
	}
	if (sourceProjectId === destProjectId) {
		console.error('Source and destination projects must be different.');
		process.exitCode = 1;
		return;
	}

	const runStamp = new Date().toISOString();
	const rand = Math.random().toString(36).slice(2, 8);
	const dateStamp = runStamp.slice(0, 10);
	const runId = `mr-${rand}-${dateStamp}`;
	const taskSlug = `move-repro-${runId}`;
	const title = `Move repro ${runStamp}`;

	const baseHeaders = {
		'x-cp-token': token,
		'content-type': 'application/json',
	};
	const actorHeaders = {
		...baseHeaders,
		'x-wrkq-actor': actorSlug,
	};

	const taskRefs = new Map();
	const rememberTask = (task, projectIdOverride) => {
		const projectId = projectIdOverride ?? task?.projectId;
		if (!task?.id || !projectId) return;
		const key = `${projectId}:${task.id}`;
		taskRefs.set(key, { projectId, taskId: task.id });
	};

	const logStep = (label, data) => {
		console.log(`\n${label}`);
		if (data) console.log(JSON.stringify(data, null, '\t'));
	};

	const cleanup = async () => {
		if (taskRefs.size === 0) return;
		console.log('\nCleanup:');
		for (const { projectId, taskId } of taskRefs.values()) {
			try {
				const res = await requestJson(baseUrl, `/admin/wrkq/${projectId}/tasks/${taskId}`, {
					method: 'DELETE',
					headers: actorHeaders,
					expect: [204, 404],
				});
				if (res.status === 204) {
					console.log(`- deleted ${projectId}:${taskId}`);
				} else {
					console.log(`- missing ${projectId}:${taskId}`);
				}
			} catch (err) {
				console.error(
					`- cleanup failed for ${projectId}:${taskId}`,
					err?.detail ?? err?.message ?? err,
				);
			}
		}
	};

	try {
		console.log(`Base URL: ${baseUrl}`);
		console.log(`Source: ${sourceProjectId} -> Dest: ${destProjectId}`);
		console.log(`Run ID: ${runId}`);

		try {
			await requestJson(baseUrl, '/admin/wrkq/actors', {
				method: 'POST',
				headers: baseHeaders,
				body: { slug: actorSlug, display_name: 'Move Repro', role: 'agent' },
				expect: [201, 409, 501],
			});
		} catch (err) {
			console.warn('Actor creation skipped:', err?.detail ?? err?.message ?? err);
		}

		const sourceTree = await requestJson(
			baseUrl,
			`/admin/wrkq/${sourceProjectId}/containers/tree`,
			{
				headers: baseHeaders,
			},
		);
		const destTree = await requestJson(baseUrl, `/admin/wrkq/${destProjectId}/containers/tree`, {
			headers: baseHeaders,
		});
		const sourceInbox = findContainerBySlug(sourceTree.json?.containers ?? [], containerSlug);
		const destInbox = findContainerBySlug(destTree.json?.containers ?? [], containerSlug);
		if (!sourceInbox || !destInbox) {
			throw new Error(`Missing "${containerSlug}" container in one or both projects`);
		}

		console.log('\nCreate task');
		const created = await requestJson(
			baseUrl,
			`/admin/wrkq/${sourceProjectId}/containers/${sourceInbox.id}/tasks`,
			{
				method: 'POST',
				headers: actorHeaders,
				body: {
					title,
					slug: taskSlug,
					description: `Move repro run ${runId}`,
					labels: ['move-repro', runId],
				},
				expect: [201],
			},
		);
		const sourceTask = created.json?.task;
		if (!sourceTask?.id) throw new Error('Task creation failed');
		rememberTask(sourceTask, sourceProjectId);
		logStep('Created task', sourceTask);

		console.log('\nMove A -> B');
		const move1 = await requestJson(
			baseUrl,
			`/admin/wrkq/tasks/${sourceProjectId}:${sourceTask.id}/move`,
			{
				method: 'POST',
				headers: actorHeaders,
				body: {
					toProjectId: destProjectId,
					toContainerPath: destInbox.path,
					preserveAssignee: false,
				},
				expect: [200],
			},
		);
		rememberTask(move1.json?.source, sourceProjectId);
		rememberTask(move1.json?.destination, destProjectId);
		logStep('Move A -> B', move1.json);

		console.log('\nMove B -> A');
		const move2 = await requestJson(
			baseUrl,
			`/admin/wrkq/tasks/${destProjectId}:${move1.json.destination.id}/move`,
			{
				method: 'POST',
				headers: actorHeaders,
				body: {
					toProjectId: sourceProjectId,
					toContainerPath: sourceInbox.path,
					preserveAssignee: false,
				},
				expect: [200],
			},
		);
		rememberTask(move2.json?.source, destProjectId);
		rememberTask(move2.json?.destination, sourceProjectId);
		logStep('Move B -> A', move2.json);

		console.log('\nMove A -> B (again)');
		const move3 = await requestJson(
			baseUrl,
			`/admin/wrkq/tasks/${sourceProjectId}:${move2.json.destination.id}/move`,
			{
				method: 'POST',
				headers: actorHeaders,
				body: {
					toProjectId: destProjectId,
					toContainerPath: destInbox.path,
					preserveAssignee: false,
				},
				expect: [200],
			},
		);
		rememberTask(move3.json?.source, sourceProjectId);
		rememberTask(move3.json?.destination, destProjectId);
		logStep('Move A -> B (again)', move3.json);

		console.log('\nRepro completed without error.');
	} catch (err) {
		console.error('\nRepro failed.');
		if (err?.status) {
			console.error(`HTTP ${err.status}`);
		}
		if (err?.detail) {
			console.error('Details:', JSON.stringify(err.detail, null, '\t'));
		} else {
			console.error(err?.message ?? err);
		}
		process.exitCode = 1;
	} finally {
		await cleanup();
	}
}

await main();
