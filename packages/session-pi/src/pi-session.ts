import {
	createAgentSession,
	findModel,
	defaultGetApiKey,
	SessionManager,
	type AgentSession,
} from '@mariozechner/pi-coding-agent';
import type { ProjectId } from '@lherron/shared';
import { type PiAgentSessionEvent, mapPiEventToRexEvent } from './event-adapter.js';
import type { EmitRexEvent, PiHookEventBusAdapter } from './pi-backend.js';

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
	/** Custom session path for threaded sessions (overrides default) */
	customSessionPath?: string;
	/** Custom session ID for threaded sessions (CP-canonical sessionId) */
	customSessionId?: string;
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
 * without Rex permission gating. Use the agent-sdk backend for full permission support.
 */
export class PiSession {
	private state: PiSessionState = 'idle';
	private lastActivityAt: number = Date.now();
	private sessionId: string;
	private currentRunId?: string;

	// Pi session components (set during start)
	private agentSession: AgentSession | null = null;
	private unsubscribe?: () => void;

	constructor(
		private readonly config: PiSessionConfig,
		private readonly hookEventBus: PiHookEventBusAdapter,
		private readonly emitRexEvent: EmitRexEvent,
	) {
		// Use CP-canonical sessionId if provided, otherwise generate one
		this.sessionId = config.customSessionId ?? `pi-${config.projectId}-${Date.now()}`;
	}

	/**
	 * Start the pi session.
	 */
	async start(): Promise<void> {
		if (this.state !== 'idle') {
			throw new Error(`Cannot start session in state: ${this.state}`);
		}

		try {
			// Find model if specified
			let model = undefined;
			if (this.config.model && this.config.provider) {
				const result = findModel(this.config.provider, this.config.model);
				if (result.error) {
					console.warn(`[session-pi] Model lookup warning: ${result.error}`);
				}
				model = result.model ?? undefined;
			}

			// Determine session manager based on config
			// Use custom session path if provided (for threaded sessions),
			// otherwise use default cwd-based path
			let sessionManager;
			if (!this.config.persistSessions) {
				sessionManager = SessionManager.inMemory();
			} else if (this.config.customSessionPath) {
				// Use custom path for session-specific persistence
				sessionManager = SessionManager.create(this.config.customSessionPath);
			} else {
				// Default: use project cwd
				sessionManager = SessionManager.create(this.config.cwd);
			}

			// Create the agent session using the SDK factory
			const { session } = await createAgentSession({
				cwd: this.config.cwd,
				model,
				thinkingLevel: this.mapThinkingLevel(this.config.thinkingLevel),
				getApiKey: defaultGetApiKey(),
				additionalCustomToolPaths: this.config.additionalTools,
				sessionManager,
			});

			this.agentSession = session;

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
		if (this.state !== 'running' || !this.agentSession) {
			throw new Error(`Cannot send prompt in state: ${this.state}`);
		}

		this.lastActivityAt = Date.now();
		this.state = 'streaming';

		try {
			// Use CP's runId if provided, otherwise generate one
			this.currentRunId = runId ?? `run-${Date.now()}`;

			// Call pi's prompt method
			await this.agentSession.prompt(text);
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
		if (this.agentSession) {
			this.agentSession.abort();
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
		if (!this.agentSession) {
			console.warn('[session-pi] AgentSession not available');
			return;
		}

		this.unsubscribe = this.agentSession.subscribe((event) => {
			this.lastActivityAt = Date.now();

			// Cast SDK event to our local type for the event adapter
			const piEvent = event as PiAgentSessionEvent;

			// Map pi event to Rex event(s)
			const rexEvents = mapPiEventToRexEvent(piEvent, this.config.projectId, this.currentRunId);

			// Emit each Rex event
			for (const rexEvent of rexEvents) {
				this.emitRexEvent(this.config.projectId, rexEvent, this.currentRunId);
			}

			// Also emit hooks for tool lifecycle events (for legacy compatibility)
			this.emitHookForEvent(piEvent);
		});
	}

	/**
	 * Emit hooks for pi events (legacy compatibility with hook-based systems).
	 * Includes session_id for proper session-scoped routing.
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
					session_id: this.sessionId,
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
					session_id: this.sessionId,
				});
				break;

			case 'agent_end':
				this.hookEventBus.emitHook(this.config.projectId, {
					hook_event_name: 'Stop',
					cwd: this.config.cwd,
					session_id: this.sessionId,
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
