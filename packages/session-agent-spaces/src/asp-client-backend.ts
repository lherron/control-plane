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
	RunTurnRequest,
	SpaceSpec,
} from 'agent-spaces';
import { createAgentSpacesClient } from 'agent-spaces';

/**
 * Maps ASP's AgentEvent to Rex's RexSessionEvent.
 * ASP event types differ from Rex event types and need adaptation.
 */
function mapAspEventToRexEvent(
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
				});
				events.push({
					type: 'message_end',
					message: {
						role: 'user',
						content: event.content,
					},
				});
			} else {
				// Assistant messages - emit full message
				events.push({
					type: 'message_start',
					message: {
						role: 'assistant',
						content: event.content,
					},
				});
				events.push({
					type: 'message_end',
					message: {
						role: 'assistant',
						content: event.content,
					},
				});
			}
			break;

		case 'message_delta':
			// Streaming text deltas
			events.push({
				type: 'message_update',
				textDelta: event.delta,
			});
			break;

		case 'tool_call':
			// Tool execution started
			events.push({
				type: 'tool_execution_start',
				toolUseId: event.toolUseId,
				toolName: event.toolName,
				input: (event.input as Record<string, unknown>) ?? {},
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
 */
function buildSpaceSpec(project: ProjectConfig): SpaceSpec | null {
	if (project.aspTarget?.targetName) {
		// Target-based spec: targetDir is derived from project.rootDir
		return {
			target: {
				targetName: project.aspTarget.targetName,
				targetDir: project.rootDir,
			},
		};
	}

	if (project.agentSpaces && project.agentSpaces.length > 0) {
		// Spaces array spec
		return {
			spaces: project.agentSpaces,
		};
	}

	// No space configuration - return null to indicate no ASP spaces
	return null;
}

/** Event emitter function type */
export type EmitRexEvent = (projectId: ProjectId, event: RexSessionEvent, runId?: string) => void;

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

	constructor(deps: AspClientBackendDeps) {
		this.deps = deps;
		this.client = createAgentSpacesClient();
	}

	async ensureStarted(project: ProjectConfig, session?: SessionRecord): Promise<void> {
		// ASP client doesn't require explicit startup - sessions are created implicitly
		// on first runTurn. We just validate the spec can be resolved.
		const spec = buildSpaceSpec(project);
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
			runId?: string;
			sessionId?: SessionId;
			workItemId?: WorkItemId;
			kind?: RunKind;
			role?: WorkItemRoleName;
			model?: string;
			traceId?: string;
		},
	): Promise<void> {
		const project = this.deps.getProject(projectId);
		if (!project) {
			throw new Error(`Unknown projectId: ${projectId}`);
		}

		const session =
			opts?.sessionId && this.deps.getSession ? this.deps.getSession(opts.sessionId) : undefined;

		// Build SpaceSpec from project config
		const spec = buildSpaceSpec(project);
		if (!spec) {
			throw new Error(`Project ${projectId} has no space configuration (aspTarget or agentSpaces)`);
		}

		// Resolve harness from project config
		const harness = this.resolveHarness(project);

		// Resolve model from options or project config
		const model = opts?.model ?? this.resolveModel(project);

		// Get harnessSessionId from session record for resume
		const harnessSessionId = session?.harnessSessionId;

		// Convert attachments to absolute file paths
		// Per spec: attachments are absolute filesystem paths
		// AttachmentRef uses 'url' field for both URLs and file paths
		const attachmentPaths = opts?.attachments
			?.filter((a) => a.kind === 'file' && a.url)
			.map((a) => a.url as string);

		// Build runTurn request
		const request: RunTurnRequest = {
			externalSessionId: opts?.sessionId ?? projectId, // Use sessionId or projectId as fallback
			externalRunId: opts?.runId ?? `run-${Date.now()}`,
			aspHome: this.deps.config.aspHome,
			spec,
			harness,
			model,
			harnessSessionId,
			cwd: project.rootDir,
			prompt: text,
			attachments: attachmentPaths,
			callbacks: {
				onEvent: (event: AspAgentEvent) => {
					// Map ASP events to Rex events and emit
					const rexEvents = mapAspEventToRexEvent(event, projectId, opts?.runId);
					for (const rexEvent of rexEvents) {
						this.deps.emitRexEvent(projectId, rexEvent, opts?.runId);
					}

					// Capture harnessSessionId from events for persistence
					if (event.harnessSessionId && opts?.sessionId && this.deps.updateHarnessSessionId) {
						// Only update if we have a sessionId and the harnessSessionId is new
						if (!session?.harnessSessionId || session.harnessSessionId !== event.harnessSessionId) {
							this.deps.updateHarnessSessionId(opts.sessionId, event.harnessSessionId);
						}
					}
				},
			},
		};

		// Emit run_started event
		this.deps.emitRexEvent(
			projectId,
			{
				type: 'run_started',
				runId: opts?.runId as RunId,
				projectId,
				startedAt: Date.now(),
			},
			opts?.runId,
		);

		// Execute turn through ASP client
		const response = await this.client.runTurn(request);

		// Persist harnessSessionId after successful turn (if not already done via event)
		if (response.harnessSessionId && opts?.sessionId && this.deps.updateHarnessSessionId) {
			if (!session?.harnessSessionId) {
				this.deps.updateHarnessSessionId(opts.sessionId, response.harnessSessionId);
			}
		}

		// Note: run_completed/run_failed events are emitted from the 'complete' event handler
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
	 */
	private resolveModel(project: ProjectConfig): string | undefined {
		const config = project.sessionBackend;
		if (config?.kind === 'asp' && config.model) {
			return config.model;
		}
		return this.deps.config.defaultModel;
	}
}
