/**
 * Tests for resolving agent config from role and project settings.
 *
 * Why: Role-driven overrides must remain deterministic across runs so
 * materialization and session routing stay consistent.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ProjectConfig, RoleDefinition, Run } from '@lherron/shared';
import {
	resolveAgentConfig,
	resolveAgentConfigForRun,
} from '../work-items/agent-config-resolver.js';

function createProject(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
	return {
		projectId: 'project-1',
		rootDir: '/repo/project-1',
		createdAt: 1,
		code: { skills: [], hooks: [], tools: [] },
		...overrides,
	};
}

function createRole(overrides: Partial<RoleDefinition> = {}): RoleDefinition {
	return {
		roleName: 'implementer',
		allowedRunKinds: [],
		...overrides,
	};
}

describe('resolveAgentConfig', () => {
	test('uses role aspTarget while keeping project path', () => {
		const project = createProject({
			aspTarget: { projectPath: '/repo', target: 'dev' },
		});
		const role = createRole({
			roleName: 'implementer',
			agentConfig: { aspTarget: 'implementer' },
		});

		const result = resolveAgentConfig(project, role);

		assert.deepEqual(result.aspTarget, { projectPath: '/repo', target: 'implementer' });
	});

	test('falls back to project aspTarget when role has none', () => {
		const project = createProject({
			aspTarget: { projectPath: '/repo', target: 'dev' },
		});
		const role = createRole({ roleName: 'reviewer' });

		const result = resolveAgentConfig(project, role);

		assert.deepEqual(result.aspTarget, { projectPath: '/repo', target: 'dev' });
	});

	test('uses project rootDir when role overrides target but project lacks path', () => {
		const project = createProject();
		const role = createRole({
			agentConfig: { aspTarget: 'tester' },
		});

		const result = resolveAgentConfig(project, role);

		assert.deepEqual(result.aspTarget, {
			projectPath: project.rootDir,
			target: 'tester',
		});
	});

	test('role model override wins over project model', () => {
		const project = createProject({
			sessionBackend: { kind: 'agent-sdk', model: 'sonnet' },
		});
		const role = createRole({
			agentConfig: { model: 'opus' },
		});

		const result = resolveAgentConfig(project, role);

		assert.equal(result.model, 'opus');
	});

	test('project model is ignored when set to inherit', () => {
		const project = createProject({
			sessionBackend: { kind: 'agent-sdk', model: 'inherit' },
		});

		const result = resolveAgentConfig(project);

		assert.equal(result.model, undefined);
	});

	test('pi project model is used when role does not override', () => {
		const project = createProject({
			sessionBackend: { kind: 'pi', model: 'claude-sonnet-4' },
		});

		const result = resolveAgentConfig(project);

		assert.equal(result.model, 'claude-sonnet-4');
	});

	test('backendKind prefers role override', () => {
		const project = createProject({
			sessionBackend: { kind: 'pi' },
		});
		const role = createRole({
			agentConfig: { backendKind: 'agent-sdk' },
		});

		const result = resolveAgentConfig(project, role);

		assert.equal(result.backendKind, 'agent-sdk');
	});
});

describe('resolveAgentConfigForRun', () => {
	test('looks up role definition from run roleName', () => {
		const project = createProject();
		const role = createRole({
			roleName: 'reviewer',
			agentConfig: { aspTarget: 'reviewer' },
		});
		const run = { roleName: 'reviewer' } as Run;

		const result = resolveAgentConfigForRun(run, project, (name) =>
			name === 'reviewer' ? role : undefined,
		);

		assert.deepEqual(result.aspTarget, {
			projectPath: project.rootDir,
			target: 'reviewer',
		});
	});
});
