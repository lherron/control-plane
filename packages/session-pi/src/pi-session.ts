import { mkdirSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import type { Agent } from '@mariozechner/pi-agent-core';
import type { ProjectId } from '@rex/shared';
import { type PiAgentSessionEvent, mapPiEventToRexEvent } from './event-adapter.js';
import type { EmitRexEvent, PiHookEventBusAdapter } from './pi-backend.js';

/**
 * Wrap tools to resolve relative paths against the project's cwd.
 * Pi-coding-agent tools use process.cwd() by default, which is wrong for Rex
 * since the CP runs from a different directory than the project.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wrapToolsWithCwd(tools: any[], cwd: string): any[] {
	return tools.map((tool) => {
		// Create a wrapped execute function
		const originalExecute = tool.execute;

		const wrappedExecute = async (
			toolCallId: string,
			args: Record<string, unknown>,
			signal?: AbortSignal,
			onUpdate?: unknown,
		) => {
			// Clone args to avoid mutating the original
			const resolvedArgs = { ...args };

			// Resolve 'path' parameter if present and relative
			if (typeof resolvedArgs.path === 'string' && !isAbsolute(resolvedArgs.path)) {
				// Expand ~ to home directory first
				const pathValue = resolvedArgs.path;
				if (pathValue === '~' || pathValue.startsWith('~/')) {
					// Let the original tool handle ~ expansion
				} else {
					// Resolve relative path against project cwd
					resolvedArgs.path = resolve(cwd, pathValue);
				}
			}

			// Also handle bash commands that might reference relative paths
			// (This is best-effort; bash is complex)
			if (tool.name === 'bash' && typeof resolvedArgs.command === 'string') {
				// Prepend cd to the project directory
				resolvedArgs.command = `cd ${JSON.stringify(cwd)} && ${resolvedArgs.command}`;
			}

			return originalExecute.call(tool, toolCallId, resolvedArgs, signal, onUpdate);
		};

		// Return a new tool with the wrapped execute
		return {
			...tool,
			execute: wrappedExecute,
		};
	});
}

/**
 * Configuration for creating a pi session.
 */
export interface PiSessionConfig {
	projectId: ProjectId;
	cwd: string;
	model?: string;
	provider?: string;
	thinkingLevel?: 'none' | 'low' | 'medium' | 'high';
	additionalTools?: string[];
	persistSessions?: boolean;
	stateDir?: string;
}

/**
 * State of a pi session.
 */
export type PiSessionState = 'idle' | 'running' | 'streaming' | 'stopped' | 'error';

/**
 * Wraps pi-coding-agent's AgentSession for Rex integration.
 *
 * This class:
 * - Creates and manages a pi AgentSession
 * - Subscribes to pi's event stream and forwards to Rex's EventHub
 * - Emits hooks for tool events (for legacy compatibility)
 * - Tracks session state and health
 *
 * KNOWN LIMITATION - Permission Gating:
 * Currently, pi tools execute before Rex's permission system can block them.
 * The emitHookForEvent() method emits hooks AFTER pi has already started/finished
 * tool execution, so Rex permission decisions can't prevent the action in time.
 *
 * Full permission integration would require:
 * 1. Wrapping pi tools with permission checks, or
 * 2. Using a pi pre-tool hook (if exposed) to block until Rex decision
 * 3. Returning a tool error result to the LLM if permission is denied
 *
 * For now, the pi backend operates in a "trusted mode" where tools execute
 * without Rex permission gating. Use the agents-sdk backend for full permission support.
 */
export class PiSession {
	private state: PiSessionState = 'idle';
	private lastActivityAt: number = Date.now();
	private sessionId: string;
	private currentRunId?: string;

	// Pi session components (set during start)
	private agentSession: unknown = null;
	private unsubscribe?: () => void;

	constructor(
		private readonly config: PiSessionConfig,
		private readonly hookEventBus: PiHookEventBusAdapter,
		private readonly emitRexEvent: EmitRexEvent,
	) {
		this.sessionId = `pi-${config.projectId}-${Date.now()}`;
	}

	/**
	 * Start the pi session.
	 */
	async start(): Promise<void> {
		if (this.state !== 'idle') {
			throw new Error(`Cannot start session in state: ${this.state}`);
		}

		try {
			// Dynamically import pi packages to avoid build-time dependency issues
			const piAgentCore: typeof import('@mariozechner/pi-agent-core') = await import(
				'@mariozechner/pi-agent-core',
			);
			const piCodingAgent: typeof import('@mariozechner/pi-coding-agent') = await import(
				'@mariozechner/pi-coding-agent',
			);

			// Get available models
			const { models: availableModels, error: modelsError } =
				await piCodingAgent.getAvailableModels();
			if (modelsError) {
				throw new Error(`Failed to get available models: ${modelsError}`);
			}
			const requestedModel = this.config.model;
			const requestedProvider = this.config.provider;

			let model = availableModels.find((m) => {
				if (requestedModel && requestedProvider) {
					return m.id === requestedModel && m.provider === requestedProvider;
				}
				if (requestedModel) {
					return m.id === requestedModel;
				}
				if (requestedProvider) {
					return m.provider === requestedProvider;
				}
				return false;
			});

			if (!model && availableModels.length > 0) {
				model = availableModels[0];
			}
			if (!model) {
				throw new Error('No models available. Check your API keys.');
			}

			// NOTE: We intentionally do NOT call process.chdir() here because:
			// - It affects the entire Node process, causing races in multi-project/multi-run scenarios
			// - Pi tools should respect the cwd from the system prompt context
			// - If tools require absolute paths, we include cwd in the system prompt
			// Future improvement: use worker threads or spawn processes for full isolation

			// Create session manager for persistence
			// SessionManager(continueSession?: boolean, customSessionPath?: string)
			const continueSession = this.config.persistSessions ?? true;
			const customSessionPath = this.config.stateDir
				? `${this.config.stateDir}/pi/${this.config.projectId}.jsonl`
				: undefined;

			// Ensure state directory exists before SessionManager tries to write
			if (this.config.stateDir) {
				mkdirSync(`${this.config.stateDir}/pi`, { recursive: true });
			}

			const sessionManager = new piCodingAgent.SessionManager(continueSession, customSessionPath);

			// Create settings manager
			const settingsBaseDir = this.config.stateDir ? `${this.config.stateDir}/pi` : undefined;
			const settingsManager = new piCodingAgent.SettingsManager(settingsBaseDir);

			// Create the agent with coding tools.
			// Use pi-coding-agent's getApiKeyForModel so OAuth resolution matches AgentSession.prompt validation.
			// We'll use the default coding tools since we can't easily integrate Rex's permission system
			// at the tool level without more complex wrapping.
			let agent: Agent;
			const transport = new piAgentCore.ProviderTransport({
				getApiKey: async (_provider: string) => {
					const currentModel = agent.state.model;
					if (!currentModel) {
						throw new Error('No model selected');
					}

					const apiKey = await piCodingAgent.getApiKeyForModel(currentModel);
					if (!apiKey) {
						throw new Error(`No API key found for ${currentModel.provider}.`);
					}

					return apiKey;
				},
			});

			// Wrap tools to resolve relative paths against project cwd
			const wrappedTools = wrapToolsWithCwd(piCodingAgent.codingTools, this.config.cwd);

			agent = new piAgentCore.Agent({
				initialState: {
					systemPrompt: this.getSystemPrompt(),
					model,
					tools: wrappedTools,
					thinkingLevel: this.mapThinkingLevel(this.config.thinkingLevel),
				},
				messageTransformer: piCodingAgent.messageTransformer,
				queueMode: settingsManager.getQueueMode(),
				transport,
			});

			// Create the agent session
			this.agentSession = new piCodingAgent.AgentSession({
				agent,
				sessionManager,
				settingsManager,
			});

			// Subscribe to events and forward to Rex
			this.subscribeToEvents();

			this.state = 'running';
			this.lastActivityAt = Date.now();
		} catch (error) {
			this.state = 'error';
			throw error;
		}
	}

	/**
	 * Send a prompt to the pi session.
	 * @param text The prompt text
	 * @param runId The CP-assigned run ID to correlate events with
	 */
	async sendPrompt(text: string, runId?: string): Promise<void> {
		if (this.state !== 'running') {
			throw new Error(`Cannot send prompt in state: ${this.state}`);
		}

		this.lastActivityAt = Date.now();
		this.state = 'streaming';

		try {
			// Use CP's runId if provided, otherwise generate one
			this.currentRunId = runId ?? `run-${Date.now()}`;

			// Call pi's prompt method
			const session = this.agentSession as { prompt?: (text: string) => Promise<void> };
			if (session?.prompt) {
				await session.prompt(text);
			} else {
				console.warn('[session-pi] AgentSession.prompt not available');
			}
		} catch (error) {
			console.error('[session-pi] Error in sendPrompt:', error);
			throw error;
		} finally {
			this.state = 'running';
		}
	}

	/**
	 * Stop the pi session.
	 */
	async stop(reason?: string): Promise<void> {
		if (this.state === 'stopped') return;

		// Unsubscribe from events
		if (this.unsubscribe) {
			this.unsubscribe();
			this.unsubscribe = undefined;
		}

		// Abort any running operations
		const session = this.agentSession as { abort?: () => void };
		if (session?.abort) {
			session.abort();
		}

		// Emit a hook for session end
		this.hookEventBus.emitHook(this.config.projectId, {
			hook_event_name: 'SessionEnd',
			reason,
			cwd: this.config.cwd,
		});

		this.state = 'stopped';
	}

	/**
	 * Check if the session is healthy.
	 */
	isHealthy(): boolean {
		return this.state === 'running' || this.state === 'streaming';
	}

	/**
	 * Get the session ID.
	 */
	getSessionId(): string {
		return this.sessionId;
	}

	/**
	 * Get the last activity timestamp.
	 */
	getLastActivityAt(): number {
		return this.lastActivityAt;
	}

	/**
	 * Get the current state.
	 */
	getState(): PiSessionState {
		return this.state;
	}

	/**
	 * Get the system prompt for the coding agent.
	 */
	private getSystemPrompt(): string {
		return `You are a highly skilled coding assistant. You can help with:
- Reading, writing, and editing files
- Running shell commands
- Searching codebases with grep and find
- Debugging and explaining code

Always be helpful, concise, and accurate. When making changes to code, explain what you're doing and why.

Working directory: ${this.config.cwd}`;
	}

	/**
	 * Map Rex thinking level to pi thinking level.
	 * Pi uses "off" instead of "none".
	 */
	private mapThinkingLevel(
		level?: 'none' | 'low' | 'medium' | 'high',
	): 'off' | 'low' | 'medium' | 'high' {
		if (!level || level === 'none') {
			return 'off';
		}
		return level;
	}

	/**
	 * Subscribe to pi's event stream and forward to Rex.
	 */
	private subscribeToEvents(): void {
		const session = this.agentSession as {
			subscribe?: (callback: (event: PiAgentSessionEvent) => void) => () => void;
		};

		if (!session?.subscribe) {
			console.warn('[session-pi] AgentSession.subscribe not available');
			return;
		}

		this.unsubscribe = session.subscribe((event: PiAgentSessionEvent) => {
			this.lastActivityAt = Date.now();

			// Map pi event to Rex event(s)
			const rexEvents = mapPiEventToRexEvent(event, this.config.projectId, this.currentRunId);

			// Emit each Rex event
			for (const rexEvent of rexEvents) {
				this.emitRexEvent(this.config.projectId, rexEvent, this.currentRunId);
			}

			// Also emit hooks for tool lifecycle events (for legacy compatibility)
			this.emitHookForEvent(event);
		});
	}

	/**
	 * Emit hooks for pi events (legacy compatibility with hook-based systems).
	 */
	private emitHookForEvent(event: PiAgentSessionEvent): void {
		switch (event.type) {
			case 'tool_execution_start':
				this.hookEventBus.emitHook(this.config.projectId, {
					hook_event_name: 'PreToolUse',
					tool_name: event.toolName,
					tool_input: event.args,
					tool_use_id: event.toolCallId,
					cwd: this.config.cwd,
				});
				break;

			case 'tool_execution_end':
				this.hookEventBus.emitHook(this.config.projectId, {
					hook_event_name: 'PostToolUse',
					tool_name: event.toolName,
					tool_input: event.args,
					tool_response: event.result,
					tool_use_id: event.toolCallId,
					is_error: event.isError,
					cwd: this.config.cwd,
				});
				break;

			case 'agent_end':
				this.hookEventBus.emitHook(this.config.projectId, {
					hook_event_name: 'Stop',
					cwd: this.config.cwd,
				});
				break;
		}
	}
}

/**
 * Create a new PiSession instance.
 */
export async function createPiSession(
	config: PiSessionConfig,
	hookEventBus: PiHookEventBusAdapter,
	emitRexEvent: EmitRexEvent,
): Promise<PiSession> {
	return new PiSession(config, hookEventBus, emitRexEvent);
}
