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
const projectId = 'asp-target-test';

before(async () => {
	token = `itest-${randomUUID()}`;
	const { port, bindHost, clientHost } = await reserveTestPort();
	baseUrl = `http://${clientHost}:${port}`;
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-asp-target-itest-'));
	projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-asp-target-proj-'));

	// Create asp-targets.toml with all targets used in tests
	const aspTargets = `schema = 1

[targets.oracle]
description = "Default oracle"
yolo = true
compose = ["space:defaults@stable"]

[targets.implementer]
description = "Test implementer"
yolo = true
compose = ["space:defaults@stable"]

[targets.researcher]
description = "Test researcher"
yolo = true
compose = ["space:defaults@stable"]

[targets.reviewer]
description = "Test reviewer"
yolo = true
compose = ["space:defaults@stable"]

[targets.custom-asp-target]
description = "Custom ASP target"
yolo = true
compose = ["space:defaults@stable"]

[targets.researcher-target]
description = "Researcher target"
yolo = true
compose = ["space:defaults@stable"]

[targets.persistent-target]
description = "Persistent target"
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

describe('aspTarget smoke tests', () => {
	test('roster member agentTarget is stored in session backend config as aspTargetName', async () => {
		const headers = {
			'content-type': 'application/json',
			'x-cp-token': token,
		};

		// Create a roster member with custom agentTarget
		const customTarget = 'custom-asp-target';
		const upsertRes = await fetch(
			`${baseUrl}/admin/projects/${projectId}/roster/roles/implementer`,
			{
				method: 'PUT',
				headers,
				body: JSON.stringify({
					persona: 'Test Implementer',
					agentTarget: customTarget,
					state: 'active',
				}),
			},
		);

		assert.equal(
			upsertRes.status,
			200,
			`Failed to upsert roster member: ${await upsertRes.clone().text()}`,
		);
		const upsertPayload = await upsertRes.json();
		assert.equal(upsertPayload.created, true);
		assert.equal(upsertPayload.member.agentTarget, customTarget);

		// Start a turn for the roster member (creates session)
		const turnRes = await fetch(
			`${baseUrl}/admin/projects/${projectId}/roster/roles/implementer/turn`,
			{
				method: 'POST',
				headers,
				body: JSON.stringify({ prompt: 'Test prompt for aspTarget.' }),
			},
		);

		assert.equal(turnRes.status, 201, `Failed to start turn: ${await turnRes.clone().text()}`);
		const turnPayload = await turnRes.json();
		assert.equal(typeof turnPayload.sessionId, 'string');
		const sessionId = turnPayload.sessionId;

		// Verify session has aspTargetName in backend config
		const sessionRes = await fetch(`${baseUrl}/admin/sessions/${sessionId}`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(
			sessionRes.status,
			200,
			`Failed to get session: ${await sessionRes.clone().text()}`,
		);
		const sessionPayload = await sessionRes.json();
		assert.equal(
			sessionPayload.backend?.config?.aspTargetName,
			customTarget,
			`Session backend config should have aspTargetName=${customTarget}`,
		);
	});

	test('/ask endpoint with ensureRole.agentTarget creates session with correct aspTargetName', async () => {
		const headers = {
			'content-type': 'application/json',
			'x-cp-token': token,
		};

		// Use /ask with a custom role and agentTarget
		const customTarget = 'researcher-target';
		const askRes = await fetch(`${baseUrl}/admin/projects/${projectId}/ask`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				prompt: 'Research question.',
				roleName: 'researcher',
				ensureRole: {
					persona: 'Research Agent',
					agentTarget: customTarget,
				},
			}),
		});

		assert.equal(askRes.status, 201, `Failed to ask project: ${await askRes.clone().text()}`);
		const askPayload = await askRes.json();
		assert.equal(askPayload.roleName, 'researcher');
		const sessionId = askPayload.sessionId;

		// Verify session has the custom aspTargetName
		const sessionRes = await fetch(`${baseUrl}/admin/sessions/${sessionId}`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(sessionRes.status, 200);
		const sessionPayload = await sessionRes.json();
		assert.equal(
			sessionPayload.backend?.config?.aspTargetName,
			customTarget,
			`Session should have aspTargetName=${customTarget}`,
		);
	});

	test('default oracle role uses roleName as agentTarget when not specified', async () => {
		const headers = {
			'content-type': 'application/json',
			'x-cp-token': token,
		};

		// Use /ask without ensureRole - should default agentTarget to roleName
		const askRes = await fetch(`${baseUrl}/admin/projects/${projectId}/ask`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				prompt: 'Simple question.',
				session: { policy: 'new' }, // Force new session to test fresh creation
			}),
		});

		assert.equal(askRes.status, 201, `Failed to ask project: ${await askRes.clone().text()}`);
		const askPayload = await askRes.json();
		assert.equal(askPayload.roleName, 'oracle'); // default role
		const sessionId = askPayload.sessionId;

		// Verify session has aspTargetName defaulted to roleName
		const sessionRes = await fetch(`${baseUrl}/admin/sessions/${sessionId}`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(sessionRes.status, 200);
		const sessionPayload = await sessionRes.json();
		assert.equal(
			sessionPayload.backend?.config?.aspTargetName,
			'oracle',
			'Session should have aspTargetName=oracle (defaulted from roleName)',
		);
	});

	test('session continuity preserves aspTargetName across multiple turns', async () => {
		const headers = {
			'content-type': 'application/json',
			'x-cp-token': token,
		};

		// Create a member with specific agentTarget
		const customTarget = 'persistent-target';
		await fetch(`${baseUrl}/admin/projects/${projectId}/roster/roles/reviewer`, {
			method: 'PUT',
			headers,
			body: JSON.stringify({
				persona: 'Code Reviewer',
				agentTarget: customTarget,
				state: 'active',
			}),
		});

		// First turn - creates session
		const firstTurn = await fetch(
			`${baseUrl}/admin/projects/${projectId}/roster/roles/reviewer/turn`,
			{
				method: 'POST',
				headers,
				body: JSON.stringify({ prompt: 'First review request.' }),
			},
		);

		assert.equal(firstTurn.status, 201);
		const firstPayload = await firstTurn.json();
		const sessionId = firstPayload.sessionId;

		// Second turn - should reuse same session
		const secondTurn = await fetch(
			`${baseUrl}/admin/projects/${projectId}/roster/roles/reviewer/turn`,
			{
				method: 'POST',
				headers,
				body: JSON.stringify({ prompt: 'Second review request.' }),
			},
		);

		assert.equal(secondTurn.status, 201);
		const secondPayload = await secondTurn.json();
		assert.equal(secondPayload.sessionId, sessionId, 'Should reuse same session');

		// Verify session still has correct aspTargetName
		const sessionRes = await fetch(`${baseUrl}/admin/sessions/${sessionId}`, {
			headers: { 'x-cp-token': token },
		});

		assert.equal(sessionRes.status, 200);
		const sessionPayload = await sessionRes.json();
		assert.equal(
			sessionPayload.backend?.config?.aspTargetName,
			customTarget,
			'aspTargetName should be preserved across turns',
		);
	});
});
