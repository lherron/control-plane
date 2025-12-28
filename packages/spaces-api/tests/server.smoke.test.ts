import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import type { SpacesApiRuntimeConfig } from '../src/config.js';

async function startServer() {
	const root = await mkdtemp(join(tmpdir(), 'spaces-api-'));
	const catalogDir = join(root, 'catalog');
	const spacesDir = join(root, 'spaces');
	const tempDir = join(root, 'tmp');
	await mkdir(catalogDir, { recursive: true });
	await mkdir(spacesDir, { recursive: true });
	await mkdir(tempDir, { recursive: true });

	const config: SpacesApiRuntimeConfig = {
		catalogDir,
		spacesDir,
		tempDir,
		claudePath: 'claude',
		configPath: join(root, 'config.json'),
		allowedOrigins: ['http://localhost:5174'],
		authToken: 'test-token',
		host: '127.0.0.1',
		port: 0,
	};

	const app = createApp(config);
	const server = createServer(app);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();
	if (!address || typeof address === 'string') throw new Error('Server failed to start');
	const baseUrl = `http://127.0.0.1:${address.port}`;

	const apiFetch = (path: string, options: RequestInit = {}) => {
		const headers = new Headers(options.headers);
		headers.set('x-rex-token', 'test-token');
		if (!headers.has('Content-Type')) {
			headers.set('Content-Type', 'application/json');
		}
		return fetch(`${baseUrl}${path}`, { ...options, headers });
	};

	return {
		root,
		server,
		apiFetch,
		close: async () => {
			await new Promise<void>((resolve) => server.close(() => resolve()));
			await rm(root, { recursive: true, force: true });
		},
	};
}

test('spaces api smoke flow', async (t) => {
	const { apiFetch, close } = await startServer();
	await t.after(close);

	const createRes = await apiFetch('/api/spaces', {
		method: 'POST',
		body: JSON.stringify({ name: 'alpha', description: 'First' }),
	});
	assert.equal(createRes.status, 200);
	const created = (await createRes.json()) as { name: string };
	assert.equal(created.name, 'alpha');

	const listRes = await apiFetch('/api/spaces');
	const spaces = (await listRes.json()) as Array<{ name: string }>;
	assert.equal(spaces.length, 1);

	await apiFetch('/api/spaces/alpha/local/skill', {
		method: 'POST',
		body: JSON.stringify({ name: 'demo' }),
	});

	const fileRes = await apiFetch('/api/spaces/alpha/file?path=skills/demo/SKILL.md');
	const file = (await fileRes.json()) as { content: string };
	assert.ok(file.content.includes('demo'));

	await apiFetch('/api/catalog/skill', {
		method: 'POST',
		body: JSON.stringify({ id: 'core', name: 'Core Skill' }),
	});

	const catalogRes = await apiFetch('/api/catalog?type=skill');
	const catalog = (await catalogRes.json()) as Array<{ id: string }>;
	assert.equal(catalog[0].id, 'core');

	await apiFetch('/api/spaces/alpha/refs', {
		method: 'POST',
		body: JSON.stringify({ refs: ['skill:core'] }),
	});

	const detailRes = await apiFetch('/api/spaces/alpha');
	const detail = (await detailRes.json()) as { refs: Array<{ catalog: string }> };
	assert.equal(detail.refs[0].catalog, 'skill:core');

	const resolveRes = await apiFetch('/api/compose/resolve', {
		method: 'POST',
		body: JSON.stringify({ spaces: ['alpha'] }),
	});
	const resolved = (await resolveRes.json()) as { summary: { totalSkills: number } };
	assert.equal(resolved.summary.totalSkills, 2);
});
