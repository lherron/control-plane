import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RexSessionEvent,
	RunId,
	RunKind,
	SessionBackend,
	SessionId,
	SessionRecord,
	SessionStatus,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });
/**
 * ASP Client Backend - Uses the public createAgentSpacesClient API.
 *
 * This backend replaces the old internal routing through AgentSDKBackend/PiSessionBackend
 * with a single path through the ASP client's runTurn method.
 *
 * Key responsibilities:
 * - Build SpaceSpec from project config (aspTarget or agentSpaces)
 * - Map AgentEvent from ASP client to RexSessionEvent
 * - Persist harnessSessionId after first turn for session continuity
 * - Pass harnessSessionId on subsequent turns
 */
import type {
	AgentSpacesClient,
	AgentEvent as AspAgentEvent,
	HarnessCapabilities,
	RunTurnRequest,
	SpaceSpec,
} from 'agent-spaces';
import { createAgentSpacesClient } from 'agent-spaces';

/**
 * Maps ASP's AgentEvent to Rex's RexSessionEvent.
 * ASP event types differ from Rex event types and need adaptation.
 * Exported for testing.
 */
export function mapAspEventToRexEvent(
	event: AspAgentEvent,
	projectId: ProjectId,
	runId: string | undefined,
): RexSessionEvent[] {
	const events: RexSessionEvent[] = [];

	switch (event.type) {
		case 'state':
			// State events indicate session state changes - map to notices
			if (event.state === 'running') {
				events.push({
					type: 'notice',
					level: 'info',
					message: 'Agent session running',
					projectId,
					runId,
				});
			} else if (event.state === 'error') {
				events.push({
					type: 'notice',
					level: 'error',
					message: 'Agent session error',
					projectId,
					runId,
				});
			}
			// 'complete' state is handled by the 'complete' event type
			break;

		case 'message':
			// Full message events - emit as message_start + message_end
			if (event.role === 'user') {
				events.push({
					type: 'message_start',
					message: {
						role: 'user',
						content: event.content,
					},
					payload: event.payload,
				});
				events.push({
					type: 'message_end',
					message: {
						role: 'user',
						content: event.content,
					},
					payload: event.payload,
				});
			} else {
				// Assistant messages - emit full message
				events.push({
					type: 'message_start',
					message: {
						role: 'assistant',
						content: event.content,
					},
					payload: event.payload,
				});
				events.push({
					type: 'message_end',
					message: {
						role: 'assistant',
						content: event.content,
					},
					payload: event.payload,
				});
			}
			break;

		case 'message_delta':
			// Streaming text deltas
			events.push({
				type: 'message_update',
				textDelta: event.delta,
				payload: event.payload,
			});
			break;

		case 'tool_call':
			// Tool execution started
			events.push({
				type: 'tool_execution_start',
				toolUseId: event.toolUseId,
				toolName: event.toolName,
				input: (event.input as Record<string, unknown>) ?? {},
				payload: event.payload,
				...(event.parentToolUseId ? { parentToolUseId: event.parentToolUseId } : {}),
			});
			break;

		case 'tool_result':
			// Tool execution completed
			events.push({
				type: 'tool_execution_end',
				toolUseId: event.toolUseId,
				toolName: event.toolName,
				result: {
					content: [
						{
							type: 'text',
							text: typeof event.output === 'string' ? event.output : JSON.stringify(event.output),
						},
					],
				},
				isError: event.isError,
				payload: event.payload,
				...(event.parentToolUseId ? { parentToolUseId: event.parentToolUseId } : {}),
			});
			break;

		case 'log':
			// Log events map to notices
			events.push({
				type: 'notice',
				level: event.level === 'debug' ? 'info' : event.level,
				message: event.message,
				projectId,
				runId,
			});
			break;

		case 'complete':
			// Complete event indicates turn completion
			if (event.result.success) {
				events.push({
					type: 'run_completed',
					runId: runId as RunId,
					projectId,
					completedAt: Date.now(),
					finalOutput: event.result.finalOutput,
				});
			} else {
				events.push({
					type: 'run_failed',
					runId: runId as RunId,
					projectId,
					failedAt: Date.now(),
					error: {
						code: event.result.error?.code ?? 'unknown_error',
						message: event.result.error?.message ?? 'Unknown error occurred',
					},
				});
			}
			break;
	}

	return events;
}

/**
 * Builds a SpaceSpec from project configuration.
 * Per spec: If aspTarget is set, use target format; otherwise use spaces array.
 * Exported for testing.
 */
export function buildSpaceSpec(
	project: ProjectConfig,
	overrideTargetName?: string,
): SpaceSpec | null {
	const targetName = overrideTargetName ?? project.aspTarget?.targetName;
	if (targetName) {
		// Target-based spec: targetDir is derived from project.rootDir
		const spec: SpaceSpec = {
			target: {
				targetName,
				targetDir: project.rootDir,
			},
		};
		log.debug('asp.buildSpaceSpec.target', {
			message: 'Built target-based SpaceSpec',
			data: {
				projectId: project.projectId,
				targetName,
				targetDir: project.rootDir,
				source: overrideTargetName ? 'override' : 'project.aspTarget',
			},
		});
		return spec;
	}

	if (project.agentSpaces && project.agentSpaces.length > 0) {
		// Spaces array spec
		const spec: SpaceSpec = {
			spaces: project.agentSpaces,
		};
		log.debug('asp.buildSpaceSpec.spaces', {
			message: 'Built spaces-based SpaceSpec',
			data: {
				projectId: project.projectId,
				spaces: project.agentSpaces,
			},
		});
		return spec;
	}

	// No space configuration - return null to indicate no ASP spaces
	log.debug('asp.buildSpaceSpec.null', {
		message: 'No ASP configuration found for project',
		data: {
			projectId: project.projectId,
			aspTarget: project.aspTarget ?? null,
			agentSpaces: project.agentSpaces ?? null,
		},
	});
	return null;
}

/**
 * Maps short model names to their full harness-compatible equivalents.
 * The harness expects "claude/opus" but legacy configs may use "opus".
 */
const MODEL_NAME_ALIASES: Record<string, string> = {
	opus: 'claude/opus',
	sonnet: 'claude/sonnet',
	haiku: 'claude/haiku',
	'opus-4-5': 'claude/claude-opus-4-5',
	'claude-opus-4-5': 'claude/claude-opus-4-5',
};

/**
 * Normalize a model name to its harness-compatible form.
 * If the name is already in full format (contains '/'), it's returned unchanged.
 * Short names are mapped via MODEL_NAME_ALIASES.
 */
function normalizeModelName(model: string | undefined): string | undefined {
	if (!model) return model;
	if (model.includes('/')) return model; // Already in full format
	return MODEL_NAME_ALIASES[model] ?? model;
}

/** Event emitter function type */
export type EmitRexEvent = (
	projectId: ProjectId,
	event: RexSessionEvent,
	runId?: string,
	sessionId?: SessionId,
) => void;

/** Function to update harnessSessionId on a session record */
export type UpdateHarnessSessionId = (sessionId: SessionId, harnessSessionId: string) => void;

/** Configuration for ASP client backend */
export interface AspClientBackendConfig {
	/** ASP home directory (defaults to CP_SPACES_HOME or ASP_HOME or ~/.asp) */
	aspHome: string;
	/** Default harness to use when not specified (default: 'agent-sdk') */
	defaultHarness?: string;
	/** Default model to use when not specified */
	defaultModel?: string;
}

/** Function to clear harnessSessionId on a session record (for harness_session_not_found recovery) */
export type ClearHarnessSessionId = (sessionId: SessionId) => void;

/** Dependencies for ASP client backend */
export interface AspClientBackendDeps {
	/** Get project configuration by ID */
	getProject: (projectId: ProjectId) => ProjectConfig | undefined;
	/** Get session record by ID */
	getSession?: (sessionId: SessionId) => SessionRecord | undefined;
	/** Emit Rex session events to EventHub */
	emitRexEvent: EmitRexEvent;
	/** Update harnessSessionId on session record after first turn */
	updateHarnessSessionId?: UpdateHarnessSessionId;
	/** Clear harnessSessionId on session record (for harness_session_not_found recovery) */
	clearHarnessSessionId?: ClearHarnessSessionId;
	/** Backend configuration */
	config: AspClientBackendConfig;
}

/**
 * ASP Client Backend - Routes all turns through createAgentSpacesClient().
 *
 * This is the new unified backend that replaces the old AgentSDKBackend,
 * AgentSDKSessionBackend, and PiSessionBackend routing.
 */
export class AspClientBackend implements SessionBackend {
	private readonly client: AgentSpacesClient;
	private readonly deps: AspClientBackendDeps;
	/** Cached harness capabilities - populated lazily on first access */
	private capabilities: HarnessCapabilities | null = null;
	/** Promise to prevent concurrent initialization */
	private capabilitiesPromise: Promise<HarnessCapabilities> | null = null;

	constructor(deps: AspClientBackendDeps) {
		this.deps = deps;
		this.client = createAgentSpacesClient();
	}

	/**
	 * Get harness capabilities, caching the result.
	 * Thread-safe: concurrent calls will wait for the same initialization.
	 */
	async getCapabilities(): Promise<HarnessCapabilities> {
		if (this.capabilities) {
			return this.capabilities;
		}

		if (this.capabilitiesPromise) {
			return this.capabilitiesPromise;
		}

		this.capabilitiesPromise = this.client.getHarnessCapabilities().then((caps) => {
			this.capabilities = caps;
			return caps;
		});

		return this.capabilitiesPromise;
	}

	async resolveSpec(spec: SpaceSpec): Promise<Awaited<ReturnType<AgentSpacesClient['resolve']>>> {
		return this.client.resolve({
			aspHome: this.deps.config.aspHome,
			spec,
		});
	}

	async describeSpec(spec: SpaceSpec): Promise<Awaited<ReturnType<AgentSpacesClient['describe']>>> {
		return this.client.describe({
			aspHome: this.deps.config.aspHome,
			spec,
		});
	}

	/**
	 * Validate that the harness and model combination is supported.
	 * Returns an error message if invalid, null if valid.
	 */
	async validateHarnessModel(harness: string, model?: string): Promise<string | null> {
		const caps = await this.getCapabilities();
		const harnessInfo = caps.harnesses.find((h) => h.id === harness);

		if (!harnessInfo) {
			const availableHarnesses = caps.harnesses.map((h) => h.id).join(', ');
			return `Unknown harness '${harness}'. Available harnesses: ${availableHarnesses}`;
		}

		if (model && !harnessInfo.models.includes(model)) {
			const availableModels = harnessInfo.models.join(', ');
			return `Model '${model}' is not supported by harness '${harness}'. Available models: ${availableModels}`;
		}

		return null;
	}

	async ensureStarted(project: ProjectConfig, session?: SessionRecord): Promise<void> {
		// ASP client doesn't require explicit startup - sessions are created implicitly
		// on first runTurn. We just validate the spec can be resolved.
		const sessionTargetName =
			typeof session?.backend?.config?.aspTargetName === 'string'
				? session.backend.config.aspTargetName
				: undefined;
		const spec = buildSpaceSpec(project, sessionTargetName);
		if (!spec) {
			// No space config - nothing to validate
			return;
		}

		const result = await this.client.resolve({
			aspHome: this.deps.config.aspHome,
			spec,
		});

		if (!result.ok) {
			throw new Error(`Failed to resolve space spec: ${result.error?.message ?? 'unknown error'}`);
		}
	}

	async restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void> {
		// ASP handles session state internally. A restart means clearing the harnessSessionId
		// so the next turn creates a new harness session. This is handled by the caller
		// updating the session record.
		// Nothing to do here - the CP caller should clear harnessSessionId if needed.
	}

	async status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus> {
		const project = this.deps.getProject(projectId);
		if (!project) {
			return { projectId, healthy: false, backendKind: 'asp' };
		}

		// Validate spec is resolvable
		const spec = buildSpaceSpec(project);
		if (!spec) {
			// No space config - report healthy with no resolution needed
			return { projectId, healthy: true, backendKind: 'asp' };
		}

		try {
			const result = await this.client.resolve({
				aspHome: this.deps.config.aspHome,
				spec,
			});
			return { projectId, healthy: result.ok, backendKind: 'asp' };
		} catch (error) {
			return { projectId, healthy: false, backendKind: 'asp' };
		}
	}

	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: {
			attachments?: AttachmentRef[];
			env?: Record<string, string>;
			runId?: string;
			sessionId?: SessionId;
			workItemId?: WorkItemId;
			kind?: RunKind;
			role?: WorkItemRoleName;
			model?: string;
			traceId?: string;
			aspTargetName?: string;
			harness?: string;
		},
	): Promise<void> {
		const project = this.deps.getProject(projectId);
		if (!project) {
			throw new Error(`Unknown projectId: ${projectId}`);
		}

		const session =
			opts?.sessionId && this.deps.getSession ? this.deps.getSession(opts.sessionId) : undefined;

		// Build SpaceSpec from project config
		const sessionTargetName =
			typeof session?.backend?.config?.aspTargetName === 'string'
				? session.backend.config.aspTargetName
				: undefined;
		const overrideTargetName = opts?.aspTargetName ?? sessionTargetName;

		log.debug('asp.sendUserPrompt.buildSpec', {
			message: 'Building SpaceSpec for run',
			trace: { projectId, runId: opts?.runId, sessionId: opts?.sessionId },
			data: {
				projectAspTarget: project.aspTarget?.targetName ?? null,
				projectAgentSpaces: project.agentSpaces ?? null,
				sessionTargetName: sessionTargetName ?? null,
				overrideTargetName: overrideTargetName ?? null,
			},
		});

		const spec = buildSpaceSpec(project, overrideTargetName);
		if (!spec) {
			const errorMsg = `Project "${projectId}" has no ASP configuration. Set aspTarget.targetName or agentSpaces in project config. Current config: aspTarget=${JSON.stringify(project.aspTarget)}, agentSpaces=${JSON.stringify(project.agentSpaces)}`;
			log.error('asp.sendUserPrompt.noSpaceConfig', {
				message: errorMsg,
				trace: { projectId, runId: opts?.runId, sessionId: opts?.sessionId },
			});
			throw new Error(errorMsg);
		}

		// Resolve harness from options or project config
		const harness = opts?.harness ?? this.resolveHarness(project);

		// Resolve model from options or project config, normalizing short names
		const model = normalizeModelName(opts?.model) ?? this.resolveModel(project);

		// Validate harness+model combination before calling runTurn
		const validationError = await this.validateHarnessModel(harness, model);
		if (validationError) {
			// Emit run_failed event for model_not_supported
			this.deps.emitRexEvent(
				projectId,
				{
					type: 'run_failed',
					runId: opts?.runId as RunId,
					projectId,
					failedAt: Date.now(),
					error: {
						code: 'model_not_supported',
						message: validationError,
					},
				},
				opts?.runId,
				opts?.sessionId,
			);
			throw new Error(validationError);
		}

		// Get harnessSessionId from session record for resume
		const harnessSessionId = session?.harnessSessionId;

		// Convert attachments to absolute file paths
		// Per spec: attachments are absolute filesystem paths
		// AttachmentRef uses 'url' field for both URLs and file paths
		const attachmentPaths = opts?.attachments
			?.filter((a) => a.kind === 'file' && a.url)
			.map((a) => a.url as string);

		// Track the current harnessSessionId for the closure
		let currentHarnessSessionId = harnessSessionId;

		// Build the event callback
		const onEvent = (event: AspAgentEvent) => {
			// Map ASP events to Rex events and emit
			const rexEvents = mapAspEventToRexEvent(event, projectId, opts?.runId);
			for (const rexEvent of rexEvents) {
				this.deps.emitRexEvent(projectId, rexEvent, opts?.runId, opts?.sessionId);
			}

			// Capture harnessSessionId from events for persistence
			if (event.harnessSessionId && opts?.sessionId && this.deps.updateHarnessSessionId) {
				// Only update if we have a sessionId and the harnessSessionId is new
				if (!currentHarnessSessionId || currentHarnessSessionId !== event.harnessSessionId) {
					this.deps.updateHarnessSessionId(opts.sessionId, event.harnessSessionId);
					currentHarnessSessionId = event.harnessSessionId;
				}
			}
		};

		// Build runTurn request
		const buildRequest = (sessionId?: string): RunTurnRequest => ({
			externalSessionId: opts?.sessionId ?? projectId, // Use sessionId or projectId as fallback
			externalRunId: opts?.runId ?? `run-${Date.now()}`,
			aspHome: this.deps.config.aspHome,
			spec,
			harness,
			model,
			harnessSessionId: sessionId,
			cwd: project.rootDir,
			env: opts?.env,
			prompt: text,
			attachments: attachmentPaths,
			callbacks: { onEvent },
		});

		// Note: run_started event is emitted by RunManager before calling start().
		// This method blocks until the turn completes, so we don't emit here.

		// Execute turn through ASP client with error handling
		const response = await this.executeWithRetry(
			buildRequest(harnessSessionId),
			opts?.sessionId,
			projectId,
			opts?.runId,
			buildRequest,
		);

		// Persist harnessSessionId after successful turn (if not already done via event)
		if (response.harnessSessionId && opts?.sessionId && this.deps.updateHarnessSessionId) {
			if (!currentHarnessSessionId) {
				this.deps.updateHarnessSessionId(opts.sessionId, response.harnessSessionId);
			}
		}

		// Note: run_completed/run_failed events are emitted from the 'complete' event handler
	}

	/**
	 * Execute runTurn with retry logic for harness_session_not_found errors.
	 * If the harness session is not found, clears the harnessSessionId and retries once.
	 */
	private async executeWithRetry(
		request: RunTurnRequest,
		sessionId: SessionId | undefined,
		projectId: ProjectId,
		runId: string | undefined,
		buildRequest: (harnessSessionId?: string) => RunTurnRequest,
	): Promise<Awaited<ReturnType<AgentSpacesClient['runTurn']>>> {
		try {
			return await this.client.runTurn(request);
		} catch (error) {
			// Check if this is a harness_session_not_found error
			if (this.isHarnessSessionNotFoundError(error)) {
				// Clear the harnessSessionId and retry with a fresh session
				if (sessionId && this.deps.clearHarnessSessionId) {
					this.deps.clearHarnessSessionId(sessionId);
				}

				// Emit a notice about the session recovery
				this.deps.emitRexEvent(
					projectId,
					{
						type: 'notice',
						level: 'warn',
						message: 'Harness session not found, creating new session',
						projectId,
						runId,
					},
					runId,
					sessionId,
				);

				// Retry without harnessSessionId (creates new session)
				const retryRequest = buildRequest(undefined);
				return await this.client.runTurn(retryRequest);
			}

			// Re-throw other errors
			throw error;
		}
	}

	/**
	 * Check if an error is a harness_session_not_found error.
	 */
	private isHarnessSessionNotFoundError(error: unknown): boolean {
		if (error && typeof error === 'object') {
			// Check for error code in the error object
			if ('code' in error && error.code === 'harness_session_not_found') {
				return true;
			}
			// Check for error code in nested error property
			if ('error' in error && typeof error.error === 'object' && error.error !== null) {
				const nestedError = error.error as Record<string, unknown>;
				if (nestedError.code === 'harness_session_not_found') {
					return true;
				}
			}
			// Check for error message containing the error type
			if ('message' in error && typeof error.message === 'string') {
				if (error.message.includes('harness_session_not_found')) {
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * Resolve the harness to use from project config.
	 */
	private resolveHarness(project: ProjectConfig): string {
		const config = project.sessionBackend;
		if (config?.kind === 'asp' && config.harness) {
			return config.harness;
		}
		return this.deps.config.defaultHarness ?? 'agent-sdk';
	}

	/**
	 * Resolve the model to use from project config.
	 * Normalizes short model names to their harness-compatible equivalents.
	 */
	private resolveModel(project: ProjectConfig): string | undefined {
		const config = project.sessionBackend;
		if (config?.kind === 'asp' && config.model) {
			return normalizeModelName(config.model);
		}
		return normalizeModelName(this.deps.config.defaultModel);
	}
}
