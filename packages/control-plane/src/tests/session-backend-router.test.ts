/**
 * Tests for SessionBackendRouter override routing.
 *
 * Why: Role-driven backend overrides should route prompts to the correct backend.
 *
 * SessionBackendKind is 'asp' | 'mock' | 'playback'. The router routes based on these
 * kinds, with different harness configurations (e.g., 'agent-sdk', 'pi-sdk') being
 * handled within the 'asp' backend itself.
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
		sessionBackend: { kind: 'asp', harness: 'agent-sdk' },
	};
}

describe('SessionBackendRouter', () => {
	test('routes prompts to backend override and ensures it is started', async () => {
		const project = createProject();
		const aspCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const mockCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const factories = new Map<SessionBackendKind, () => SessionBackend>([
			['asp', () => createBackend('asp', aspCalls)],
			['mock', () => createBackend('mock', mockCalls)],
		]);
		const router = new SessionBackendRouter(
			(projectId) => (projectId === project.projectId ? project : undefined),
			factories,
			'asp',
		);

		await router.sendUserPrompt(project.projectId, 'hello', { backendKind: 'mock' });

		assert.equal(aspCalls.sendUserPrompt, 0);
		assert.equal(mockCalls.sendUserPrompt, 1);
		assert.equal(mockCalls.ensureStarted, 1);
	});

	test('routes prompts to backend kind from session record', async () => {
		const project = createProject();
		const aspCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const mockCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const factories = new Map<SessionBackendKind, () => SessionBackend>([
			['asp', () => createBackend('asp', aspCalls)],
			['mock', () => createBackend('mock', mockCalls)],
		]);
		const sessionRecord: SessionRecord = {
			sessionId: 'session-1',
			projectId: project.projectId,
			status: 'active',
			createdAt: 1,
			lastActivityAt: 1,
			backendKind: 'mock',
			harness: { provider: 'unknown' },
		};
		const router = new SessionBackendRouter(
			(projectId) => (projectId === project.projectId ? project : undefined),
			factories,
			'asp',
			(sessionId) => (sessionId === sessionRecord.sessionId ? sessionRecord : undefined),
		);

		await router.sendUserPrompt(project.projectId, 'hello', {
			sessionId: sessionRecord.sessionId,
		});

		assert.equal(aspCalls.sendUserPrompt, 0);
		assert.equal(mockCalls.sendUserPrompt, 1);
	});

	test('ensureStarted uses project backend kind when configured', async () => {
		const project: ProjectConfig = {
			...createProject(),
			sessionBackend: { kind: 'mock' },
		};
		const aspCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const mockCalls: BackendCalls = { ensureStarted: 0, sendUserPrompt: 0 };
		const factories = new Map<SessionBackendKind, () => SessionBackend>([
			['asp', () => createBackend('asp', aspCalls)],
			['mock', () => createBackend('mock', mockCalls)],
		]);
		const router = new SessionBackendRouter(
			(projectId) => (projectId === project.projectId ? project : undefined),
			factories,
			'asp',
		);

		await router.ensureStarted(project);

		assert.equal(aspCalls.ensureStarted, 0);
		assert.equal(mockCalls.ensureStarted, 1);
	});
});
