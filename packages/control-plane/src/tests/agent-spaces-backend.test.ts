/**
 * AgentSpacesBackend routing tests.
 *
 * Why: verify forced backend kinds map to the expected underlying backend.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AgentSpacesBackend } from '@lherron/session-agent-spaces';
import type { ProjectConfig, SessionRecord } from '@lherron/shared';

const baseProject: ProjectConfig = {
	projectId: 'project-1',
	rootDir: '/repo/project-1',
	createdAt: 1,
	code: { skills: [], hooks: [], tools: [] },
	sessionBackend: { kind: 'agent-sdk' },
};

const baseSession: SessionRecord = {
	sessionId: 'session-1',
	projectId: baseProject.projectId,
	status: 'active',
	createdAt: 1,
	lastActivityAt: 1,
	backendKind: 'agent-sdk-session',
};

const hookBus = {
	emitHook: () => {},
	requestPermission: async () => ({ decision: 'allow' as const }),
	isToolAutoAllowed: () => true,
};

type BackendKindCase = {
	forcedKind: 'agent-sdk' | 'agent-sdk-session' | 'pi';
	expectedKind: 'agent-sdk' | 'agent-sdk-session' | 'pi';
};

const kindCases: BackendKindCase[] = [
	{ forcedKind: 'agent-sdk', expectedKind: 'agent-sdk' },
	{ forcedKind: 'agent-sdk-session', expectedKind: 'agent-sdk-session' },
	{ forcedKind: 'pi', expectedKind: 'pi' },
];

describe('AgentSpacesBackend', () => {
	for (const { forcedKind, expectedKind } of kindCases) {
		test(`status uses ${expectedKind} backend when forced`, async () => {
			const backend = new AgentSpacesBackend({
				getProject: () => baseProject,
				agentSdkHookEventBus: hookBus,
				piHookEventBus: hookBus,
				emitRexEvent: () => {},
				forcedKind,
			});

			const status = await backend.status(baseProject.projectId);
			assert.equal(status.backendKind, expectedKind);
		});
	}

	test('previewPrompt rejects when backend kind is not pi', async () => {
		const backend = new AgentSpacesBackend({
			getProject: () => baseProject,
			agentSdkHookEventBus: hookBus,
			piHookEventBus: hookBus,
			emitRexEvent: () => {},
			forcedKind: 'agent-sdk',
		});

		await assert.rejects(
			() => backend.previewPrompt(baseProject.projectId, undefined, 'hello'),
			/prompt preview not supported/i,
		);
	});

	test('status uses project backend kind when configured', async () => {
		const project: ProjectConfig = {
			...baseProject,
			sessionBackend: { kind: 'pi' },
		};
		const backend = new AgentSpacesBackend({
			getProject: () => project,
			agentSdkHookEventBus: hookBus,
			piHookEventBus: hookBus,
			emitRexEvent: () => {},
		});

		const status = await backend.status(project.projectId);
		assert.equal(status.backendKind, 'pi');
	});

	test('status prefers session record backend kind when available', async () => {
		const backend = new AgentSpacesBackend({
			getProject: () => baseProject,
			getSession: (sessionId) => (sessionId === baseSession.sessionId ? baseSession : undefined),
			agentSdkHookEventBus: hookBus,
			piHookEventBus: hookBus,
			emitRexEvent: () => {},
		});

		const status = await backend.status(baseProject.projectId, baseSession.sessionId);
		assert.equal(status.backendKind, 'agent-sdk-session');
	});
});
