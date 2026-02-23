import { randomUUID } from 'node:crypto';
import { GatewayWsClient } from '@lherron/gateway-core';
import type {
	ControlPlaneSessionEvent,
	ControlPlaneSessionSubscribeAck,
	Envelope,
	PermissionAction,
	RenderFrame,
	RexSessionEvent,
} from '@lherron/shared';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';

// Reconnection constants
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30000;
const BACKOFF_MULTIPLIER = 2;

// ============================================================================
// UI State Types (derived from session events)
// ============================================================================

interface ToolExecution {
	toolUseId: string;
	toolName: string;
	input: Record<string, unknown>;
	status: 'running' | 'completed' | 'failed';
	output?: string;
	mediaRefs?: Array<{ url: string; mimeType?: string; filename?: string; alt?: string }>;
}

interface RunState {
	runId: string;
	projectId: string;
	status: 'queued' | 'running' | 'awaiting_permission' | 'completed' | 'failed' | 'cancelled';
	inputContent: string;
	startedAt?: number;
	completedAt?: number;
	// User message
	userMessage?: string;
	// Assistant response (final text)
	assistantMessage?: string;
	// Tool executions
	toolExecutions: ToolExecution[];
	// Permission request (if any)
	permissionRequest?: {
		requestId: string;
		toolUseId: string;
		toolName: string;
		toolInput: Record<string, unknown>;
		actions: PermissionAction[];
	};
}

interface UIState {
	focusedRunId: string | null;
	runs: Map<string, RunState>;
	lastSeq: number;
}

type UIAction =
	| { type: 'RESET' }
	| { type: 'SET_SNAPSHOT'; focusedRunId?: string; seq: number }
	| { type: 'EVENT'; event: RexSessionEvent; runId?: string; seq: number };

function uiReducer(state: UIState, action: UIAction): UIState {
	switch (action.type) {
		case 'RESET':
			return { focusedRunId: null, runs: new Map(), lastSeq: 0 };

		case 'SET_SNAPSHOT':
			return {
				...state,
				focusedRunId: action.focusedRunId ?? state.focusedRunId,
				lastSeq: action.seq,
			};

		case 'EVENT': {
			const { event, runId, seq } = action;
			const newState = { ...state, lastSeq: seq, runs: new Map(state.runs) };

			// Get or create run state
			const getOrCreateRun = (rid: string): RunState => {
				const existing = newState.runs.get(rid);
				if (existing) return { ...existing };
				return {
					runId: rid,
					projectId: '',
					status: 'queued',
					inputContent: '',
					toolExecutions: [],
				};
			};

			switch (event.type) {
				case 'run_queued': {
					const run = getOrCreateRun(event.runId);
					run.projectId = event.projectId;
					run.status = 'queued';
					run.inputContent = event.input.content;
					newState.runs.set(event.runId, run);
					newState.focusedRunId = event.runId;
					break;
				}

				case 'run_started': {
					const run = getOrCreateRun(event.runId);
					run.status = 'running';
					run.startedAt = event.startedAt;
					newState.runs.set(event.runId, run);
					newState.focusedRunId = event.runId;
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
					newState.runs.set(event.runId, run);
					break;
				}

				case 'run_cancelled': {
					const run = getOrCreateRun(event.runId);
					run.status = 'cancelled';
					newState.runs.set(event.runId, run);
					break;
				}

				case 'message_start':
				case 'message_end': {
					if (!runId) break;
					const run = getOrCreateRun(runId);
					const message = event.message;
					if (message) {
						const content =
							typeof message.content === 'string'
								? message.content
								: message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
						if (message.role === 'user') {
							run.userMessage = content;
						} else if (message.role === 'assistant') {
							run.assistantMessage = content;
						}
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
						};
					} else {
						run.toolExecutions.push({
							toolUseId: event.toolUseId,
							toolName: event.toolName,
							input: event.input,
							status: 'running',
						});
					}
					newState.runs.set(runId, run);
					break;
				}

				case 'tool_execution_end': {
					if (!runId) break;
					const run = getOrCreateRun(runId);
					const toolIdx = run.toolExecutions.findIndex((t) => t.toolUseId === event.toolUseId);
					if (toolIdx >= 0) {
						const content = event.result.content;
						const output = content.map((b) => (b.type === 'text' ? b.text : '')).join('');
						const mediaRefs = content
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
						run.toolExecutions[toolIdx] = {
							...run.toolExecutions[toolIdx],
							status: event.isError ? 'failed' : 'completed',
							output,
							mediaRefs: mediaRefs.length > 0 ? mediaRefs : run.toolExecutions[toolIdx].mediaRefs,
						};
					} else {
						const content = event.result.content;
						const output = content.map((b) => (b.type === 'text' ? b.text : '')).join('');
						const mediaRefs = content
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
						run.toolExecutions.push({
							toolUseId: event.toolUseId,
							toolName: event.toolName,
							input: {},
							status: event.isError ? 'failed' : 'completed',
							output,
							mediaRefs: mediaRefs.length > 0 ? mediaRefs : undefined,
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

				// Ignore other events for now
				default:
					break;
			}

			return newState;
		}

		default:
			return state;
	}
}

// ============================================================================
// Convert UIState to RenderFrame (for compatibility with existing components)
// ============================================================================

function toRenderFrame(state: UIState): RenderFrame | null {
	const runId = state.focusedRunId;
	if (!runId) return null;

	const run = state.runs.get(runId);
	if (!run) return null;

	const phase =
		run.status === 'queued'
			? 'queued'
			: run.status === 'awaiting_permission'
				? 'permission'
				: run.status === 'running'
					? 'progress'
					: run.status === 'completed'
						? 'final'
						: 'error';

	const blocks: RenderFrame['blocks'] = [];

	// Add tool history
	for (const tool of run.toolExecutions) {
		blocks.push({
			t: 'tool',
			toolName: tool.toolName,
			summary: formatToolSummary(tool.toolName, tool.input),
			output: tool.output,
		});
		if (tool.mediaRefs && tool.mediaRefs.length > 0) {
			for (const media of tool.mediaRefs) {
				blocks.push({
					t: 'media_ref',
					url: media.url,
					mimeType: media.mimeType,
					filename: media.filename,
					alt: media.alt,
				});
			}
		}
	}

	// Add permission request tool info
	if (run.permissionRequest) {
		const { toolName, toolInput } = run.permissionRequest;
		if (toolName === 'Bash' && typeof toolInput.command === 'string') {
			blocks.push({ t: 'code', lang: 'bash', code: toolInput.command });
		} else {
			blocks.push({
				t: 'code',
				lang: 'json',
				code: JSON.stringify(toolInput, null, 2),
			});
		}
	}

	// Add assistant message
	if (run.assistantMessage) {
		blocks.push({ t: 'markdown', md: run.assistantMessage });
	} else if (phase === 'progress') {
		// Show current activity
		const runningTool = run.toolExecutions.find((t) => t.status === 'running');
		if (runningTool) {
			blocks.push({
				t: 'markdown',
				md: formatToolSummary(runningTool.toolName, runningTool.input),
			});
		} else {
			blocks.push({ t: 'markdown', md: '...' });
		}
	}

	// Build actions for permission request
	let actions: RenderFrame['actions'];
	if (run.permissionRequest) {
		actions = run.permissionRequest.actions.map((a) => ({
			id: a.id,
			kind: a.kind,
			label: a.label,
			style: a.style,
		}));
	}

	const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}...` : s);

	return {
		runId,
		projectId: run.projectId,
		phase,
		title: `${phase === 'permission' ? '🔐' : phase === 'final' ? '✅' : phase === 'error' ? '❌' : '⚙️'} ${truncate(run.inputContent, 100)}`,
		blocks: blocks.length ? blocks : [{ t: 'markdown', md: '...' }],
		actions,
		statusLine: run.status,
		updatedAt: Date.now(),
	};
}

function formatToolSummary(toolName: string, toolInput: Record<string, unknown>): string {
	const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}...` : s);

	switch (toolName) {
		case 'Bash':
			if (typeof toolInput.command === 'string') {
				return `\`${truncate(toolInput.command, 80)}\``;
			}
			break;
		case 'Read':
			if (typeof toolInput.file_path === 'string') {
				return `Read \`${truncate(toolInput.file_path, 60)}\``;
			}
			break;
		case 'Write':
			if (typeof toolInput.file_path === 'string') {
				return `Write \`${truncate(toolInput.file_path, 60)}\``;
			}
			break;
		case 'Edit':
			if (typeof toolInput.file_path === 'string') {
				return `Edit \`${truncate(toolInput.file_path, 60)}\``;
			}
			break;
	}
	return toolName;
}

// ============================================================================
// Hook
// ============================================================================

export interface UseSessionEventsConnectionOptions {
	wsUrl: string;
	authToken: string;
	gatewayId?: string;
	projectId: string;
	mode: 'watch' | 'attach';
	runId?: string;
	streamId?: string;
	/**
	 * Request replay of last completed run on initial connect (watch mode).
	 * Only applies to initial connect, not reconnects.
	 * Default: false (no replay on initial connect in watch mode).
	 */
	replayLastRunOnConnect?: boolean;
}

export interface UseSessionEventsConnectionResult {
	status: ConnectionStatus;
	frame: RenderFrame | null;
	error: string | null;
	subscribed: boolean;
	focusedRunId: string | null;
	sendAction: (actionId: string) => void;
	sendInput: (content: string) => void;
}

export function useSessionEventsConnection(
	opts: UseSessionEventsConnectionOptions,
): UseSessionEventsConnectionResult {
	const [status, setStatus] = useState<ConnectionStatus>('connecting');
	const [error, setError] = useState<string | null>(null);
	const [subscribed, setSubscribed] = useState(false);

	const [uiState, dispatch] = useReducer(uiReducer, {
		focusedRunId: opts.runId ?? null,
		runs: new Map(),
		lastSeq: 0,
	});

	const clientRef = useRef<GatewayWsClient | null>(null);
	const gatewayIdRef = useRef<string>(opts.gatewayId ?? `terminal-${randomUUID().slice(0, 8)}`);
	const backoffRef = useRef<number>(INITIAL_BACKOFF_MS);
	const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mountedRef = useRef<boolean>(true);
	// Track last seen seq for resync on reconnect
	const lastSeqRef = useRef<number>(0);
	// Track whether this is the initial connection (vs reconnect)
	const isInitialConnectRef = useRef<boolean>(true);
	// Defensive suppression for runs marked internal.
	const internalRunIdsRef = useRef<Set<string>>(new Set());

	useEffect(() => {
		mountedRef.current = true;
		const gatewayId = gatewayIdRef.current;
		const streamId = opts.streamId ?? 'main';

		const connect = () => {
			if (!mountedRef.current) return;

			const client = new GatewayWsClient({
				url: opts.wsUrl,
				hello: {
					gatewayId,
					kind: 'terminal',
					capabilities: {
						supportsEdits: true,
						supportsButtons: true,
						supportsReactions: false,
						maxMessageChars: 100000,
					},
					authToken: opts.authToken,
				},
			});

			clientRef.current = client;

			client.on('open', () => {
				if (mountedRef.current) {
					setStatus('connecting');
				}
			});

			client.on('cp.hello', () => {
				if (!mountedRef.current) return;
				setStatus('connected');
				setError(null);
				backoffRef.current = INITIAL_BACKOFF_MS;

				// Build subscribe request
				const subscribeReq: {
					projectId: string;
					mode: 'watch' | 'attach';
					runId?: string;
					streamId: string;
					wantSnapshot: boolean;
					since?: { seq: number };
					replayOnConnect?: { scope: string };
				} = {
					projectId: opts.projectId,
					mode: opts.mode,
					runId: opts.runId,
					streamId,
					wantSnapshot: true,
				};

				// For reconnect, include since.seq
				if (lastSeqRef.current > 0) {
					subscribeReq.since = { seq: lastSeqRef.current };
				}
				// For initial connect, optionally request replay of last run
				else if (isInitialConnectRef.current) {
					if (opts.mode === 'watch' && opts.replayLastRunOnConnect) {
						subscribeReq.replayOnConnect = { scope: 'last_run_completed' };
					}
					// Note: attach mode with runId gets a bounded replay by default
					isInitialConnectRef.current = false;
				}

				client.send('gateway.session.subscribe', subscribeReq);
			});

			// Handle new session events protocol
			client.on('cp.session.subscribe.ack', (env: Envelope) => {
				if (!mountedRef.current) return;
				const ack = env.payload as ControlPlaneSessionSubscribeAck;
				setSubscribed(true);
				const snapshotSeq = ack.snapshot?.seq ?? 0;
				// Update lastSeqRef for future reconnects
				if (snapshotSeq > lastSeqRef.current) {
					lastSeqRef.current = snapshotSeq;
				}
				dispatch({
					type: 'SET_SNAPSHOT',
					focusedRunId: ack.snapshot?.focusedRunId,
					seq: snapshotSeq,
				});
				// Replay events if any (replay entries now include seq and runId)
				if (ack.snapshot?.replay) {
					for (const entry of ack.snapshot.replay) {
						// Track highest seq from replay
						if (entry.seq > lastSeqRef.current) {
							lastSeqRef.current = entry.seq;
						}
						if (entry.runId && internalRunIdsRef.current.has(entry.runId)) {
							continue;
						}
						dispatch({
							type: 'EVENT',
							event: entry.event,
							runId: entry.runId,
							seq: entry.seq,
						});
					}
				}
			});

			client.on('cp.session.event', (env: Envelope) => {
				if (!mountedRef.current) return;
				const payload = env.payload as ControlPlaneSessionEvent;
				// Dedupe: ignore events with seq <= lastSeq (may overlap with replay)
				if (payload.seq <= lastSeqRef.current) {
					return;
				}
				// Track highest seq for resync on reconnect
				lastSeqRef.current = payload.seq;
				if (payload.runId && payload.run?.visibility === 'internal') {
					internalRunIdsRef.current.add(payload.runId);
					return;
				}
				if (payload.runId && internalRunIdsRef.current.has(payload.runId)) {
					return;
				}
				dispatch({
					type: 'EVENT',
					event: payload.event,
					runId: payload.runId,
					seq: payload.seq,
				});
			});

			// Ignore deprecated protocol events
			client.on('cp.subscribe.ack', () => {});
			client.on('cp.render', () => {});

			client.on('close', () => {
				if (!mountedRef.current) return;
				setSubscribed(false);
				scheduleReconnect();
			});

			client.on('error', (err: Error) => {
				if (!mountedRef.current) return;
				setError(err.message);
				scheduleReconnect();
			});

			client.connect().catch((err) => {
				if (!mountedRef.current) return;
				setError(err instanceof Error ? err.message : String(err));
				scheduleReconnect();
			});
		};

		const scheduleReconnect = () => {
			if (!mountedRef.current) return;

			if (clientRef.current) {
				clientRef.current.close();
				clientRef.current = null;
			}

			setStatus('reconnecting');
			dispatch({ type: 'RESET' });
			const delay = backoffRef.current;
			backoffRef.current = Math.min(backoffRef.current * BACKOFF_MULTIPLIER, MAX_BACKOFF_MS);

			if (reconnectTimerRef.current) {
				clearTimeout(reconnectTimerRef.current);
			}

			reconnectTimerRef.current = setTimeout(() => {
				if (mountedRef.current) {
					setStatus('connecting');
					connect();
				}
			}, delay);
		};

		connect();

		return () => {
			mountedRef.current = false;
			if (reconnectTimerRef.current) {
				clearTimeout(reconnectTimerRef.current);
				reconnectTimerRef.current = null;
			}
			if (clientRef.current) {
				clientRef.current.close();
				clientRef.current = null;
			}
		};
	}, [
		opts.wsUrl,
		opts.authToken,
		opts.projectId,
		opts.mode,
		opts.runId,
		opts.streamId,
		opts.replayLastRunOnConnect,
	]);

	const sendAction = useCallback(
		(actionId: string) => {
			const client = clientRef.current;
			if (!client || !uiState.focusedRunId) return;

			// Use new session action protocol
			client.send('gateway.session.action', {
				projectId: opts.projectId,
				runId: uiState.focusedRunId,
				actionId,
				at: Date.now(),
			});
		},
		[uiState.focusedRunId, opts.projectId],
	);

	const sendInput = useCallback(
		(content: string) => {
			const client = clientRef.current;
			if (!client) return;

			// Use new session input protocol
			client.send('gateway.session.input', {
				projectId: opts.projectId,
				content,
			});
		},
		[opts.projectId],
	);

	// Convert UI state to RenderFrame for compatibility
	const frame = toRenderFrame(uiState);

	return {
		status,
		frame,
		error,
		subscribed,
		focusedRunId: uiState.focusedRunId,
		sendAction,
		sendInput,
	};
}
