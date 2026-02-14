/**
 * Session event reducer for text-viewer.
 *
 * Manages run state derived from session events, tracking focus,
 * tool executions, and permission requests.
 */

import type {
	ContentBlock,
	PermissionAction,
	RexSessionEvent,
	RunId,
	SessionEventsSnapshot,
} from '@lherron/shared';

// ============================================================================
// State Types
// ============================================================================

export interface MediaRef {
	url: string;
	mimeType?: string;
	filename?: string;
	alt?: string;
}

export interface ToolExecution {
	toolUseId: string;
	toolName: string;
	input: Record<string, unknown>;
	status: 'running' | 'completed' | 'failed';
	output?: string;
	mediaRefs?: MediaRef[];
	startedAt?: number;
	endedAt?: number;
	durationMs?: number;
}

export interface PermissionRequest {
	requestId: string;
	toolUseId: string;
	toolName: string;
	toolInput: Record<string, unknown>;
	actions: PermissionAction[];
	requestedAt: number;
}

export type RunStatus =
	| 'queued'
	| 'running'
	| 'awaiting_permission'
	| 'completed'
	| 'failed'
	| 'cancelled';

export interface RunState {
	runId: string;
	projectId: string;
	status: RunStatus;
	inputContent: string;
	queuedAt?: number;
	startedAt?: number;
	completedAt?: number;
	/** User message content */
	userMessage?: string;
	/** Assistant response (accumulated text) */
	assistantMessage?: string;
	/** Tool executions (ordered) */
	toolExecutions: ToolExecution[];
	/** Current permission request (if any) */
	permissionRequest?: PermissionRequest;
	/** Error message (if failed) */
	error?: { code: string; message: string };
	/** Cancellation reason */
	cancelReason?: string;
}

export interface ViewerState {
	/** Currently focused run ID */
	focusedRunId: string | null;
	/** All tracked runs */
	runs: Map<string, RunState>;
	/** Last seen sequence number (for resync) */
	lastSeq: number;
	/** Mode: watch or attach */
	mode: 'watch' | 'attach';
	/** Attached run ID (for attach mode) */
	attachedRunId?: string;
}

// ============================================================================
// Action Types
// ============================================================================

export type ViewerAction =
	| { type: 'RESET' }
	| { type: 'SET_MODE'; mode: 'watch' | 'attach'; runId?: string }
	| { type: 'APPLY_SNAPSHOT'; snapshot: SessionEventsSnapshot }
	| { type: 'EVENT'; event: RexSessionEvent; runId?: string; seq: number };

// ============================================================================
// Reducer
// ============================================================================

export function createInitialState(mode: 'watch' | 'attach', runId?: string): ViewerState {
	return {
		focusedRunId: runId ?? null,
		runs: new Map(),
		lastSeq: 0,
		mode,
		attachedRunId: runId,
	};
}

export function viewerReducer(state: ViewerState, action: ViewerAction): ViewerState {
	switch (action.type) {
		case 'RESET':
			return createInitialState(state.mode, state.attachedRunId);

		case 'SET_MODE':
			return {
				...state,
				mode: action.mode,
				attachedRunId: action.runId,
				focusedRunId: action.runId ?? state.focusedRunId,
			};

		case 'APPLY_SNAPSHOT': {
			const { snapshot } = action;
			// P1: In attach mode, ignore snapshot.focusedRunId and force focus to attachedRunId
			const focusedRunId =
				state.mode === 'attach' && state.attachedRunId
					? state.attachedRunId
					: (snapshot.focusedRunId ?? state.focusedRunId);
			const newState = {
				...state,
				lastSeq: snapshot.seq,
				focusedRunId,
				runs: new Map(state.runs),
			};

			// Add run summaries (minimal info)
			for (const summary of snapshot.runs) {
				if (!newState.runs.has(summary.runId)) {
					newState.runs.set(summary.runId, {
						runId: summary.runId,
						projectId: '',
						status: summary.status,
						inputContent: summary.inputPreview ?? '',
						queuedAt: summary.createdAt,
						toolExecutions: [],
					});
				}
			}

			// Replay events if present
			if (snapshot.replay) {
				for (const entry of snapshot.replay) {
					const result = applyEvent(newState, entry.event, entry.runId, entry.seq);
					Object.assign(newState, result);
				}
			}

			return newState;
		}

		case 'EVENT':
			return applyEvent(state, action.event, action.runId, action.seq);

		default:
			return state;
	}
}

function applyEvent(
	state: ViewerState,
	event: RexSessionEvent,
	runId: RunId | undefined,
	seq: number,
): ViewerState {
	const newState = { ...state, lastSeq: seq, runs: new Map(state.runs) };

	// Helper to get or create run state
	const getOrCreateRun = (rid: string): RunState => {
		const existing = newState.runs.get(rid);
		if (existing) return { ...existing, toolExecutions: [...existing.toolExecutions] };
		return {
			runId: rid,
			projectId: '',
			status: 'queued',
			inputContent: '',
			toolExecutions: [],
		};
	};

	// In attach mode, only process events for the attached run
	const effectiveRunId = event.type.startsWith('run_') ? (event as { runId: string }).runId : runId;

	if (state.mode === 'attach' && state.attachedRunId && effectiveRunId !== state.attachedRunId) {
		return { ...state, lastSeq: seq };
	}

	switch (event.type) {
		case 'run_queued': {
			const run = getOrCreateRun(event.runId);
			run.projectId = event.projectId;
			run.status = 'queued';
			run.inputContent = event.input.content;
			run.queuedAt = event.queuedAt;
			newState.runs.set(event.runId, run);
			// In watch mode, focus on new runs
			if (state.mode === 'watch') {
				newState.focusedRunId = event.runId;
			}
			break;
		}

		case 'run_started': {
			const run = getOrCreateRun(event.runId);
			run.projectId = event.projectId;
			run.status = 'running';
			run.startedAt = event.startedAt;
			newState.runs.set(event.runId, run);
			if (state.mode === 'watch') {
				newState.focusedRunId = event.runId;
			}
			break;
		}

		case 'run_completed': {
			const run = getOrCreateRun(event.runId);
			run.status = 'completed';
			run.completedAt = event.completedAt;
			if (event.finalOutput) {
				run.assistantMessage = event.finalOutput;
			}
			newState.runs.set(event.runId, run);
			break;
		}

		case 'run_failed': {
			const run = getOrCreateRun(event.runId);
			run.status = 'failed';
			run.error = event.error;
			newState.runs.set(event.runId, run);
			break;
		}

		case 'run_cancelled': {
			const run = getOrCreateRun(event.runId);
			run.status = 'cancelled';
			run.cancelReason = event.reason;
			newState.runs.set(event.runId, run);
			break;
		}

		case 'message_start':
		case 'message_end': {
			if (!runId) break;
			const run = getOrCreateRun(runId);
			const message = event.message;
			if (message) {
				const content = extractMessageContent(message.content);
				if (message.role === 'user') {
					run.userMessage = content;
				} else if (message.role === 'assistant') {
					run.assistantMessage = content;
				}
			}
			newState.runs.set(runId, run);
			break;
		}

		case 'message_update': {
			if (!runId) break;
			const run = getOrCreateRun(runId);
			// Append text delta to assistant message
			if (event.textDelta) {
				run.assistantMessage = (run.assistantMessage ?? '') + event.textDelta;
			}
			newState.runs.set(runId, run);
			break;
		}

		case 'tool_execution_start': {
			if (!runId) break;
			const run = getOrCreateRun(runId);
			// Check if tool already exists (from permission request)
			const existingIdx = run.toolExecutions.findIndex((t) => t.toolUseId === event.toolUseId);
			if (existingIdx >= 0) {
				run.toolExecutions[existingIdx] = {
					...run.toolExecutions[existingIdx],
					status: 'running',
					startedAt: Date.now(),
				};
			} else {
				run.toolExecutions.push({
					toolUseId: event.toolUseId,
					toolName: event.toolName,
					input: event.input,
					status: 'running',
					startedAt: Date.now(),
				});
			}
			newState.runs.set(runId, run);
			break;
		}

		case 'tool_execution_end': {
			if (!runId) break;
			const run = getOrCreateRun(runId);
			const toolIdx = run.toolExecutions.findIndex((t) => t.toolUseId === event.toolUseId);
			// Extract output and mediaRefs from result.content, fallback to result.details.content
			let output = extractToolOutput(event.result.content);
			let mediaRefs = extractMediaRefs(event.result.content);
			if (
				!output &&
				event.result.details &&
				Array.isArray((event.result.details as Record<string, unknown>).content)
			) {
				const detailsContent = (event.result.details as Record<string, unknown>)
					.content as ContentBlock[];
				output = extractToolOutput(detailsContent);
				if (mediaRefs.length === 0) {
					mediaRefs = extractMediaRefs(detailsContent);
				}
			}
			const now = Date.now();

			if (toolIdx >= 0) {
				const tool = run.toolExecutions[toolIdx];
				run.toolExecutions[toolIdx] = {
					...tool,
					status: event.isError ? 'failed' : 'completed',
					// Don't overwrite existing output with empty string
					output: output || tool.output,
					mediaRefs: mediaRefs.length > 0 ? mediaRefs : tool.mediaRefs,
					endedAt: now,
					durationMs: event.durationMs ?? (tool.startedAt ? now - tool.startedAt : undefined),
				};
			} else {
				run.toolExecutions.push({
					toolUseId: event.toolUseId,
					toolName: event.toolName,
					input: {},
					status: event.isError ? 'failed' : 'completed',
					output,
					mediaRefs: mediaRefs.length > 0 ? mediaRefs : undefined,
					endedAt: now,
					durationMs: event.durationMs,
				});
			}
			newState.runs.set(runId, run);
			break;
		}

		case 'permission_request': {
			const run = getOrCreateRun(event.runId);
			run.status = 'awaiting_permission';
			run.permissionRequest = {
				requestId: event.requestId,
				toolUseId: event.toolUseId,
				toolName: event.toolName,
				toolInput: event.toolInput,
				actions: event.actions,
				requestedAt: event.requestedAt,
			};
			newState.runs.set(event.runId, run);
			break;
		}

		case 'permission_decision': {
			const run = getOrCreateRun(event.runId);
			run.permissionRequest = undefined;
			if (run.status === 'awaiting_permission') {
				run.status = 'running';
			}
			newState.runs.set(event.runId, run);
			break;
		}

		case 'notice': {
			// Could log notices but viewer doesn't track them in state
			break;
		}

		// CP-5d: Session runtime events - session-scoped, no specific run
		// These events describe harness process lifecycle and terminal bindings
		// No run-level state to update; they're tolerated but not rendered
		case 'continuation_key_observed':
		case 'user_input_received':
		case 'user_input_queued_in_flight':
		case 'user_input_applied_in_flight':
		case 'user_input_interrupt_requested':
		case 'user_input_interrupt_applied':
		case 'user_input_rejected':
		case 'harness_process_started':
		case 'harness_process_exited':
		case 'tmux_pane_bound':
		case 'tmux_pane_unbound':
		case 'ghostty_surface_bound':
		case 'ghostty_surface_unbound':
			// No-op: session runtime events are session-scoped metadata
			break;

		// Ignore other events
		default:
			break;
	}

	return newState;
}

// ============================================================================
// Helpers
// ============================================================================

function extractMessageContent(content: ContentBlock[] | string): string {
	if (typeof content === 'string') return content;
	return content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

function extractToolOutput(content: ContentBlock[]): string {
	return content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

function extractMediaRefs(content: ContentBlock[]): MediaRef[] {
	return content
		.filter(
			(
				b,
			): b is {
				type: 'media_ref';
				url: string;
				mimeType?: string;
				filename?: string;
				alt?: string;
			} => b.type === 'media_ref' && typeof (b as { url?: string }).url === 'string',
		)
		.map((b) => ({
			url: b.url,
			mimeType: b.mimeType,
			filename: b.filename,
			alt: b.alt,
		}));
}

/**
 * Get the currently focused run state.
 */
export function getFocusedRun(state: ViewerState): RunState | null {
	if (!state.focusedRunId) return null;
	return state.runs.get(state.focusedRunId) ?? null;
}

/**
 * Get a summary of all runs.
 */
export function getRunSummaries(
	state: ViewerState,
): Array<{ runId: string; status: RunStatus; inputPreview: string }> {
	return Array.from(state.runs.values()).map((run) => ({
		runId: run.runId,
		status: run.status,
		inputPreview: run.inputContent.slice(0, 80),
	}));
}
