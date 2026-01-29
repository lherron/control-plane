/**
 * Tests for RunStarter overrides.
 *
 * Why: Project roster sessions store per-role model overrides in the session backend
 * config, and RunStarter must honor that override when sending prompts.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
	ProjectConfig,
	Run,
	SessionBackend,
	SessionRecord,
	SessionStatus,
} from '@lherron/shared';
import { Ledger } from '../ledger.js';
import { PromptComposer } from '../prompt-composer.js';
import { RunStarter } from '../run-starter.js';
import { RuntimePatchStore } from '../runtime-patch-store.js';

describe('RunStarter', () => {
	test('prefers session backend model override over agent config', async () => {
		const calls: Array<{ model?: string; aspTargetName?: string }> = [];
		const sessionBackend: SessionBackend = {
			async ensureStarted() {},
			async restart() {},
			async status(projectId): Promise<SessionStatus> {
				return { projectId, healthy: true, backendKind: 'asp' };
			},
			async sendUserPrompt(_projectId, _text, opts) {
				calls.push({ model: opts?.model, aspTargetName: opts?.aspTargetName });
			},
		};

		const project: ProjectConfig = {
			projectId: 'project-model-override',
			rootDir: '/tmp/project-model-override',
			createdAt: 1,
			code: { skills: [], hooks: [], tools: [] },
			sessionBackend: { kind: 'asp', harness: 'agent-sdk', model: 'sonnet' },
		};

		const session: SessionRecord = {
			sessionId: 'session-override',
			projectId: project.projectId,
			status: 'active',
			createdAt: 1,
			lastActivityAt: 1,
			backendKind: 'asp',
			harness: { provider: 'anthropic' },
			backend: {
				config: {
					aspTargetName: 'override-target',
					model: 'opus',
				},
			},
		};

		const run: Run = {
			runId: 'run-override',
			projectId: project.projectId,
			sessionId: session.sessionId,
			createdAt: Date.now(),
			status: 'queued',
			roleName: 'coordinator',
			input: {
				gatewayId: 'internal',
				conversation: { kind: 'terminal' },
				projectId: project.projectId,
				ui: { gatewayId: 'internal', kind: 'stream', id: 'test' },
				content: 'Hello',
				metadata: { mode: 'detached', sessionId: session.sessionId },
				receivedAt: Date.now(),
			},
			ui: { gatewayId: 'internal', kind: 'stream', id: 'test' },
		};

		const starter = new RunStarter({
			session: sessionBackend,
			ledger: new Ledger(10),
			promptComposer: new PromptComposer({ runtimePatches: new RuntimePatchStore() }),
			getGatewayConnected: () => true,
			getProject: (projectId) => (projectId === project.projectId ? project : undefined),
			getSession: (sessionId) => (sessionId === session.sessionId ? session : undefined),
		});

		const result = await starter.start(run, session.sessionId);
		assert.equal(result.ok, true);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].model, 'opus');
		assert.equal(calls[0].aspTargetName, 'override-target');
	});
});
