/**
 * Zod schemas for session events protocol.
 *
 * Defines validation schemas for the new event-stream-centric WS protocol
 * between Gateway and Control Plane.
 */

import { z } from 'zod';

// ============================================================================
// Content Block Schemas
// ============================================================================

export const TextContentBlockSchema = z.object({
	type: z.literal('text'),
	text: z.string(),
});

export const ImageContentBlockSchema = z.object({
	type: z.literal('image'),
	data: z.string(),
	mimeType: z.string(),
});

export const MediaRefContentBlockSchema = z.object({
	type: z.literal('media_ref'),
	url: z.string().url(),
	mimeType: z.string().optional(),
	filename: z.string().optional(),
	alt: z.string().optional(),
});

export const ToolUseContentBlockSchema = z.object({
	type: z.literal('tool_use'),
	id: z.string(),
	name: z.string(),
	input: z.record(z.unknown()),
});

export const ToolResultContentBlockSchema = z.object({
	type: z.literal('tool_result'),
	tool_use_id: z.string(),
	content: z.string(),
	is_error: z.boolean().optional(),
});

export const ContentBlockSchema = z.discriminatedUnion('type', [
	TextContentBlockSchema,
	ImageContentBlockSchema,
	MediaRefContentBlockSchema,
	ToolUseContentBlockSchema,
	ToolResultContentBlockSchema,
]);

// ============================================================================
// Message Schema
// ============================================================================

export const MessageSchema = z.object({
	role: z.enum(['user', 'assistant', 'toolResult']),
	content: z.union([z.array(ContentBlockSchema), z.string()]),
});

export const ToolResultSchema = z.object({
	content: z.array(ContentBlockSchema),
	details: z.record(z.unknown()).optional(),
});

// ============================================================================
// Core Agent Event Schemas (pi-compatible)
// ============================================================================

export const AgentStartEventSchema = z.object({
	type: z.literal('agent_start'),
	sessionId: z.string().optional(),
});

export const AgentEndEventSchema = z.object({
	type: z.literal('agent_end'),
	sessionId: z.string().optional(),
	reason: z.string().optional(),
});

export const TurnStartEventSchema = z.object({
	type: z.literal('turn_start'),
	turnId: z.string().optional(),
});

export const TurnEndEventSchema = z.object({
	type: z.literal('turn_end'),
	turnId: z.string().optional(),
	toolResults: z
		.array(
			z.object({
				toolUseId: z.string(),
				result: ToolResultSchema,
			}),
		)
		.optional(),
});

export const MessageStartEventSchema = z.object({
	type: z.literal('message_start'),
	messageId: z.string().optional(),
	message: MessageSchema,
});

export const MessageUpdateEventSchema = z.object({
	type: z.literal('message_update'),
	messageId: z.string().optional(),
	textDelta: z.string().optional(),
	contentBlocks: z.array(ContentBlockSchema).optional(),
});

export const MessageEndEventSchema = z.object({
	type: z.literal('message_end'),
	messageId: z.string().optional(),
	message: MessageSchema.optional(),
});

export const ToolExecutionStartEventSchema = z.object({
	type: z.literal('tool_execution_start'),
	toolUseId: z.string(),
	toolName: z.string(),
	input: z.record(z.unknown()),
});

export const ToolExecutionUpdateEventSchema = z.object({
	type: z.literal('tool_execution_update'),
	toolUseId: z.string(),
	message: z.string().optional(),
	partialOutput: z.string().optional(),
});

export const ToolExecutionEndEventSchema = z.object({
	type: z.literal('tool_execution_end'),
	toolUseId: z.string(),
	toolName: z.string(),
	result: ToolResultSchema,
	isError: z.boolean().optional(),
	durationMs: z.number().optional(),
});

export const AgentEventSchema = z.discriminatedUnion('type', [
	AgentStartEventSchema,
	AgentEndEventSchema,
	TurnStartEventSchema,
	TurnEndEventSchema,
	MessageStartEventSchema,
	MessageUpdateEventSchema,
	MessageEndEventSchema,
	ToolExecutionStartEventSchema,
	ToolExecutionUpdateEventSchema,
	ToolExecutionEndEventSchema,
]);

// ============================================================================
// Rex Extension Schemas - Run Lifecycle
// ============================================================================

export const RunQueuedEventSchema = z.object({
	type: z.literal('run_queued'),
	runId: z.string(),
	projectId: z.string(),
	queuedAt: z.number(),
	input: z.object({
		content: z.string(),
		attachments: z
			.array(
				z.object({
					kind: z.enum(['url', 'file']),
					filename: z.string().optional(),
				}),
			)
			.optional(),
	}),
	queuePosition: z.number().optional(),
});

export const RunStartedEventSchema = z.object({
	type: z.literal('run_started'),
	runId: z.string(),
	projectId: z.string(),
	startedAt: z.number(),
});

export const RunCompletedEventSchema = z.object({
	type: z.literal('run_completed'),
	runId: z.string(),
	projectId: z.string(),
	completedAt: z.number(),
	finalOutput: z.string().optional(),
});

export const RunFailedEventSchema = z.object({
	type: z.literal('run_failed'),
	runId: z.string(),
	projectId: z.string(),
	failedAt: z.number(),
	error: z.object({
		code: z.string(),
		message: z.string(),
	}),
});

export const RunCancelledEventSchema = z.object({
	type: z.literal('run_cancelled'),
	runId: z.string(),
	projectId: z.string(),
	cancelledAt: z.number(),
	reason: z.string().optional(),
});

export const RunLifecycleEventSchema = z.discriminatedUnion('type', [
	RunQueuedEventSchema,
	RunStartedEventSchema,
	RunCompletedEventSchema,
	RunFailedEventSchema,
	RunCancelledEventSchema,
]);

// ============================================================================
// Rex Extension Schemas - Permission Lifecycle
// ============================================================================

export const PermissionActionSchema = z.object({
	id: z.string(),
	kind: z.enum(['approve', 'deny', 'always_allow']),
	label: z.string(),
	style: z.enum(['primary', 'danger']).optional(),
});

export const PermissionRequestEventSchema = z.object({
	type: z.literal('permission_request'),
	requestId: z.string(),
	runId: z.string(),
	projectId: z.string(),
	toolUseId: z.string(),
	toolName: z.string(),
	toolInput: z.record(z.unknown()),
	actions: z.array(PermissionActionSchema),
	requestedAt: z.number(),
});

export const PermissionDecisionEventSchema = z.object({
	type: z.literal('permission_decision'),
	requestId: z.string(),
	runId: z.string(),
	projectId: z.string(),
	toolUseId: z.string(),
	decision: z.enum(['allow', 'deny', 'always_allow']),
	source: z.string(),
	decidedAt: z.number(),
});

export const PermissionEventSchema = z.discriminatedUnion('type', [
	PermissionRequestEventSchema,
	PermissionDecisionEventSchema,
]);

// ============================================================================
// Rex Extension Schemas - Utility
// ============================================================================

export const NoticeEventSchema = z.object({
	type: z.literal('notice'),
	level: z.enum(['info', 'warn', 'error']),
	message: z.string(),
	projectId: z.string().optional(),
	runId: z.string().optional(),
});

export const ContextCompactionEventSchema = z.object({
	type: z.literal('context_compaction'),
	trigger: z.string().optional(),
	customInstructions: z.string().optional(),
	details: z.record(z.unknown()).optional(),
});

export const SubagentStartEventSchema = z.object({
	type: z.literal('subagent_start'),
	agentId: z.string().optional(),
	agentType: z.string().optional(),
});

// ============================================================================
// Rex Extension Schemas - Session Runtime Events
// ============================================================================

/** Provider domain schema */
export const ProviderDomainSchema = z.enum(['anthropic', 'openai', 'unknown']);

/** Harness frontend schema */
export const HarnessFrontendSchema = z.enum(['agent-sdk', 'claude-code', 'codex-cli', 'pi-sdk']);

/** Interaction mode schema */
export const InteractionModeSchema = z.enum(['interactive', 'headless', 'nonInteractive']);

/** I/O mode schema */
export const IoModeSchema = z.enum(['pty', 'pipes', 'inherit']);

/** Process status schema */
export const ProcessStatusSchema = z.enum(['starting', 'running', 'exited', 'unknown']);

/** Execution target schema */
export const ExecTargetRefSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('local') }),
	z.object({ kind: z.literal('remote'), host: z.string(), user: z.string().optional() }),
]);

/** Tmux pane reference schema */
export const TmuxPaneRefSchema = z.object({
	execTarget: ExecTargetRefSchema,
	paneId: z.string(),
});

/** Continuation key observed event */
export const ContinuationKeyObservedEventSchema = z.object({
	type: z.literal('continuation_key_observed'),
	provider: ProviderDomainSchema,
	continuationKey: z.string(),
});

export const UserInputDeliveryModeSchema = z.enum([
	'auto',
	'queue_run',
	'in_flight_queue',
	'interrupt',
]);

/** User input received event */
export const UserInputReceivedEventSchema = z.object({
	type: z.literal('user_input_received'),
	deliveryMode: UserInputDeliveryModeSchema,
	inputPreview: z.string(),
});

/** User input queued in-flight event */
export const UserInputQueuedInFlightEventSchema = z.object({
	type: z.literal('user_input_queued_in_flight'),
	deliveryMode: z.enum(['in_flight_queue', 'interrupt']),
	inputPreview: z.string(),
});

/** User input applied in-flight event */
export const UserInputAppliedInFlightEventSchema = z.object({
	type: z.literal('user_input_applied_in_flight'),
	deliveryMode: z.enum(['in_flight_queue', 'interrupt']),
	inputPreview: z.string(),
});

/** User input interrupt requested event */
export const UserInputInterruptRequestedEventSchema = z.object({
	type: z.literal('user_input_interrupt_requested'),
	deliveryMode: z.literal('interrupt'),
	reason: z.string().optional(),
});

/** User input interrupt applied event */
export const UserInputInterruptAppliedEventSchema = z.object({
	type: z.literal('user_input_interrupt_applied'),
	deliveryMode: z.literal('interrupt'),
	reason: z.string().optional(),
});

/** User input rejected event */
export const UserInputRejectedEventSchema = z.object({
	type: z.literal('user_input_rejected'),
	deliveryMode: UserInputDeliveryModeSchema,
	reason: z.string(),
	inputPreview: z.string().optional(),
});

/** Harness process started event */
export const HarnessProcessStartedEventSchema = z.object({
	type: z.literal('harness_process_started'),
	harnessProcessId: z.string(),
	provider: ProviderDomainSchema,
	frontend: HarnessFrontendSchema,
	interactionMode: InteractionModeSchema,
	ioMode: IoModeSchema,
	execTarget: ExecTargetRefSchema,
});

/** Harness process exited event */
export const HarnessProcessExitedEventSchema = z.object({
	type: z.literal('harness_process_exited'),
	harnessProcessId: z.string(),
	exitCode: z.number().optional(),
});

/** Tmux pane bound event */
export const TmuxPaneBoundEventSchema = z.object({
	type: z.literal('tmux_pane_bound'),
	tmuxPane: TmuxPaneRefSchema,
});

/** Tmux pane unbound event */
export const TmuxPaneUnboundEventSchema = z.object({
	type: z.literal('tmux_pane_unbound'),
	tmuxPane: TmuxPaneRefSchema,
});

/** Ghostty surface bound event */
export const GhosttySurfaceBoundEventSchema = z.object({
	type: z.literal('ghostty_surface_bound'),
	ghosttySurfaceId: z.string(),
});

/** Ghostty surface unbound event */
export const GhosttySurfaceUnboundEventSchema = z.object({
	type: z.literal('ghostty_surface_unbound'),
	ghosttySurfaceId: z.string(),
});

/** Session runtime event union */
export const SessionRuntimeEventSchema = z.discriminatedUnion('type', [
	ContinuationKeyObservedEventSchema,
	UserInputReceivedEventSchema,
	UserInputQueuedInFlightEventSchema,
	UserInputAppliedInFlightEventSchema,
	UserInputInterruptRequestedEventSchema,
	UserInputInterruptAppliedEventSchema,
	UserInputRejectedEventSchema,
	HarnessProcessStartedEventSchema,
	HarnessProcessExitedEventSchema,
	TmuxPaneBoundEventSchema,
	TmuxPaneUnboundEventSchema,
	GhosttySurfaceBoundEventSchema,
	GhosttySurfaceUnboundEventSchema,
]);

// ============================================================================
// Combined Event Schema
// ============================================================================

export const RexSessionEventSchema = z.union([
	AgentEventSchema,
	RunLifecycleEventSchema,
	PermissionEventSchema,
	NoticeEventSchema,
	ContextCompactionEventSchema,
	SubagentStartEventSchema,
	SessionRuntimeEventSchema,
]);

// ============================================================================
// Snapshot Schemas
// ============================================================================

const WorkItemLockResourceSchema = z.enum([
	'wrkq_task_write',
	'repo_write',
	'repo_read',
	'integration',
]);
const WorkItemLockModeSchema = z.enum(['exclusive', 'shared']);
const WorkItemLockRequestSchema = z.object({
	resource: WorkItemLockResourceSchema,
	mode: WorkItemLockModeSchema,
});

export const RunSummarySchema = z.object({
	runId: z.string(),
	sessionId: z.string().optional(),
	workItemId: z.string().optional(),
	kind: z.string().optional(),
	roleName: z.string().optional(),
	agentId: z.string().optional(),
	parentRunId: z.string().optional(),
	workspaceId: z.string().optional(),
	requiredLocks: z.array(WorkItemLockRequestSchema).optional(),
	lastHeartbeatAt: z.number().optional(),
	status: z.enum(['queued', 'running', 'awaiting_permission', 'completed', 'failed', 'cancelled']),
	createdAt: z.number(),
	inputPreview: z.string().optional(),
});

export const ReplayEntrySchema = z.object({
	seq: z.number(),
	runId: z.string().optional(),
	event: RexSessionEventSchema,
});

export const ReplayInfoSchema = z.object({
	truncated: z.boolean(),
	oldestSeq: z.number().optional(),
});

/** Session runtime summary schema for snapshots */
export const SessionRuntimeSummarySchema = z.object({
	provider: ProviderDomainSchema,
	continuationKeyPresent: z.boolean(),
	active: z
		.object({
			harnessProcessId: z.string().optional(),
			tmuxPane: TmuxPaneRefSchema.optional(),
			ghosttySurfaceId: z.string().optional(),
			status: ProcessStatusSchema.optional(),
		})
		.optional(),
});

export const SessionEventsSnapshotSchema = z.object({
	seq: z.number(),
	focusedRunId: z.string().optional(),
	runs: z.array(RunSummarySchema),
	replay: z.array(ReplayEntrySchema).optional(),
	replayInfo: ReplayInfoSchema.optional(),
	sessionRuntime: SessionRuntimeSummarySchema.optional(),
});

// ============================================================================
// WS Message Payload Schemas
// ============================================================================

/** Replay-on-connect options */
export const ReplayOnConnectOptionsSchema = z.object({
	scope: z.enum(['focused_run', 'last_run_completed', 'run', 'none']),
	runId: z.string().optional(),
	maxEvents: z.number().optional(),
});

/** Gateway -> CP: Subscribe to session events */
export const GatewaySessionSubscribeSchema = z.object({
	projectId: z.string(),
	mode: z.enum(['watch', 'attach']),
	runId: z.string().optional(),
	streamId: z.string().optional(),
	wantSnapshot: z.boolean().optional(),
	since: z
		.object({
			seq: z.number().optional(),
		})
		.optional(),
	replayOnConnect: ReplayOnConnectOptionsSchema.optional(),
});

/** CP -> Gateway: Subscribe acknowledgment */
export const ControlPlaneSessionSubscribeAckSchema = z.object({
	projectId: z.string(),
	mode: z.enum(['watch', 'attach']),
	runId: z.string().optional(),
	streamId: z.string(),
	snapshot: SessionEventsSnapshotSchema.optional(),
});

export const SessionEventRunMetaSchema = z.object({
	kind: z.string().optional(),
	visibility: z.enum(['user', 'internal']).optional(),
});

/** CP -> Gateway: Session event delivery */
export const ControlPlaneSessionEventSchema = z.object({
	projectId: z.string(),
	runId: z.string().optional(),
	streamId: z.string(),
	seq: z.number(),
	event: RexSessionEventSchema,
	run: SessionEventRunMetaSchema.optional(),
});

/** Gateway -> CP: User input for session */
export const GatewaySessionInputSchema = z.object({
	projectId: z.string(),
	conversation: z
		.object({
			kind: z.enum(['discord', 'slack', 'terminal', 'macos']),
			workspaceId: z.string().optional(),
			channelId: z.string().optional(),
			threadId: z.string().optional(),
			userId: z.string().optional(),
		})
		.optional(),
	sessionId: z.string().optional(),
	inputKind: z.enum(['message', 'command']).optional(),
	command: z
		.object({
			name: z.string(),
			args: z.string().optional(),
		})
		.optional(),
	deliveryMode: UserInputDeliveryModeSchema.optional(),
	content: z.string(),
	attachments: z
		.array(
			z.object({
				kind: z.enum(['url', 'file']),
				url: z.string().optional(),
				filename: z.string().optional(),
				contentType: z.string().optional(),
			}),
		)
		.optional(),
	env: z.record(z.string()).optional(),
	ui: z
		.discriminatedUnion('kind', [
			z.object({
				gatewayId: z.string(),
				kind: z.literal('message'),
				id: z.string(),
				channelId: z.string().optional(),
				threadId: z.string().optional(),
			}),
			z.object({
				gatewayId: z.string(),
				kind: z.literal('thread'),
				id: z.string(),
				channelId: z.string(),
			}),
			z.object({
				gatewayId: z.string(),
				kind: z.literal('stream'),
				id: z.string(),
			}),
		])
		.optional(),
	metadata: z.record(z.string()).optional(),
});

/** Gateway -> CP: Action (permission decision, etc.) */
export const GatewaySessionActionSchema = z.object({
	projectId: z.string(),
	runId: z.string().optional(),
	actionId: z.string(),
	source: z.literal('agent').optional(),
	actor: z
		.object({
			userId: z.string().optional(),
			display: z.string().optional(),
		})
		.optional(),
	ui: z
		.discriminatedUnion('kind', [
			z.object({
				gatewayId: z.string(),
				kind: z.literal('message'),
				id: z.string(),
				channelId: z.string().optional(),
				threadId: z.string().optional(),
			}),
			z.object({
				gatewayId: z.string(),
				kind: z.literal('thread'),
				id: z.string(),
				channelId: z.string(),
			}),
			z.object({
				gatewayId: z.string(),
				kind: z.literal('stream'),
				id: z.string(),
			}),
		])
		.optional(),
	at: z.number(),
});
