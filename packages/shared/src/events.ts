/**
 * AgentSessionEvent types - pi-compatible core events plus Rex extensions.
 *
 * These types define the event stream contract between Control Plane and Gateways.
 * The core events (agent_start, turn_start, message_*, tool_execution_*) are
 * structurally compatible with pi's AgentSessionEvent model.
 *
 * Rex extensions (run_*, permission_*) handle CP-owned concerns that don't exist in pi.
 */

import type {
	ExecTargetRef,
	GhosttySurfaceId,
	HarnessFrontend,
	HarnessProcessId,
	InteractionMode,
	IoMode,
	ProcessStatus,
	ProjectId,
	ProviderDomain,
	RunId,
	RunKind,
	SessionRuntimeBinding,
	TmuxPaneRef,
	UiHandle,
	WorkItemId,
	WorkItemLockRequest,
	WorkItemRoleName,
	WorkspaceId,
} from './types.js';

// ============================================================================
// Message Types (pi-compatible)
// ============================================================================

/** Content block types used in messages */
export type ContentBlock =
	| { type: 'text'; text: string }
	| { type: 'image'; data: string; mimeType: string }
	| { type: 'media_ref'; url: string; mimeType?: string; filename?: string; alt?: string }
	| { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
	| { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

/** Message structure (simplified from pi, adapted for Rex) */
export interface Message {
	role: 'user' | 'assistant' | 'toolResult';
	content: ContentBlock[] | string;
}

/** Tool execution result */
export interface ToolResult {
	content: ContentBlock[];
	/** Raw details from the tool response */
	details?: Record<string, unknown>;
}

// ============================================================================
// Core Agent Events (pi-compatible)
// ============================================================================

/** Emitted when an agent session starts processing */
export interface AgentStartEvent {
	type: 'agent_start';
	/** Session identifier (correlates events within a session) */
	sessionId?: string;
}

/** Emitted when an agent session ends */
export interface AgentEndEvent {
	type: 'agent_end';
	sessionId?: string;
	/** Reason for ending (e.g., 'completed', 'error', 'cancelled') */
	reason?: string;
}

/** Emitted when a new turn begins (user prompt -> assistant response cycle) */
export interface TurnStartEvent {
	type: 'turn_start';
	turnId?: string;
}

/** Emitted when a turn ends */
export interface TurnEndEvent {
	type: 'turn_end';
	turnId?: string;
	/** Tool results from this turn */
	toolResults?: Array<{
		toolUseId: string;
		result: ToolResult;
	}>;
}

/** Emitted when a message begins (user or assistant) */
export interface MessageStartEvent {
	type: 'message_start';
	messageId?: string;
	message: Message;
	/** Raw payload from harness for downstream clients */
	payload?: unknown;
}

/** Emitted for streaming message updates (assistant text deltas) */
export interface MessageUpdateEvent {
	type: 'message_update';
	messageId?: string;
	/** Text delta for streaming */
	textDelta?: string;
	/** Updated content blocks (for non-streaming backends) */
	contentBlocks?: ContentBlock[];
	/** Raw payload from harness for downstream clients */
	payload?: unknown;
}

/** Emitted when a message is complete */
export interface MessageEndEvent {
	type: 'message_end';
	messageId?: string;
	message?: Message;
	/** Raw payload from harness for downstream clients */
	payload?: unknown;
}

/** Emitted when a tool execution begins */
export interface ToolExecutionStartEvent {
	type: 'tool_execution_start';
	toolUseId: string;
	toolName: string;
	/** Tool input/arguments */
	input: Record<string, unknown>;
	/** Raw payload from harness for downstream clients */
	payload?: unknown;
}

/** Emitted for tool execution progress updates */
export interface ToolExecutionUpdateEvent {
	type: 'tool_execution_update';
	toolUseId: string;
	/** Progress message or notification */
	message?: string;
	/** Partial output if available */
	partialOutput?: string;
	/** Raw payload from harness for downstream clients */
	payload?: unknown;
}

/** Emitted when a tool execution completes */
export interface ToolExecutionEndEvent {
	type: 'tool_execution_end';
	toolUseId: string;
	toolName: string;
	result: ToolResult;
	isError?: boolean;
	/** Duration in milliseconds */
	durationMs?: number;
	/** Raw payload from harness for downstream clients */
	payload?: unknown;
}

/** Core pi-compatible agent events */
export type AgentEvent =
	| AgentStartEvent
	| AgentEndEvent
	| TurnStartEvent
	| TurnEndEvent
	| MessageStartEvent
	| MessageUpdateEvent
	| MessageEndEvent
	| ToolExecutionStartEvent
	| ToolExecutionUpdateEvent
	| ToolExecutionEndEvent;

// ============================================================================
// Rex Extensions - Run Lifecycle (CP-owned)
// ============================================================================

/** Emitted when a run is added to the queue */
export interface RunQueuedEvent {
	type: 'run_queued';
	runId: RunId;
	projectId: ProjectId;
	queuedAt: number;
	/** User input that triggered the run */
	input: {
		content: string;
		attachments?: Array<{
			kind: 'url' | 'file';
			filename?: string;
		}>;
	};
	/** Position in queue (0 = next to run) */
	queuePosition?: number;
}

/** Emitted when a run starts executing */
export interface RunStartedEvent {
	type: 'run_started';
	runId: RunId;
	projectId: ProjectId;
	startedAt: number;
}

/** Emitted when a run completes successfully */
export interface RunCompletedEvent {
	type: 'run_completed';
	runId: RunId;
	projectId: ProjectId;
	completedAt: number;
	/** Final assistant response (optional; may be in message_end instead) */
	finalOutput?: string;
}

/** Emitted when a run fails */
export interface RunFailedEvent {
	type: 'run_failed';
	runId: RunId;
	projectId: ProjectId;
	failedAt: number;
	error: {
		code: string;
		message: string;
	};
}

/** Emitted when a run is cancelled */
export interface RunCancelledEvent {
	type: 'run_cancelled';
	runId: RunId;
	projectId: ProjectId;
	cancelledAt: number;
	reason?: string;
}

/** Rex run lifecycle events */
export type RunLifecycleEvent =
	| RunQueuedEvent
	| RunStartedEvent
	| RunCompletedEvent
	| RunFailedEvent
	| RunCancelledEvent;

// ============================================================================
// Rex Extensions - Permission Lifecycle (CP-owned)
// ============================================================================

/** Action option for permission requests */
export interface PermissionAction {
	id: string;
	kind: 'approve' | 'deny' | 'always_allow';
	label: string;
	style?: 'primary' | 'danger';
}

/** Emitted when a tool requires permission to execute */
export interface PermissionRequestEvent {
	type: 'permission_request';
	requestId: string;
	runId: RunId;
	projectId: ProjectId;
	toolUseId: string;
	toolName: string;
	toolInput: Record<string, unknown>;
	/** Available actions for the UI to render */
	actions: PermissionAction[];
	requestedAt: number;
}

/** Emitted when a permission decision is made */
export interface PermissionDecisionEvent {
	type: 'permission_decision';
	requestId: string;
	runId: RunId;
	projectId: ProjectId;
	toolUseId: string;
	decision: 'allow' | 'deny' | 'always_allow';
	/** Source of the decision (e.g., 'user', 'policy', 'timeout') */
	source: string;
	decidedAt: number;
}

/** Rex permission events */
export type PermissionEvent = PermissionRequestEvent | PermissionDecisionEvent;

// ============================================================================
// Rex Extensions - Utility Events
// ============================================================================

/** Notice/toast event for UI notifications */
export interface NoticeEvent {
	type: 'notice';
	level: 'info' | 'warn' | 'error';
	message: string;
	projectId?: ProjectId;
	runId?: RunId;
}

/** Emitted when the harness triggers context compaction */
export interface ContextCompactionEvent {
	type: 'context_compaction';
	trigger?: 'manual' | 'auto' | string;
	customInstructions?: string;
	/** Additional hook payload fields (e.g., token stats) */
	details?: Record<string, unknown>;
}

/** Emitted when a subagent run begins */
export interface SubagentStartEvent {
	type: 'subagent_start';
	agentId?: string;
	agentType?: string;
}

/** Utility events */
export type UtilityEvent = NoticeEvent | ContextCompactionEvent | SubagentStartEvent;

// ============================================================================
// Rex Extensions - Session Runtime Events (CP-owned)
// ============================================================================

/** Emitted when a continuation key is first observed for a session */
export interface ContinuationKeyObservedEvent {
	type: 'continuation_key_observed';
	/** Provider domain for this continuation key */
	provider: ProviderDomain;
	/** The opaque continuation key (stored, but may be redacted in logs) */
	continuationKey: string;
}

export type UserInputDeliveryMode = 'auto' | 'queue_run' | 'in_flight_queue' | 'interrupt';

/** Emitted when a gateway input is received for a session */
export interface UserInputReceivedEvent {
	type: 'user_input_received';
	deliveryMode: UserInputDeliveryMode;
	inputPreview: string;
}

/** Emitted when user input is queued to the active in-flight turn */
export interface UserInputQueuedInFlightEvent {
	type: 'user_input_queued_in_flight';
	deliveryMode: 'in_flight_queue' | 'interrupt';
	inputPreview: string;
}

/** Emitted when user input is accepted/applied to the active in-flight turn */
export interface UserInputAppliedInFlightEvent {
	type: 'user_input_applied_in_flight';
	deliveryMode: 'in_flight_queue' | 'interrupt';
	inputPreview: string;
}

/** Emitted when an interrupt request is sent to an active in-flight turn */
export interface UserInputInterruptRequestedEvent {
	type: 'user_input_interrupt_requested';
	deliveryMode: 'interrupt';
	reason?: string;
}

/** Emitted when an interrupt request is applied to an active in-flight turn */
export interface UserInputInterruptAppliedEvent {
	type: 'user_input_interrupt_applied';
	deliveryMode: 'interrupt';
	reason?: string;
}

/** Emitted when an in-flight input request is rejected */
export interface UserInputRejectedEvent {
	type: 'user_input_rejected';
	deliveryMode: UserInputDeliveryMode;
	reason: string;
	inputPreview?: string;
}

/** Emitted when a harness process starts */
export interface HarnessProcessStartedEvent {
	type: 'harness_process_started';
	/** Harness process identifier */
	harnessProcessId: HarnessProcessId;
	/** Provider domain */
	provider: ProviderDomain;
	/** Harness frontend variant */
	frontend: HarnessFrontend;
	/** Interaction mode */
	interactionMode: InteractionMode;
	/** I/O mode */
	ioMode: IoMode;
	/** Execution target */
	execTarget: ExecTargetRef;
}

/** Emitted when a harness process exits */
export interface HarnessProcessExitedEvent {
	type: 'harness_process_exited';
	/** Harness process identifier */
	harnessProcessId: HarnessProcessId;
	/** Exit code (if available) */
	exitCode?: number;
}

/** Emitted when a tmux pane is bound to a session */
export interface TmuxPaneBoundEvent {
	type: 'tmux_pane_bound';
	/** Tmux pane reference */
	tmuxPane: TmuxPaneRef;
}

/** Emitted when a tmux pane is unbound from a session */
export interface TmuxPaneUnboundEvent {
	type: 'tmux_pane_unbound';
	/** Tmux pane reference that was unbound */
	tmuxPane: TmuxPaneRef;
}

/** Emitted when a Ghostty surface is bound to a session */
export interface GhosttySurfaceBoundEvent {
	type: 'ghostty_surface_bound';
	/** Ghostty surface identifier */
	ghosttySurfaceId: GhosttySurfaceId;
}

/** Emitted when a Ghostty surface is unbound from a session */
export interface GhosttySurfaceUnboundEvent {
	type: 'ghostty_surface_unbound';
	/** Ghostty surface identifier that was unbound */
	ghosttySurfaceId: GhosttySurfaceId;
}

/**
 * Session runtime events - session-scoped events for process lifecycle and attachments.
 * These often have no runId as they are session-level, not run-level.
 */
export type SessionRuntimeEvent =
	| ContinuationKeyObservedEvent
	| UserInputReceivedEvent
	| UserInputQueuedInFlightEvent
	| UserInputAppliedInFlightEvent
	| UserInputInterruptRequestedEvent
	| UserInputInterruptAppliedEvent
	| UserInputRejectedEvent
	| HarnessProcessStartedEvent
	| HarnessProcessExitedEvent
	| TmuxPaneBoundEvent
	| TmuxPaneUnboundEvent
	| GhosttySurfaceBoundEvent
	| GhosttySurfaceUnboundEvent;

/** Type guard for session runtime events */
export function isSessionRuntimeEvent(event: RexSessionEvent): event is SessionRuntimeEvent {
	return [
		'continuation_key_observed',
		'user_input_received',
		'user_input_queued_in_flight',
		'user_input_applied_in_flight',
		'user_input_interrupt_requested',
		'user_input_interrupt_applied',
		'user_input_rejected',
		'harness_process_started',
		'harness_process_exited',
		'tmux_pane_bound',
		'tmux_pane_unbound',
		'ghostty_surface_bound',
		'ghostty_surface_unbound',
	].includes(event.type);
}

// ============================================================================
// Combined Event Types
// ============================================================================

/** All Rex session events (pi-compatible core + Rex extensions) */
export type RexSessionEvent =
	| AgentEvent
	| RunLifecycleEvent
	| PermissionEvent
	| UtilityEvent
	| SessionRuntimeEvent;

/** Type guard helpers */
export function isAgentEvent(event: RexSessionEvent): event is AgentEvent {
	return [
		'agent_start',
		'agent_end',
		'turn_start',
		'turn_end',
		'message_start',
		'message_update',
		'message_end',
		'tool_execution_start',
		'tool_execution_update',
		'tool_execution_end',
	].includes(event.type);
}

export function isRunLifecycleEvent(event: RexSessionEvent): event is RunLifecycleEvent {
	return ['run_queued', 'run_started', 'run_completed', 'run_failed', 'run_cancelled'].includes(
		event.type,
	);
}

export function isPermissionEvent(event: RexSessionEvent): event is PermissionEvent {
	return ['permission_request', 'permission_decision'].includes(event.type);
}

// ============================================================================
// Session Events Snapshot (for reconnect/late-join)
// ============================================================================

/** Run summary for snapshot */
export interface RunSummary {
	runId: RunId;
	/** Session this run belongs to (for threaded sessions) */
	sessionId?: string;
	workItemId?: WorkItemId;
	kind?: RunKind;
	roleName?: WorkItemRoleName;
	agentId?: string;
	parentRunId?: RunId;
	workspaceId?: WorkspaceId;
	requiredLocks?: WorkItemLockRequest[];
	lastHeartbeatAt?: number;
	status: 'queued' | 'running' | 'awaiting_permission' | 'completed' | 'failed' | 'cancelled';
	createdAt: number;
	completedAt?: number;
	inputPreview?: string;
}

/** Replay entry with sequence number and run context */
export interface ReplayEntry {
	seq: number;
	runId?: RunId;
	event: RexSessionEvent;
}

/** Replay info for snapshot (indicates truncation) */
export interface ReplayInfo {
	/** Whether replay was truncated due to cache limits */
	truncated: boolean;
	/** Oldest seq included in replay (if any) */
	oldestSeq?: number;
}

/** Session runtime summary for snapshots */
export interface SessionRuntimeSummary {
	/** Provider domain */
	provider: ProviderDomain;
	/** Whether a continuation key is present (not the key itself) */
	continuationKeyPresent: boolean;
	/** Active runtime bindings */
	active?: {
		/** Active harness process ID */
		harnessProcessId?: HarnessProcessId;
		/** Active tmux pane */
		tmuxPane?: TmuxPaneRef;
		/** Active Ghostty surface */
		ghosttySurfaceId?: GhosttySurfaceId;
		/** Current process status */
		status?: ProcessStatus;
	};
}

/** Snapshot provided to late-joining subscribers */
export interface SessionEventsSnapshot {
	/** Latest emitted sequence number */
	seq: number;
	/** Currently focused run (best-effort in watch mode) */
	focusedRunId?: RunId;
	/** Summary of recent runs */
	runs: RunSummary[];
	/** Optional bounded replay of recent events (with seq/runId for deduplication) */
	replay?: ReplayEntry[];
	/** Metadata about replay contents */
	replayInfo?: ReplayInfo;
	/** Session runtime summary for late-joiners */
	sessionRuntime?: SessionRuntimeSummary;
}

// ============================================================================
// WS Message Payload Types
// ============================================================================

/** Replay-on-connect options for initial subscribe */
export interface ReplayOnConnectOptions {
	/**
	 * Scope for replay on initial connect:
	 * - 'focused_run': replay events for the snapshot's focused run
	 * - 'last_run_completed': replay events for the most recently completed run
	 * - 'run': replay events for a specific runId (requires runId)
	 * - 'none': no replay on initial connect
	 */
	scope: 'focused_run' | 'last_run_completed' | 'run' | 'none';
	/** Run ID when scope is 'run' */
	runId?: RunId;
	/** Client hint for max events (CP enforces its own caps) */
	maxEvents?: number;
}

/** Gateway -> CP: Subscribe to session events */
export interface GatewaySessionSubscribe {
	projectId: ProjectId;
	mode: 'watch' | 'attach';
	runId?: RunId;
	streamId?: string;
	wantSnapshot?: boolean;
	since?: { seq?: number };
	/**
	 * Request replay of events on initial connect (not just reconnect).
	 * - Attach mode default: behaves as { scope: 'run', runId } when runId is provided
	 * - Watch mode default: no replay (unless explicitly requested)
	 *
	 * Disable escape hatch:
	 * - { scope: 'none' }, or { scope: 'run', runId, maxEvents: 0 } (CP treats maxEvents <= 0 as disabled)
	 */
	replayOnConnect?: ReplayOnConnectOptions;
}

/** CP -> Gateway: Subscribe acknowledgment */
export interface ControlPlaneSessionSubscribeAck {
	projectId: ProjectId;
	mode: 'watch' | 'attach';
	runId?: RunId;
	streamId: string;
	snapshot?: SessionEventsSnapshot;
}

/** Run metadata attached to event envelopes for downstream filtering/rendering. */
export interface SessionEventRunMeta {
	kind?: string;
	visibility?: 'user' | 'internal';
}

/** CP -> Gateway: Session event delivery */
export interface ControlPlaneSessionEvent {
	projectId: ProjectId;
	runId?: RunId;
	streamId: string;
	seq: number;
	event: RexSessionEvent;
	run?: SessionEventRunMeta;
}

/** Gateway -> CP: User input for session */
export interface GatewaySessionInput {
	projectId: ProjectId;
	/** Conversation reference for session resolution */
	conversation?: {
		kind: 'discord' | 'slack' | 'terminal' | 'macos';
		workspaceId?: string;
		channelId?: string;
		threadId?: string;
		userId?: string;
	};
	/** Explicit session ID (overrides conversation-based resolution) */
	sessionId?: string;
	/** Input kind for command routing */
	inputKind?: 'message' | 'command';
	/** Delivery policy for inputs sent while a run is active */
	deliveryMode?: UserInputDeliveryMode;
	/** Command info when inputKind is 'command' */
	command?: { name: string; args?: string };
	content: string;
	attachments?: Array<{
		kind: 'url' | 'file';
		url?: string;
		filename?: string;
		contentType?: string;
	}>;
	/** Optional environment variables to pass through to the session backend. */
	env?: Record<string, string>;
	/** UI handle for routing responses */
	ui?: UiHandle;
	/** Metadata for routing/tracing */
	metadata?: Record<string, string>;
}

/** Gateway -> CP: Action (permission decision, etc.) */
export interface GatewaySessionAction {
	projectId: ProjectId;
	runId?: RunId;
	actionId: string;
	source?: 'agent';
	/** Actor who performed the action */
	actor?: {
		userId?: string;
		display?: string;
	};
	ui?: UiHandle;
	at: number;
}
