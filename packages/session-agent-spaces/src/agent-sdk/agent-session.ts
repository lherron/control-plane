import type { ProjectConfig, ProjectId } from '@lherron/shared';
import {
	AgentSession as ExecutionAgentSession,
	type AgentSessionConfig as ExecutionAgentSessionConfig,
	type AgentSessionState as ExecutionAgentSessionState,
} from 'spaces-execution';
import type { HookEventBusAdapter } from './hooks-bridge.js';

/**
 * Configuration for an agent session.
 */
export interface AgentSessionConfig extends Omit<ExecutionAgentSessionConfig, 'ownerId'> {
	projectId: ProjectId;
}

/**
 * State of an agent session.
 */
export type AgentSessionState = ExecutionAgentSessionState;

/**
 * Manages a single Claude Agent SDK session for a project.
 *
 * Each project gets one AgentSession that:
 * - Owns the SDK query iterator
 * - Accepts user prompts via the prompt queue
 * - Streams outputs and hook callbacks back to the control plane
 */
export class AgentSession extends ExecutionAgentSession {
	constructor(
		config: AgentSessionConfig,
		hookEventBus: HookEventBusAdapter,
		opts?: { onSdkSessionId?: (sdkSessionId: string) => void },
	) {
		const { projectId, ...rest } = config;
		const executionConfig: ExecutionAgentSessionConfig = {
			...rest,
			ownerId: projectId,
		};
		super(executionConfig, hookEventBus, opts);
	}
}

/**
 * Resolve agent session configuration from project config.
 */
export function resolveSessionConfig(
	project: ProjectConfig,
	overrides?: { model?: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5' },
): AgentSessionConfig {
	const backend = project.sessionBackend;

	// Get model (default to opus)
	// ASP backend stores model as a free-form string (e.g., 'api/opus-4-5', 'claude/sonnet-4')
	// We extract the model tier from it if possible, otherwise default to opus
	let model: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5' = 'opus';
	if (backend?.kind === 'asp' && backend.model) {
		// Try to extract model tier from ASP model string
		const modelStr = backend.model.toLowerCase();
		if (modelStr.includes('haiku')) {
			model = 'haiku';
		} else if (modelStr.includes('sonnet')) {
			model = 'sonnet';
		} else if (modelStr.includes('opus-4-5') || modelStr.includes('opus-4.5')) {
			model = 'opus-4-5';
		} else if (modelStr.includes('opus')) {
			model = 'opus';
		}
	}
	if (overrides?.model) {
		model = overrides.model;
	}

	// Allowed tools are no longer configured in SessionBackendConfig
	// ASP handles tool configuration internally
	const allowedTools: string[] | undefined = undefined;

	// CWD always uses project.rootDir
	// ASP handles working directory configuration internally
	const cwd = project.rootDir;

	// System prompt is no longer configured in SessionBackendConfig
	// ASP handles system prompt configuration internally
	const systemPrompt: string | undefined = undefined;

	return {
		projectId: project.projectId,
		cwd,
		model,
		allowedTools,
		systemPrompt,
	};
}
