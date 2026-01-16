import type { RoleDefinition, WorkItemRoleName } from '@lherron/shared';

const roleDefinitions: ReadonlyArray<RoleDefinition> = Object.freeze([
	{
		roleName: 'coordinator',
		description: 'Coordinates work item runs and delegates roles',
		allowedRunKinds: ['coord'],
		capabilities: {
			repoAccess: 'read',
			wrkqMutations: 'comment_only',
			canSpawnRoles: true,
		},
		agentConfig: {
			aspTarget: 'coordinator',
			model: 'sonnet',
		},
	},
	{
		roleName: 'triager',
		description: 'Triages tasks and sets initial state',
		allowedRunKinds: ['triage', 'investigate'],
		lockRequirements: [{ resource: 'wrkq_task_write', mode: 'exclusive' }],
		capabilities: {
			repoAccess: 'read',
			wrkqMutations: 'state_transitions',
		},
		allowedWrkqTransitions: [
			{ from: 'draft', to: 'open' },
			{ from: 'draft', to: 'cancelled' },
		],
		agentConfig: {
			aspTarget: 'triager',
			model: 'sonnet',
		},
	},
	{
		roleName: 'implementer',
		description: 'Implements changes and resolves tasks',
		allowedRunKinds: ['implement', 'fix', 'refactor'],
		lockRequirements: [{ resource: 'repo_write', mode: 'exclusive' }],
		capabilities: {
			repoAccess: 'write',
			wrkqMutations: 'state_transitions',
		},
		allowedWrkqTransitions: [
			{ from: 'open', to: 'in_progress' },
			{ from: 'in_progress', to: 'completed' },
			{ from: 'open', to: 'blocked' },
			{ from: 'in_progress', to: 'blocked' },
		],
		agentConfig: {
			aspTarget: 'implementer',
			model: 'opus',
		},
	},
	{
		roleName: 'reviewer',
		description: 'Reviews changes and provides feedback',
		allowedRunKinds: ['review'],
		lockRequirements: [{ resource: 'repo_read', mode: 'shared' }],
		capabilities: {
			repoAccess: 'read',
			wrkqMutations: 'comment_only',
		},
		agentConfig: {
			aspTarget: 'reviewer',
			model: 'sonnet',
		},
	},
	{
		roleName: 'tester',
		description: 'Validates behavior and reports test outcomes',
		allowedRunKinds: ['test'],
		lockRequirements: [{ resource: 'repo_read', mode: 'shared' }],
		capabilities: {
			repoAccess: 'read',
			wrkqMutations: 'comment_only',
		},
		agentConfig: {
			aspTarget: 'tester',
			model: 'sonnet',
		},
	},
]);

const roleMap = new Map<WorkItemRoleName, RoleDefinition>(
	roleDefinitions.map((role) => [role.roleName, role]),
);

export function listRoleDefinitions(): ReadonlyArray<RoleDefinition> {
	return roleDefinitions;
}

export function getRoleDefinition(roleName: WorkItemRoleName): RoleDefinition | undefined {
	return roleMap.get(roleName);
}

export function listRoleNames(): WorkItemRoleName[] {
	return roleDefinitions.map((role) => role.roleName);
}
