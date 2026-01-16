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
	let model: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5' = 'opus';
	if (
		(backend?.kind === 'agent-sdk' || backend?.kind === 'agent-sdk-session') &&
		backend.model &&
		backend.model !== 'inherit'
	) {
		model = backend.model;
	}
	if (overrides?.model) {
		model = overrides.model;
	}

	// Get allowed tools
	let allowedTools: string[] | undefined;
	if (
		(backend?.kind === 'agent-sdk' || backend?.kind === 'agent-sdk-session') &&
		backend.allowedTools?.length
	) {
		allowedTools = backend.allowedTools;
	}
	if (allowedTools && !allowedTools.includes('Skill')) {
		allowedTools = [...allowedTools, 'Skill'];
	}

	// Get cwd
	let cwd = project.rootDir;
	if (
		(backend?.kind === 'agent-sdk' || backend?.kind === 'agent-sdk-session') &&
		backend.cwdMode === 'rex_state_dir'
	) {
		// TODO: Support rex_state_dir mode
		cwd = project.rootDir;
	}

	// Get custom system prompt
	let systemPrompt: string | undefined;
	if (
		(backend?.kind === 'agent-sdk' || backend?.kind === 'agent-sdk-session') &&
		backend.systemPrompt
	) {
		systemPrompt = backend.systemPrompt;
	}

	return {
		projectId: project.projectId,
		cwd,
		model,
		allowedTools,
		systemPrompt,
	};
}
