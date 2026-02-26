import { join } from 'node:path';
import { readTargetsToml } from '@lherron/agent-spaces/core';
import type {
	AttachmentRef,
	ContentBlock,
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
 * with a single path through the ASP client's runTurnNonInteractive method.
 *
 * Key responsibilities:
 * - Build SpaceSpec from project config (aspTarget or agentSpaces)
 * - Map AgentEvent from ASP client to RexSessionEvent
 * - Persist continuation key after first turn for session continuity
 * - Pass continuation on subsequent turns
 */
import type {
	AgentSpacesClient,
	AgentEvent as AspAgentEvent,
	HarnessCapabilities,
	HarnessContinuationRef,
	HarnessFrontend,
	ProviderDomain,
	RunTurnInFlightRequest,
	RunTurnNonInteractiveRequest,
	RunTurnNonInteractiveResponse,
	SpaceSpec,
} from '@lherron/agent-spaces/runtime';
import { createAgentSpacesClient } from '@lherron/agent-spaces/runtime';

/**
 * Check if a value looks like a content block (has type property with known value).
 */
function isContentBlockLike(value: unknown): boolean {
	if (typeof value !== 'object' || value === null || !('type' in value)) {
		return false;
	}
	const type = (value as { type: unknown }).type;
	return (
		type === 'text' ||
		type === 'image' ||
		type === 'media_ref' ||
		type === 'tool_use' ||
		type === 'tool_result'
	);
}

/**
 * Check if a value is an array of content blocks.
 */
function isContentBlockArray(value: unknown): boolean {
	return Array.isArray(value) && value.length > 0 && value.every(isContentBlockLike);
}

/**
 * Normalize tool output to content block array format.
 * Handles various input formats:
 * - string: wrap in text block
 * - content block array: use directly
 * - object with .content array: extract content
 * - other: JSON.stringify and wrap in text block
 * Exported for testing.
 */
export function normalizeToolOutput(output: unknown): ContentBlock[] {
	// Handle null/undefined explicitly
	if (output === null || output === undefined) {
		return [{ type: 'text', text: '' }];
	}

	// String output: wrap as text block
	if (typeof output === 'string') {
		return [{ type: 'text', text: output }];
	}

	// Already a content block array: use directly
	if (isContentBlockArray(output)) {
		return output as ContentBlock[];
	}

	// Object with .content property that is a content block array: extract it
	if (
		typeof output === 'object' &&
		'content' in output &&
		isContentBlockArray((output as { content: unknown }).content)
	) {
		return (output as { content: ContentBlock[] }).content;
	}

	// Fallback: JSON.stringify and wrap as text block
	return [{ type: 'text', text: JSON.stringify(output) }];
}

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
					content: normalizeToolOutput(event.output),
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
 * Per spec: use ASP target format.
 * Exported for testing.
 */
export function buildSpaceSpec(
	project: ProjectConfig,
	overrideTargetName?: string,
): SpaceSpec | null {
	// Resolve aspTarget: override > sessionBackend.aspTarget
	const backendAspTarget =
		project.sessionBackend?.kind === 'asp' ? project.sessionBackend.aspTarget : undefined;
	const targetName = overrideTargetName ?? backendAspTarget;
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
				source: overrideTargetName
					? 'override'
					: backendAspTarget
						? 'sessionBackend.aspTarget'
						: 'none',
			},
		});
		return spec;
	}

	// No space configuration - return null to indicate no ASP spaces
	log.debug('asp.buildSpaceSpec.null', {
		message: 'No ASP configuration found for project',
		data: {
			projectId: project.projectId,
			backendKind: project.sessionBackend?.kind ?? null,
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

function mergePrompts(primingPrompt: string | undefined, prompt: string): string {
	const priming = typeof primingPrompt === 'string' ? primingPrompt.trim() : '';
	const hasPrompt = prompt.trim().length > 0;
	if (!priming) return prompt;
	if (!hasPrompt) return priming;
	return `${priming}\n\n${prompt}`;
}

/** Event emitter function type */
export type EmitRexEvent = (
	projectId: ProjectId,
	event: RexSessionEvent,
	runId?: string,
	sessionId?: SessionId,
) => void;

/** Function to update continuation key on a session record */
export type UpdateContinuationKey = (
	sessionId: SessionId,
	provider: ProviderDomain,
	continuationKey: string,
) => void;

/** Configuration for ASP client backend */
export interface AspClientBackendConfig {
	/** ASP home directory (defaults to CP_SPACES_HOME or ASP_HOME or ~/.asp) */
	aspHome: string;
	/** Default harness to use when not specified (default: 'agent-sdk') */
	defaultHarness?: string;
	/** Default model to use when not specified */
	defaultModel?: string;
}

/** Function to clear continuation key on a session record (for continuation_not_found recovery) */
export type ClearContinuationKey = (sessionId: SessionId) => void;

/** Dependencies for ASP client backend */
export interface AspClientBackendDeps {
	/** Get project configuration by ID */
	getProject: (projectId: ProjectId) => ProjectConfig | undefined;
	/** Get session record by ID */
	getSession?: (sessionId: SessionId) => SessionRecord | undefined;
	/** Emit Rex session events to EventHub */
	emitRexEvent: EmitRexEvent;
	/** Update continuation key on session record after first turn */
	updateContinuationKey?: UpdateContinuationKey;
	/** Clear continuation key on session record (for continuation_not_found recovery) */
	clearContinuationKey?: ClearContinuationKey;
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
	/** Sessions that have already received a priming prompt (first turn only) */
	private readonly primedSessions = new Set<string>();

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
	 * Validate that the frontend and model combination is supported.
	 * Returns an error message if invalid, null if valid.
	 *
	 * Note: 'harness' parameter is actually a HarnessFrontend ('agent-sdk', 'pi-sdk'),
	 * not a ProviderDomain ('anthropic', 'openai'). We find the harness that supports
	 * the given frontend, then validate the model.
	 */
	async validateHarnessModel(harness: string, model?: string): Promise<string | null> {
		const caps = await this.getCapabilities();
		// Find harness by checking if frontend is in the harness's frontends array
		const harnessInfo = caps.harnesses.find((h) =>
			h.frontends.includes(harness as HarnessFrontend),
		);

		if (!harnessInfo) {
			const availableFrontends = caps.harnesses.flatMap((h) => h.frontends).join(', ');
			return `Unsupported frontend '${harness}'. Available frontends: ${availableFrontends}`;
		}

		if (model && !harnessInfo.models.includes(model)) {
			const availableModels = harnessInfo.models.join(', ');
			return `Model '${model}' is not supported by frontend '${harness}'. Available models: ${availableModels}`;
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
		// ASP handles session state internally. A restart means clearing the continuation key
		// so the next turn creates a new harness session. This is handled by the caller
		// updating the session record.
		// Nothing to do here - the CP caller should clear the continuation key if needed.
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

	async supportsInFlightInput(projectId: ProjectId, sessionId?: SessionId): Promise<boolean> {
		const project = this.deps.getProject(projectId);
		if (!project) return false;
		const session = sessionId && this.deps.getSession ? this.deps.getSession(sessionId) : undefined;
		const harness = this.resolveHarness(project, session);
		return harness === 'agent-sdk';
	}

	async sendInFlightInput(
		projectId: ProjectId,
		text: string,
		opts?: {
			sessionId?: SessionId;
			runId?: RunId;
			deliveryMode?: 'in_flight_queue' | 'interrupt';
			attachments?: AttachmentRef[];
			env?: Record<string, string>;
		},
	): Promise<void> {
		const project = this.deps.getProject(projectId);
		if (!project) {
			throw new Error(`Unknown projectId: ${projectId}`);
		}
		if (!opts?.sessionId) {
			throw new Error('sessionId is required for in-flight input');
		}
		if (!opts?.runId) {
			throw new Error('runId is required for in-flight input');
		}

		const session = this.deps.getSession ? this.deps.getSession(opts.sessionId) : undefined;
		const harness = this.resolveHarness(project, session);
		if (harness !== 'agent-sdk') {
			throw new Error(`In-flight input is not supported for harness "${harness}"`);
		}
		const attachmentPaths = opts.attachments
			?.filter((attachment) => attachment.kind === 'file' && attachment.url)
			.map((attachment) => attachment.url as string);

		await this.client.queueInFlightInput({
			cpSessionId: opts.sessionId,
			runId: opts.runId,
			prompt: text,
			attachments: attachmentPaths,
		});
	}

	async interruptInFlight(
		projectId: ProjectId,
		opts?: {
			sessionId?: SessionId;
			runId?: RunId;
			reason?: string;
		},
	): Promise<void> {
		const project = this.deps.getProject(projectId);
		if (!project) {
			throw new Error(`Unknown projectId: ${projectId}`);
		}
		if (!opts?.sessionId) {
			throw new Error('sessionId is required for in-flight interrupt');
		}

		await this.client.interruptInFlightTurn({
			cpSessionId: opts.sessionId,
			runId: opts.runId,
			reason: opts.reason,
		});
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
		const sessionTargetName =
			typeof session?.backend?.config?.aspTargetName === 'string'
				? session.backend.config.aspTargetName
				: undefined;

		// Build SpaceSpec from project config
		const overrideTargetName = this.resolveAspTargetName(project, session, opts?.aspTargetName);

		log.debug('asp.sendUserPrompt.buildSpec', {
			message: 'Building SpaceSpec for run',
			trace: { projectId, runId: opts?.runId, sessionId: opts?.sessionId },
			data: {
				backendKind: project.sessionBackend?.kind ?? null,
				backendAspTarget:
					project.sessionBackend?.kind === 'asp'
						? (project.sessionBackend.aspTarget ?? null)
						: null,
				sessionTargetName: sessionTargetName ?? null,
				overrideTargetName: overrideTargetName ?? null,
			},
		});

		const spec = buildSpaceSpec(project, overrideTargetName);
		if (!spec) {
			const backendAspTarget =
				project.sessionBackend?.kind === 'asp' ? project.sessionBackend.aspTarget : undefined;
			const errorMsg = `Project "${projectId}" has no ASP configuration. Set aspTarget on sessionBackend (kind=asp) in project config. Current backend: ${JSON.stringify(project.sessionBackend)}, aspTarget=${backendAspTarget ?? 'null'}`;
			log.error('asp.sendUserPrompt.noSpaceConfig', {
				message: errorMsg,
				trace: { projectId, runId: opts?.runId, sessionId: opts?.sessionId },
			});
			throw new Error(errorMsg);
		}

		// Resolve harness from options or project config
		const harness = opts?.harness ?? this.resolveHarness(project, session);
		// Apply priming prompt only on the first turn of each session
		const sessionKey = opts?.sessionId ?? projectId;
		const isFirstTurn = !this.primedSessions.has(sessionKey);
		let effectivePrompt = text;
		if (harness === 'agent-sdk' && isFirstTurn) {
			effectivePrompt = await this.applyTargetPrimingPrompt(
				project,
				overrideTargetName,
				text,
				opts?.runId,
				opts?.sessionId,
			);
			this.primedSessions.add(sessionKey);
		}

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

		// Get continuation info from session record for resume
		// Note: only use continuation if provider is known ('anthropic' or 'openai'), not 'unknown'
		const sessionProvider = session?.harness?.provider;
		const isKnownProvider = sessionProvider === 'anthropic' || sessionProvider === 'openai';
		const continuation: HarnessContinuationRef | undefined =
			isKnownProvider && session?.harness?.continuationKey
				? { provider: sessionProvider, key: session.harness.continuationKey }
				: undefined;

		// Convert attachments to absolute file paths
		// Per spec: attachments are absolute filesystem paths
		// AttachmentRef uses 'url' field for both URLs and file paths
		const attachmentPaths = opts?.attachments
			?.filter((a) => a.kind === 'file' && a.url)
			.map((a) => a.url as string);

		// Track the current continuation for the closure
		let currentContinuation: HarnessContinuationRef | undefined = continuation;

		// Build the event callback
		const onEvent = (event: AspAgentEvent) => {
			// Map ASP events to Rex events and emit
			const rexEvents = mapAspEventToRexEvent(event, projectId, opts?.runId);
			for (const rexEvent of rexEvents) {
				this.deps.emitRexEvent(projectId, rexEvent, opts?.runId, opts?.sessionId);
			}

			// Capture continuation key from events for persistence
			if (event.continuation?.key && opts?.sessionId && this.deps.updateContinuationKey) {
				// Only update if we have a sessionId and the continuation key is new
				if (!currentContinuation?.key || currentContinuation.key !== event.continuation.key) {
					// Emit continuation_key_observed event for session runtime tracking
					this.deps.emitRexEvent(
						projectId,
						{
							type: 'continuation_key_observed',
							provider: event.continuation.provider,
							continuationKey: event.continuation.key,
						},
						opts?.runId,
						opts.sessionId,
					);
					this.deps.updateContinuationKey(
						opts.sessionId,
						event.continuation.provider,
						event.continuation.key,
					);
					currentContinuation = event.continuation;
				}
			}
		};

		// Build runTurn request payload
		const buildRequest = (cont?: HarnessContinuationRef): RunTurnNonInteractiveRequest => ({
			cpSessionId: opts?.sessionId ?? projectId, // Use sessionId or projectId as fallback
			runId: opts?.runId ?? `run-${Date.now()}`,
			aspHome: this.deps.config.aspHome,
			spec,
			frontend: harness as 'agent-sdk' | 'pi-sdk',
			model,
			continuation: cont,
			cwd: project.rootDir,
			env: opts?.env,
			prompt: effectivePrompt,
			attachments: attachmentPaths,
			callbacks: { onEvent },
		});

		const executeTurn = (request: RunTurnNonInteractiveRequest) => {
			if (harness === 'agent-sdk') {
				return this.client.runTurnInFlight(request as RunTurnInFlightRequest);
			}
			return this.client.runTurnNonInteractive(request);
		};

		// Note: run_started event is emitted by RunManager before calling start().
		// This method blocks until the turn completes, so we don't emit here.

		// Execute turn through ASP client with error handling
		const response = await this.executeWithRetry(
			buildRequest(continuation),
			opts?.sessionId,
			projectId,
			opts?.runId,
			buildRequest,
			executeTurn,
		);

		// Persist continuation key after successful turn (if not already done via event)
		if (response.continuation?.key && opts?.sessionId && this.deps.updateContinuationKey) {
			if (!currentContinuation?.key) {
				// Emit continuation_key_observed event for session runtime tracking
				this.deps.emitRexEvent(
					projectId,
					{
						type: 'continuation_key_observed',
						provider: response.continuation.provider,
						continuationKey: response.continuation.key,
					},
					opts?.runId,
					opts.sessionId,
				);
				this.deps.updateContinuationKey(
					opts.sessionId,
					response.continuation.provider,
					response.continuation.key,
				);
			}
		}

		// Note: run_completed/run_failed events are emitted from the 'complete' event handler
	}

	/**
	 * Execute runTurnNonInteractive with retry logic for continuation_not_found errors.
	 * If the continuation is not found, clears the continuation key and retries once.
	 */
	private async executeWithRetry<TRequest extends { continuation?: HarnessContinuationRef }>(
		request: TRequest,
		sessionId: SessionId | undefined,
		projectId: ProjectId,
		runId: string | undefined,
		buildRequest: (continuation?: HarnessContinuationRef) => TRequest,
		executeTurn: (request: TRequest) => Promise<RunTurnNonInteractiveResponse>,
	): Promise<RunTurnNonInteractiveResponse> {
		try {
			return await executeTurn(request);
		} catch (error) {
			// Check if this is a continuation_not_found error
			if (this.isContinuationNotFoundError(error)) {
				// Clear the continuation key and retry with a fresh session
				if (sessionId && this.deps.clearContinuationKey) {
					this.deps.clearContinuationKey(sessionId);
				}

				// Emit a notice about the session recovery
				this.deps.emitRexEvent(
					projectId,
					{
						type: 'notice',
						level: 'warn',
						message: 'Continuation not found, creating new session',
						projectId,
						runId,
					},
					runId,
					sessionId,
				);

				// Retry without continuation (creates new session)
				const retryRequest = buildRequest(undefined);
				return await executeTurn(retryRequest);
			}

			// Re-throw other errors
			throw error;
		}
	}

	/**
	 * Check if an error is a continuation_not_found error.
	 */
	private isContinuationNotFoundError(error: unknown): boolean {
		if (error && typeof error === 'object') {
			// Check for error code in the error object
			if ('code' in error && error.code === 'continuation_not_found') {
				return true;
			}
			// Check for error code in nested error property
			if ('error' in error && typeof error.error === 'object' && error.error !== null) {
				const nestedError = error.error as Record<string, unknown>;
				if (nestedError.code === 'continuation_not_found') {
					return true;
				}
			}
			// Check for error message containing the error type
			if ('message' in error && typeof error.message === 'string') {
				if (error.message.includes('continuation_not_found')) {
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * Resolve the harness to use from project config.
	 */
	private resolveHarness(project: ProjectConfig, session?: SessionRecord): string {
		const sessionHarness =
			typeof session?.backend?.config?.harness === 'string'
				? session.backend.config.harness
				: undefined;
		if (sessionHarness) {
			return sessionHarness;
		}
		const config = project.sessionBackend;
		if (config?.kind === 'asp' && config.harness) {
			return config.harness;
		}
		return this.deps.config.defaultHarness ?? 'agent-sdk';
	}

	private resolveAspTargetName(
		project: ProjectConfig,
		session?: SessionRecord,
		overrideTargetName?: string,
	): string | undefined {
		const sessionTargetName =
			typeof session?.backend?.config?.aspTargetName === 'string'
				? session.backend.config.aspTargetName
				: undefined;
		const projectTargetName =
			project.sessionBackend?.kind === 'asp' ? project.sessionBackend.aspTarget : undefined;
		return overrideTargetName ?? sessionTargetName ?? projectTargetName;
	}

	private async applyTargetPrimingPrompt(
		project: ProjectConfig,
		targetName: string | undefined,
		prompt: string,
		runId?: string,
		sessionId?: SessionId,
	): Promise<string> {
		if (!targetName) return prompt;
		const targetsPath = join(project.rootDir, 'asp-targets.toml');
		try {
			const manifest = await readTargetsToml(targetsPath);
			const primingPrompt = manifest.targets[targetName]?.priming_prompt;
			const mergedPrompt = mergePrompts(primingPrompt, prompt);
			if (mergedPrompt !== prompt && primingPrompt?.trim()) {
				log.debug('asp.priming_prompt.applied', {
					message: 'Applied target priming prompt to user input',
					trace: { projectId: project.projectId, runId, sessionId },
					data: { targetName, targetsPath },
				});
			}
			return mergedPrompt;
		} catch (error) {
			log.debug('asp.priming_prompt.unavailable', {
				message: 'Failed to load target priming prompt; continuing with user input only',
				trace: { projectId: project.projectId, runId, sessionId },
				data: { targetName, targetsPath },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return prompt;
		}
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
