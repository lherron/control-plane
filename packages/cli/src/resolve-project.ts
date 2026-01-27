import { loadContext } from './context.js';

/**
 * Resolves the projectId according to the following priority:
 * 1. Explicit --project/-p flag value (highest priority)
 * 2. CP_PROJECT_ID environment variable
 * 3. Persisted CLI context from ~/.ateam/context.json
 *
 * @param explicitProject - Optional projectId provided via CLI flag
 * @returns The resolved projectId
 * @throws Error if no projectId is found from any source
 */
export async function resolveProjectId(explicitProject?: string): Promise<string> {
	// Priority 1: Explicit CLI flag
	if (explicitProject) {
		return explicitProject;
	}

	// Priority 2: Environment variable
	const envProjectId = process.env.CP_PROJECT_ID;
	if (envProjectId) {
		return envProjectId;
	}

	// Priority 3: Persisted CLI context
	const context = await loadContext();
	if (context?.projectId) {
		return context.projectId;
	}

	// No projectId found from any source
	throw new Error('projectId required');
}
