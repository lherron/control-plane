/**
 * SidecarShim types for loading external content/composition repos.
 *
 * The shim is used to load rex-only content (personas, skills, hooks, tools)
 * that is applied only to rex project runs. Control-plane remains the system
 * of record for all catalog persistence.
 */

import type { Persona } from './types.js';

/**
 * Context passed to shim during initialization.
 */
export interface ShimContext {
	cp: {
		stateDir: string;
		logDir: string;
		version?: string;
	};
}

/**
 * Request to resolve project-specific content from the shim.
 */
export interface ResolveProjectRequest {
	projectId: string;
	/** Current process env (post-CP config normalization) for project-aware decisions. */
	env: Record<string, string>;
}

/**
 * Skill provided by the shim (ephemeral, not persisted to CP catalogs).
 */
export interface ShimSkill {
	name: string;
	description: string;
	markdown: string;
	enabled?: boolean;
	priority?: number;
	scope?: 'run' | 'session';
}

/**
 * Hook provided by the shim (ephemeral, not persisted to CP catalogs).
 */
export interface ShimHook {
	name: string;
	events: string[];
	typescript: string;
	enabled?: boolean;
	priority?: number;
	scope?: 'run' | 'session';
}

/**
 * Tool provided by the shim (ephemeral, not persisted to CP catalogs).
 */
export interface ShimTool {
	name: string;
	description: string;
	schema: Record<string, unknown>;
	typescript: string;
	enabled?: boolean;
	priority?: number;
	scope?: 'run' | 'session';
}

/**
 * Prompt patch for composing prompts at runtime.
 */
export interface ShimPromptPatch {
	type: 'append' | 'prepend' | 'replace' | 'section-replace' | 'regex';
	target?: 'basePrompt' | 'contextFiles' | 'skills' | 'composedPrompt' | 'userPrompt';
	content?: string;
	pattern?: string;
	replacement?: string;
	section?: string;
	scope?: 'run' | 'session';
	ttlMs?: number;
}

/**
 * Triage (master) configuration from shim.
 */
export interface ShimTriageConfig {
	enabled: boolean;
	mode: 'rules' | 'llm' | 'hybrid';
	triageModel?: string;
	alwaysHandlePatterns?: string[];
	neverHandlePatterns?: string[];
	triageMaster?: {
		model?: string;
		provider?: string;
		maxTokens?: number;
	};
}

/**
 * Result of resolving project content from the shim.
 */
export interface ResolveProjectResult {
	/** Optional persona overrides for rex-only runs. */
	personas?: {
		triageMaster?: Persona;
		agentBlaster?: Persona;
	};
	/** Optional triage config overrides for rex-only runs. */
	triage?: ShimTriageConfig;
	/**
	 * Rex-only code that is applied only to rex runs.
	 * This is NOT written to CP catalogs.
	 */
	code?: {
		skills?: ShimSkill[];
		hooks?: ShimHook[];
		tools?: ShimTool[];
	};
	/** Prompt-level composition for rex runs (memories, guardrails, etc). */
	promptPatches?: ShimPromptPatch[];
	/** Extra env vars to pass down to session backends for rex runs. */
	envPatch?: Record<string, string>;
}

/**
 * SidecarShim interface for loading external content repos.
 *
 * The shim is loaded at control-plane startup and used to resolve
 * project-specific content for rex runs.
 */
export interface SidecarShim {
	/** Required identifier for the shim (e.g., "rex"). Used for audit/logging. */
	name: string;
	/** Optional version string. */
	version?: string;

	/**
	 * Initialize the shim with control-plane context.
	 * Called once at startup.
	 */
	init?(ctx: ShimContext): Promise<void>;

	/**
	 * Resolve project-specific content.
	 * Called for each run when projectId matches CP_REX_PROJECT_ID.
	 */
	resolveProject(req: ResolveProjectRequest): Promise<ResolveProjectResult>;

	/**
	 * Cleanup resources when control-plane shuts down.
	 */
	dispose?(): Promise<void>;
}
