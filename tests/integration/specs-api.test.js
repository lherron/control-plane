/**
 * Integration tests for the Specs CRUD API.
 *
 * Why: Specs API supports document management with optimistic concurrency control.
 * These tests verify the full HTTP layer including ETag headers and revision handling.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { reserveTestPort } from '../helpers/net.js';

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

let cpProc;
let baseUrl;
let token;
let stateDir;
let projectRoot;
const projectId = 'specs-api-test';

before(async () => {
	token = `itest-${randomUUID()}`;
	const { port, bindHost, clientHost } = await reserveTestPort();
	baseUrl = `http://${clientHost}:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-specs-itest-'));
	projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-specs-proj-'));

	cpProc = spawn(process.execPath, ['packages/control-plane/dist/index.js'], {
		stdio: ['ignore', 'ignore', 'pipe'],
		env: {
			...process.env,
			CP_TOKEN: token,
			CP_PORT: String(port),
			CP_HOST: bindHost,
			CP_STATE_DIR: stateDir,
			CP_SESSION_BACKEND: 'mock',
		},
	});

	cpProc.stderr.on('data', (d) => process.stderr.write(d));
	await waitForHealth(`${baseUrl}/health`, 10_000);

	// Create test project
	const createProject = await fetch(`${baseUrl}/admin/projects`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
		body: JSON.stringify({ projectId, rootDir: projectRoot }),
	});
	assert.ok(createProject.ok, `Failed to create project: ${await createProject.text()}`);
});

after(async () => {
	if (cpProc && !cpProc.killed) {
		cpProc.kill('SIGTERM');
		await Promise.race([once(cpProc, 'exit'), delay(2_000)]);
		if (!cpProc.killed) cpProc.kill('SIGKILL');
	}
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (projectRoot) await fs.rm(projectRoot, { recursive: true, force: true });
});

describe('Specs API endpoints', () => {
	test('GET /admin/projects/:projectId/specs returns empty list initially', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(res.status, 200);
		const body = await res.json();
		assert.ok(Array.isArray(body.specs));
		assert.equal(body.specs.length, 0);
	});

	test('POST /admin/projects/:projectId/specs creates a new spec', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Test Spec Creation',
				overview: 'This is a test spec.',
			}),
		});

		assert.equal(res.status, 201, `Unexpected status: ${await res.clone().text()}`);
		const body = await res.json();
		assert.equal(body.spec.title, 'Test Spec Creation');
		assert.equal(body.spec.slug, 'test-spec-creation');
		assert.equal(body.spec.rev, 0);
		assert.ok(body.spec.sections.length >= 5); // default sections
	});

	test('POST /admin/projects/:projectId/specs returns 409 for duplicate slug', async () => {
		// First spec created above already has slug 'test-spec-creation'
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Test Spec Creation', // Same slug would be generated
			}),
		});

		assert.equal(res.status, 409);
		const body = await res.json();
		assert.ok(body.error);
		assert.equal(body.slug, 'test-spec-creation');
	});

	test('GET /admin/projects/:projectId/specs/:specSlug returns spec with ETag', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/test-spec-creation`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(res.status, 200);
		const etag = res.headers.get('etag');
		assert.ok(etag, 'ETag header should be present');
		assert.equal(etag, '"0"'); // Initial revision is 0

		const body = await res.json();
		assert.equal(body.spec.slug, 'test-spec-creation');
		assert.equal(body.spec.rev, 0);
	});

	test('GET /admin/projects/:projectId/specs/:specSlug returns 404 for non-existent spec', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/non-existent`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(res.status, 404);
	});

	test('PUT /admin/projects/:projectId/specs/:specSlug returns 400 without If-Match', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/test-spec-creation`, {
			method: 'PUT',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Updated Title',
			}),
		});

		assert.equal(res.status, 400);
		const body = await res.json();
		assert.ok(body.error.includes('If-Match'));
	});

	test('PUT /admin/projects/:projectId/specs/:specSlug updates with matching If-Match', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/test-spec-creation`, {
			method: 'PUT',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'if-match': '"0"',
			},
			body: JSON.stringify({
				title: 'Updated Title',
				overview: 'Updated overview.',
			}),
		});

		assert.equal(res.status, 200, `Unexpected status: ${await res.clone().text()}`);
		const newEtag = res.headers.get('etag');
		assert.equal(newEtag, '"1"'); // Revision incremented

		const body = await res.json();
		assert.equal(body.spec.title, 'Updated Title');
		assert.equal(body.spec.overview, 'Updated overview.');
		assert.equal(body.spec.rev, 1);
	});

	test('PUT /admin/projects/:projectId/specs/:specSlug returns 409 with stale If-Match', async () => {
		// spec is now at rev 1, try to update with rev 0
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/test-spec-creation`, {
			method: 'PUT',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'if-match': '"0"', // Stale revision
			},
			body: JSON.stringify({
				title: 'Stale Update',
			}),
		});

		assert.equal(res.status, 409);
		const body = await res.json();
		assert.equal(body.currentRev, 1);
		assert.equal(body.providedRev, 0);
	});

	test('DELETE /admin/projects/:projectId/specs/:specSlug deletes spec', async () => {
		// Create a spec to delete
		await fetch(`${baseUrl}/admin/projects/${projectId}/specs`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ title: 'Spec To Delete', slug: 'to-delete' }),
		});

		const deleteRes = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/to-delete`, {
			method: 'DELETE',
			headers: { 'x-cp-token': token },
		});

		assert.equal(deleteRes.status, 204);

		// Verify it's gone
		const getRes = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/to-delete`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(getRes.status, 404);
	});

	test('DELETE /admin/projects/:projectId/specs/:specSlug returns 404 for non-existent spec', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/already-deleted`, {
			method: 'DELETE',
			headers: { 'x-cp-token': token },
		});

		assert.equal(res.status, 404);
	});

	test('POST /admin/projects/:projectId/specs with custom sections', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({
				title: 'Spec With Custom Sections',
				slug: 'custom-sections',
				sections: [
					{ kind: 'goals', label: 'Project Goals', items: [] },
					{
						kind: 'features',
						label: 'Key Features',
						items: [
							{ summary: 'Feature A', status: 'draft' },
							{ summary: 'Feature B', body: 'With details', status: 'approved' },
						],
					},
				],
			}),
		});

		assert.equal(res.status, 201, `Unexpected status: ${await res.clone().text()}`);
		const body = await res.json();
		assert.equal(body.spec.sections.length, 2);
		assert.equal(body.spec.sections[0].label, 'Project Goals');
		assert.equal(body.spec.sections[1].items.length, 2);
		assert.equal(body.spec.sections[1].items[1].status, 'approved');
	});

	test('GET /admin/projects/:projectId/specs lists all specs', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/${projectId}/specs`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(res.status, 200);
		const body = await res.json();
		assert.ok(Array.isArray(body.specs));
		assert.ok(body.specs.length >= 2); // At least test-spec-creation and custom-sections

		// Verify manifest structure (should not include full sections)
		const manifest = body.specs[0];
		assert.ok(manifest.id);
		assert.ok(manifest.slug);
		assert.ok(manifest.title);
		assert.equal(typeof manifest.rev, 'number');
		assert.equal(typeof manifest.updatedAt, 'number');
	});

	test('PUT /admin/projects/:projectId/specs/:specSlug updates sections', async () => {
		// First get the current spec to get the rev
		const getRes = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/custom-sections`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(getRes.status, 200);
		const { spec } = await getRes.json();

		// Update with new sections
		const updateRes = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/custom-sections`, {
			method: 'PUT',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'if-match': `"${spec.rev}"`,
			},
			body: JSON.stringify({
				sections: [
					{ id: 'sec-1', kind: 'goals', label: 'Updated Goals', order: 0, items: [] },
					{
						id: 'sec-2',
						kind: 'features',
						label: 'Updated Features',
						order: 1,
						items: [{ id: 'item-1', summary: 'New Feature', status: 'draft', order: 0 }],
					},
				],
			}),
		});

		assert.equal(updateRes.status, 200, `Unexpected status: ${await updateRes.clone().text()}`);
		const updated = await updateRes.json();
		assert.equal(updated.spec.sections.length, 2);
		assert.equal(updated.spec.sections[0].label, 'Updated Goals');
		assert.equal(updated.spec.sections[1].items[0].summary, 'New Feature');
	});

	test('x-wrkq-actor header sets updatedBy field', async () => {
		// Get current rev
		const getRes = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/custom-sections`, {
			headers: { 'x-cp-token': token },
		});
		const { spec } = await getRes.json();

		// Update with actor header
		const updateRes = await fetch(`${baseUrl}/admin/projects/${projectId}/specs/custom-sections`, {
			method: 'PUT',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
				'if-match': `"${spec.rev}"`,
				'x-wrkq-actor': 'test-user@example.com',
			},
			body: JSON.stringify({
				title: 'Title Updated By Actor',
			}),
		});

		assert.equal(updateRes.status, 200);
		const updated = await updateRes.json();
		assert.equal(updated.spec.metadata.updatedBy, 'test-user@example.com');
	});
});
