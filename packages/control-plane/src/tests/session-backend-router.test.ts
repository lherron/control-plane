/**
 * Tests for SessionBackendRouter override routing.
 *
 * Why: Role-driven backend overrides should route prompts to the correct backend.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
	ProjectConfig,
	SessionBackend,
	SessionBackendKind,
	SessionRecord,
	SessionStatus,
} from '@lherron/shared';
import { SessionBackendRouter } from '../session-backend-router.js';

type BackendCalls = {
	ensureStarted: number;
	sendUserPrompt: number;
};

function createBackend(kind: SessionBackendKind, calls: BackendCalls): SessionBackend {
	return {
		async ensureStarted(_project) {
			calls.ensureStarted += 1;
		},
		async restart() {},
		async status(projectId): Promise<SessionStatus> {
			return { projectId, healthy: true, backendKind: kind };
		},
		async sendUserPrompt() {
			calls.sendUserPrompt += 1;
		},
	};
}

function createProject(): ProjectConfig {
	return {
		projectId: 'project-1',
		rootDir: '/repo/project-1',
		createdAt: 1,
		code: { skills: [], hooks: [], tools: [] },
		sessionBackend: { kind: 'agent-sdk' },
	};
}

describe('SessionBackendRouter', () => {
	test('routes prompts to backend override and ensures it is started', async () => {
		const project = createProject();
		const agentCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const piCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const factories = new Map<SessionBackendKind, () => SessionBackend>([
			['agent-sdk', () => createBackend('agent-sdk', agentCalls)],
			['pi', () => createBackend('pi', piCalls)],
		]);
		const router = new SessionBackendRouter(
			(projectId) => (projectId === project.projectId ? project : undefined),
			factories,
			'agent-sdk',
		);

		await router.sendUserPrompt(project.projectId, 'hello', { backendKind: 'pi' });

		assert.equal(agentCalls.sendUserPrompt, 0);
		assert.equal(piCalls.sendUserPrompt, 1);
		assert.equal(piCalls.ensureStarted, 1);
	});

	test('routes prompts to backend kind from session record', async () => {
		const project = createProject();
		const agentCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const piCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const factories = new Map<SessionBackendKind, () => SessionBackend>([
			['agent-sdk', () => createBackend('agent-sdk', agentCalls)],
			['pi', () => createBackend('pi', piCalls)],
		]);
		const sessionRecord: SessionRecord = {
			sessionId: 'session-1',
			projectId: project.projectId,
			status: 'active',
			createdAt: 1,
			lastActivityAt: 1,
			backendKind: 'pi',
		};
		const router = new SessionBackendRouter(
			(projectId) => (projectId === project.projectId ? project : undefined),
			factories,
			'agent-sdk',
			(sessionId) => (sessionId === sessionRecord.sessionId ? sessionRecord : undefined),
		);

		await router.sendUserPrompt(project.projectId, 'hello', {
			sessionId: sessionRecord.sessionId,
		});

		assert.equal(agentCalls.sendUserPrompt, 0);
		assert.equal(piCalls.sendUserPrompt, 1);
	});

	test('ensureStarted uses project backend kind when configured', async () => {
		const project: ProjectConfig = {
			...createProject(),
			sessionBackend: { kind: 'pi' },
		};
		const agentCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const piCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const factories = new Map<SessionBackendKind, () => SessionBackend>([
			['agent-sdk', () => createBackend('agent-sdk', agentCalls)],
			['pi', () => createBackend('pi', piCalls)],
		]);
		const router = new SessionBackendRouter(
			(projectId) => (projectId === project.projectId ? project : undefined),
			factories,
			'agent-sdk',
		);

		await router.ensureStarted(project);

		assert.equal(agentCalls.ensureStarted, 0);
		assert.equal(piCalls.ensureStarted, 1);
	});
});
