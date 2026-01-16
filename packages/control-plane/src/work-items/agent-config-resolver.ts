import type {
	ProjectConfig,
	RoleDefinition,
	Run,
	SessionBackendKind,
	WorkItemRoleName,
} from '@lherron/shared';

export interface ResolvedAgentConfig {
	aspTarget?: { projectPath: string; target: string };
	model?: string;
	backendKind?: SessionBackendKind;
}

/**
 * Resolve agent configuration from role and project.
 * Called at materialization time, not stored on Run.
 */
export function resolveAgentConfig(
	project: ProjectConfig,
	role?: RoleDefinition,
): ResolvedAgentConfig {
	const result: ResolvedAgentConfig = {};

	const targetName = role?.agentConfig?.aspTarget ?? project.aspTarget?.target;
	if (targetName) {
		result.aspTarget = {
			projectPath: project.aspTarget?.projectPath ?? project.rootDir,
			target: targetName,
		};
	}

	const roleModel = role?.agentConfig?.model;
	if (roleModel) {
		result.model = roleModel;
	} else if (project.sessionBackend?.kind === 'asp' && project.sessionBackend.model) {
		// ASP backend has a free-form model string
		result.model = project.sessionBackend.model;
	}

	result.backendKind = role?.agentConfig?.backendKind ?? project.sessionBackend?.kind;

	return result;
}

/**
 * Convenience function to resolve from a Run.
 */
export function resolveAgentConfigForRun(
	run: Run,
	project: ProjectConfig,
	getRoleDefinition: (name: WorkItemRoleName) => RoleDefinition | undefined,
): ResolvedAgentConfig {
	const role = run.roleName ? getRoleDefinition(run.roleName) : undefined;
	return resolveAgentConfig(project, role);
}
