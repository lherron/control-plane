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
import { gracefulShutdown } from '../helpers/shutdown.js';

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
const projectId = 'project-roster-test';

before(async () => {
	token = `itest-${randomUUID()}`;
	const { port, bindHost, clientHost } = await reserveTestPort();
	baseUrl = `http://${clientHost}:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-project-roster-itest-'));
	projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-project-roster-proj-'));

	// Create asp-targets.toml with the oracle target used in tests
	const aspTargets = `schema = 1

[targets.oracle]
description = "Default oracle"
yolo = true
compose = ["space:defaults@stable"]
`;
	await fs.writeFile(path.join(projectRoot, 'asp-targets.toml'), aspTargets);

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
	await gracefulShutdown(cpProc);
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (projectRoot) await fs.rm(projectRoot, { recursive: true, force: true });
});

describe('Project roster error handling', () => {
	test('GET /admin/projects/:projectId/roster returns 404 for non-existent project', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/non-existent-project/roster`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(res.status, 404);
		const body = await res.json();
		assert.ok(body.error, 'error message should exist');
	});

	test('POST /admin/projects/:projectId/ask returns 404 for non-existent project', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/non-existent-project/ask`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ prompt: 'Test' }),
		});
		assert.equal(res.status, 404);
	});

	test('PUT /admin/projects/:projectId/roster/roles/:roleName returns 404 for non-existent project', async () => {
		const res = await fetch(`${baseUrl}/admin/projects/non-existent-project/roster/roles/oracle`, {
			method: 'PUT',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ memberId: 'test-member' }),
		});
		assert.equal(res.status, 404);
	});

	test('DELETE /admin/projects/:projectId/roster/roles/:roleName/session returns 404 for non-existent role', async () => {
		const res = await fetch(
			`${baseUrl}/admin/projects/${projectId}/roster/roles/non-existent-role/session`,
			{
				method: 'DELETE',
				headers: { 'x-cp-token': token },
			},
		);
		assert.equal(res.status, 404);
	});
});

describe('Project roster endpoints', () => {
	test('POST /admin/projects/:projectId/ask auto-creates roster and oracle member', async () => {
		const ask = await fetch(`${baseUrl}/admin/projects/${projectId}/ask`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-cp-token': token,
			},
			body: JSON.stringify({ prompt: 'Hello roster.' }),
		});

		assert.equal(ask.status, 201, `Unexpected status: ${await ask.clone().text()}`);
		const askPayload = await ask.json();
		assert.equal(askPayload.roleName, 'oracle');
		assert.equal(typeof askPayload.memberId, 'string');
		assert.equal(typeof askPayload.sessionId, 'string');

		const rosterRes = await fetch(`${baseUrl}/admin/projects/${projectId}/roster`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(rosterRes.status, 200);
		const rosterPayload = await rosterRes.json();
		assert.ok(rosterPayload.roster);
		assert.equal(rosterPayload.roster.members.length, 1);
		assert.equal(rosterPayload.roster.members[0].roleName, 'oracle');
		assert.equal(rosterPayload.roster.members[0].session.activeSessionId, askPayload.sessionId);
	});

	test('session continuity and rotation behave as expected', async () => {
		const headers = {
			'content-type': 'application/json',
			'x-cp-token': token,
		};

		const firstAsk = await fetch(`${baseUrl}/admin/projects/${projectId}/ask`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ prompt: 'First ask.' }),
		});
		assert.equal(firstAsk.status, 201);
		const firstPayload = await firstAsk.json();

		const secondAsk = await fetch(`${baseUrl}/admin/projects/${projectId}/ask`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ prompt: 'Second ask.' }),
		});
		assert.equal(secondAsk.status, 201);
		const secondPayload = await secondAsk.json();

		assert.equal(secondPayload.sessionId, firstPayload.sessionId);

		const rotated = await fetch(`${baseUrl}/admin/projects/${projectId}/ask`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ prompt: 'Rotate session.', session: { policy: 'new' } }),
		});
		assert.equal(rotated.status, 201);
		const rotatedPayload = await rotated.json();
		assert.notEqual(rotatedPayload.sessionId, firstPayload.sessionId);

		const rosterRes = await fetch(`${baseUrl}/admin/projects/${projectId}/roster`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(rosterRes.status, 200);
		const rosterPayload = await rosterRes.json();
		const member = rosterPayload.roster.members[0];
		assert.equal(member.session.activeSessionId, rotatedPayload.sessionId);
		assert.ok(Array.isArray(member.session.priorSessionIds));
		assert.ok(member.session.priorSessionIds.includes(firstPayload.sessionId));
	});

	test('DELETE /admin/projects/:projectId/roster/roles/:roleName/session clears active session', async () => {
		const clearRes = await fetch(
			`${baseUrl}/admin/projects/${projectId}/roster/roles/oracle/session`,
			{
				method: 'DELETE',
				headers: { 'x-cp-token': token },
			},
		);
		assert.equal(clearRes.status, 200);
		const cleared = await clearRes.json();
		assert.equal(cleared.roleName, 'oracle');
		assert.equal(cleared.cleared, true);
		assert.ok(cleared.previousSessionId);

		const rosterRes = await fetch(`${baseUrl}/admin/projects/${projectId}/roster`, {
			headers: { 'x-cp-token': token },
		});
		assert.equal(rosterRes.status, 200);
		const rosterPayload = await rosterRes.json();
		const member = rosterPayload.roster.members[0];
		assert.equal(member.session.activeSessionId, null);
		assert.ok(Array.isArray(member.session.priorSessionIds));
		assert.ok(member.session.priorSessionIds.includes(cleared.previousSessionId));
	});
});
