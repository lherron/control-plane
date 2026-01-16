/**
 * Tests for role-aware agent-spaces materialization.
 *
 * Why: Role overrides must drive the asp-target used at materialization time.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ProjectConfig, Run } from '@lherron/shared';
import type { AgentSpacesService, MaterializedAgentSpaces } from '../agent-spaces-integration.js';
import { AgentSpacesPreparer } from '../agent-spaces-preparer.js';
import { InjectionRegistry } from '../injection-registry.js';
import type { ISessionRepository } from '../repository-interfaces.js';

function createProject(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
	return {
		projectId: 'project-1',
		rootDir: '/repo/project-1',
		createdAt: 1,
		code: { skills: [], hooks: [], tools: [] },
		...overrides,
	};
}

describe('AgentSpacesPreparer', () => {
	test('uses role aspTarget for materialization', async () => {
		let capturedAspTarget: ProjectConfig['aspTarget'] | undefined;

		const materialized: MaterializedAgentSpaces = {
			materializeId: 'materialized-1',
			refs: [],
			spaceKeys: [],
			envHash: 'sha256:test-hash',
			pluginDirs: [],
			skills: [],
			materializedAt: 1,
			expiresAt: 2,
			lockPath: '/tmp/asp-lock.json',
		};

		const agentSpaces = {
			materializeForProject: async (project: ProjectConfig) => {
				capturedAspTarget = project.aspTarget;
				return materialized;
			},
		} as unknown as AgentSpacesService;

		const sessionRepo = {
			updateSession: () => {
				throw new Error('unexpected updateSession');
			},
		} as unknown as ISessionRepository;

		const preparer = new AgentSpacesPreparer({
			agentSpaces,
			injections: new InjectionRegistry(),
			sessionRepo,
		});

		const project = createProject({
			aspTarget: { projectPath: '/repo', target: 'dev' },
		});
		const run = {
			runId: 'run-1',
			projectId: project.projectId,
			roleName: 'implementer',
		} as Run;

		await preparer.prepare({ project, run });

		assert.deepEqual(capturedAspTarget, { projectPath: '/repo', target: 'implementer' });
	});
});
