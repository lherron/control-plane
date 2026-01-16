/**
 * AgentSpacesBackend routing tests.
 *
 * Why: verify forced backend kinds map to the expected underlying backend.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AgentSpacesBackend } from '@lherron/session-agent-spaces';
import type { AspHarnessId, ProjectConfig, SessionRecord } from '@lherron/shared';

const baseProject: ProjectConfig = {
	projectId: 'project-1',
	rootDir: '/repo/project-1',
	createdAt: 1,
	code: { skills: [], hooks: [], tools: [] },
	sessionBackend: { kind: 'asp', harness: 'agent-sdk' },
};

const baseSession: SessionRecord = {
	sessionId: 'session-1',
	projectId: baseProject.projectId,
	status: 'active',
	createdAt: 1,
	lastActivityAt: 1,
	backendKind: 'asp',
};

const hookBus = {
	emitHook: () => {},
	requestPermission: async () => ({ decision: 'allow' as const }),
	isToolAutoAllowed: () => true,
};

type HarnessCase = {
	defaultHarness: AspHarnessId;
	expectedBackendKind: 'asp';
};

const harnessCases: HarnessCase[] = [
	{ defaultHarness: 'agent-sdk', expectedBackendKind: 'asp' },
	{ defaultHarness: 'pi-sdk', expectedBackendKind: 'asp' },
];

describe('AgentSpacesBackend', () => {
	for (const { defaultHarness, expectedBackendKind } of harnessCases) {
		test(`status returns asp backend kind when defaultHarness is ${defaultHarness}`, async () => {
			const backend = new AgentSpacesBackend({
				getProject: () => baseProject,
				agentSdkHookEventBus: hookBus,
				piHookEventBus: hookBus,
				emitRexEvent: () => {},
				defaultHarness,
			});

			const status = await backend.status(baseProject.projectId);
			assert.equal(status.backendKind, expectedBackendKind);
		});
	}

	test('previewPrompt rejects when harness is not pi-sdk', async () => {
		const backend = new AgentSpacesBackend({
			getProject: () => baseProject,
			agentSdkHookEventBus: hookBus,
			piHookEventBus: hookBus,
			emitRexEvent: () => {},
			defaultHarness: 'agent-sdk',
		});

		await assert.rejects(
			() => backend.previewPrompt(baseProject.projectId, undefined, 'hello'),
			/prompt preview not supported/i,
		);
	});

	test('status uses project harness when configured', async () => {
		const project: ProjectConfig = {
			...baseProject,
			sessionBackend: { kind: 'asp', harness: 'pi-sdk' },
		};
		const backend = new AgentSpacesBackend({
			getProject: () => project,
			agentSdkHookEventBus: hookBus,
			piHookEventBus: hookBus,
			emitRexEvent: () => {},
		});

		const status = await backend.status(project.projectId);
		assert.equal(status.backendKind, 'asp');
	});

	test('status returns asp backend kind when session record is available', async () => {
		const backend = new AgentSpacesBackend({
			getProject: () => baseProject,
			getSession: (sessionId) => (sessionId === baseSession.sessionId ? baseSession : undefined),
			agentSdkHookEventBus: hookBus,
			piHookEventBus: hookBus,
			emitRexEvent: () => {},
		});

		const status = await backend.status(baseProject.projectId, baseSession.sessionId);
		assert.equal(status.backendKind, 'asp');
	});
});
