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
	sdkSessionId: z.string().optional(),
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

// ============================================================================
// Combined Event Schema
// ============================================================================

export const RexSessionEventSchema = z
	.union([AgentEventSchema, RunLifecycleEventSchema, PermissionEventSchema, NoticeEventSchema])
	.and(z.object({ spaceId: z.string().optional().describe('Deprecated: use projectId') }));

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

export const SessionEventsSnapshotSchema = z.object({
	seq: z.number(),
	focusedRunId: z.string().optional(),
	runs: z.array(RunSummarySchema),
	replay: z.array(ReplayEntrySchema).optional(),
	replayInfo: ReplayInfoSchema.optional(),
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
export const GatewaySessionSubscribeSchema = z
	.object({
		projectId: z.string().optional(),
		spaceId: z.string().optional().describe('Deprecated: use projectId'),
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
	})
	.refine((data) => data.projectId || data.spaceId, {
		message: 'projectId required (spaceId deprecated)',
	});

/** CP -> Gateway: Subscribe acknowledgment */
export const ControlPlaneSessionSubscribeAckSchema = z.object({
	projectId: z.string(),
	spaceId: z.string().optional().describe('Deprecated: use projectId'),
	mode: z.enum(['watch', 'attach']),
	runId: z.string().optional(),
	streamId: z.string(),
	snapshot: SessionEventsSnapshotSchema.optional(),
});

/** CP -> Gateway: Session event delivery */
export const ControlPlaneSessionEventSchema = z.object({
	projectId: z.string(),
	spaceId: z.string().optional().describe('Deprecated: use projectId'),
	runId: z.string().optional(),
	streamId: z.string(),
	seq: z.number(),
	event: RexSessionEventSchema,
});

/** Gateway -> CP: User input for session */
export const GatewaySessionInputSchema = z
	.object({
		projectId: z.string().optional(),
		spaceId: z.string().optional().describe('Deprecated: use projectId'),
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
	})
	.refine((data) => data.projectId || data.spaceId, {
		message: 'projectId required (spaceId deprecated)',
	});

/** Gateway -> CP: Action (permission decision, etc.) */
export const GatewaySessionActionSchema = z
	.object({
		projectId: z.string().optional(),
		spaceId: z.string().optional().describe('Deprecated: use projectId'),
		runId: z.string().optional(),
		actionId: z.string(),
		source: z.enum(['agent', 'sidecar']).optional(),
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
	})
	.refine((data) => data.projectId || data.spaceId, {
		message: 'projectId required (spaceId deprecated)',
	});
