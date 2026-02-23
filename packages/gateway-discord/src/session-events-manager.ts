import type { GatewayWsClient } from '@lherron/gateway-core';
import type {
	ControlPlaneSessionEvent,
	ControlPlaneSessionSubscribeAck,
	Envelope,
	PermissionAction,
	RenderFrame,
	RexSessionEvent,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'gateway-discord' });

// ============================================================================
// UI State Types (derived from session events)
// ============================================================================

interface ToolExecution {
	toolUseId: string;
	toolName: string;
	input: Record<string, unknown>;
	status: 'running' | 'completed' | 'failed';
	output?: string;
	/** Image attachments from tool result (base64 encoded) */
	images?: Array<{ data: string; mimeType: string }>;
	/** Media references from tool result (CP-hosted URLs) */
	mediaRefs?: Array<{ url: string; mimeType?: string; filename?: string; alt?: string }>;
}

interface RunState {
	runId: string;
	projectId: string;
	status: 'queued' | 'running' | 'awaiting_permission' | 'completed' | 'failed' | 'cancelled';
	inputContent: string;
	startedAt?: number;
	completedAt?: number;
	userMessage?: string;
	assistantMessage?: string;
	toolExecutions: ToolExecution[];
	permissionRequest?: {
		requestId: string;
		toolUseId: string;
		toolName: string;
		toolInput: Record<string, unknown>;
		actions: PermissionAction[];
	};
	// Discord-specific: track message IDs for this run
	discordMessageId?: string;
	discordChannelId?: string;
}

interface ProjectState {
	projectId: string;
	subscribed: boolean;
	lastSeq: number;
	runs: Map<string, RunState>;
	internalRunIds: Set<string>;
	focusedRunId?: string;
	/** Whether initial connect has happened (for replay-on-connect logic) */
	hadInitialConnect: boolean;
}

// ============================================================================
// Event Reducer
// ============================================================================

function processEvent(
	state: ProjectState,
	event: RexSessionEvent,
	runId: string | undefined,
	seq: number,
): ProjectState {
	const newState = { ...state, lastSeq: seq, runs: new Map(state.runs) };

	const getOrCreateRun = (rid: string): RunState => {
		const existing = newState.runs.get(rid);
		if (existing) return { ...existing };
		return {
			runId: rid,
			projectId: state.projectId,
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
				} else if (message.role === 'assistant' && content) {
					// Only set assistantMessage if there's actual content
					// Don't overwrite accumulated streaming content with empty message
					run.assistantMessage = content;
				}
			}
			newState.runs.set(runId, run);
			break;
		}

		case 'message_update': {
			if (!runId) break;
			const run = getOrCreateRun(runId);
			// Accumulate text deltas for streaming
			if (event.textDelta) {
				run.assistantMessage = (run.assistantMessage ?? '') + event.textDelta;
			}
			// Also handle full content blocks if present
			if (event.contentBlocks) {
				const textContent = event.contentBlocks
					.filter((b): b is { type: 'text'; text: string } => b.type === 'text')
					.map((b) => b.text)
					.join('');
				if (textContent) {
					run.assistantMessage = textContent;
				}
			}
			newState.runs.set(runId, run);
			break;
		}

		case 'tool_execution_start': {
			if (!runId) break;
			const run = getOrCreateRun(runId);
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

			// Extract output from result content blocks
			// Check both result.content and result.details.content (pi-session sends both)
			let output = '';
			const images: Array<{ data: string; mimeType: string }> = [];
			const mediaRefs: Array<{ url: string; mimeType?: string; filename?: string; alt?: string }> =
				[];
			const result = event.result as {
				content?: Array<{
					type: string;
					text?: string;
					data?: string;
					mimeType?: string;
					url?: string;
					filename?: string;
					alt?: string;
				}>;
				details?: {
					content?: Array<{
						type: string;
						text?: string;
						data?: string;
						mimeType?: string;
						url?: string;
						filename?: string;
						alt?: string;
					}>;
				};
			};
			const contentBlocks = result?.content ?? result?.details?.content ?? [];
			if (Array.isArray(contentBlocks)) {
				for (const block of contentBlocks) {
					if (block.type === 'text' && block.text) {
						output += block.text;
					} else if (block.type === 'image' && block.data && block.mimeType) {
						images.push({ data: block.data, mimeType: block.mimeType });
					} else if (block.type === 'media_ref') {
						const url = block.url;
						if (!url) continue;
						mediaRefs.push({
							url,
							mimeType: block.mimeType,
							filename: block.filename,
							alt: block.alt,
						});
					}
				}
			}

			// Only update if we have output, or if this is a new tool
			const existingOutput = toolIdx >= 0 ? run.toolExecutions[toolIdx].output : undefined;
			const existingImages = toolIdx >= 0 ? run.toolExecutions[toolIdx].images : undefined;
			const existingMediaRefs = toolIdx >= 0 ? run.toolExecutions[toolIdx].mediaRefs : undefined;
			const finalOutput = output || existingOutput || '';
			const finalImages = images.length > 0 ? images : existingImages;
			const finalMediaRefs = mediaRefs.length > 0 ? mediaRefs : existingMediaRefs;

			if (toolIdx >= 0) {
				run.toolExecutions[toolIdx] = {
					...run.toolExecutions[toolIdx],
					status: event.isError ? 'failed' : 'completed',
					output: finalOutput,
					images: finalImages,
					mediaRefs: finalMediaRefs,
				};
			} else {
				run.toolExecutions.push({
					toolUseId: event.toolUseId,
					toolName: event.toolName,
					input: {},
					status: event.isError ? 'failed' : 'completed',
					output: finalOutput,
					images: finalImages,
					mediaRefs: finalMediaRefs,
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

		default:
			break;
	}

	return newState;
}

// ============================================================================
// Convert RunState to RenderFrame (for compatibility with existing render.ts)
// ============================================================================

function formatToolSummary(_toolName: string, toolInput: Record<string, unknown>): string {
	const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}...` : s);

	// Show the first meaningful string value from the input
	for (const [key, value] of Object.entries(toolInput)) {
		if (typeof value === 'string' && value.length > 0) {
			return `\`${truncate(value, 80)}\``;
		}
	}

	// Fallback to JSON if no string values
	const json = JSON.stringify(toolInput);
	return json.length > 2 ? truncate(json, 80) : '';
}

export function runStateToFrame(run: RunState): RenderFrame {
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
	const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}...` : s);

	// Collect all mediaRefs to add at the end (so image attachments appear at bottom)
	const allMediaRefs: Array<{ url: string; mimeType?: string; filename?: string; alt?: string }> =
		[];

	// Add tool history
	for (const tool of run.toolExecutions) {
		blocks.push({
			t: 'tool',
			toolName: tool.toolName,
			summary: formatToolSummary(tool.toolName, tool.input),
			output: tool.output,
			images: tool.images,
			approved: tool.status === 'completed' ? true : tool.status === 'failed' ? false : undefined,
		});
		// Collect mediaRefs instead of adding them inline
		if (tool.mediaRefs && tool.mediaRefs.length > 0) {
			allMediaRefs.push(...tool.mediaRefs);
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

	// Add all collected mediaRefs at the end (so image attachments appear at bottom)
	for (const media of allMediaRefs) {
		blocks.push({
			t: 'media_ref',
			url: media.url,
			mimeType: media.mimeType,
			filename: media.filename,
			alt: media.alt,
		});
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

	return {
		runId: run.runId,
		projectId: run.projectId,
		phase,
		title: `${phase === 'permission' ? '🔐' : phase === 'final' ? '✅' : phase === 'error' ? '❌' : '⚙️'} ${truncate(run.inputContent, 100)}`,
		blocks: blocks.length ? blocks : [{ t: 'markdown', md: '...' }],
		actions,
		statusLine: run.status,
		updatedAt: Date.now(),
	};
}

// ============================================================================
// Session Events Manager
// ============================================================================

export type OnRenderCallback = (
	projectId: string,
	runId: string,
	frame: RenderFrame,
	run: RunState,
) => void;
export type OnRunQueuedCallback = (projectId: string, runId: string, inputContent: string) => void;

export interface SessionEventsManagerOptions {
	/**
	 * Request replay of last completed run on initial connect (watch mode).
	 * Only applies to initial connect, not reconnects.
	 * Default: false (no replay on initial connect).
	 */
	replayLastRunOnConnect?: boolean;
}

export class SessionEventsManager {
	private projects = new Map<string, ProjectState>();
	private ws: GatewayWsClient;
	private gatewayId: string;
	private onRender: OnRenderCallback;
	private onRunQueued?: OnRunQueuedCallback;
	private options: SessionEventsManagerOptions;

	constructor(
		ws: GatewayWsClient,
		gatewayId: string,
		onRender: OnRenderCallback,
		onRunQueued?: OnRunQueuedCallback,
		options: SessionEventsManagerOptions = {},
	) {
		this.ws = ws;
		this.gatewayId = gatewayId;
		this.onRender = onRender;
		this.onRunQueued = onRunQueued;
		this.options = options;

		// Set up event handlers
		this.ws.on('cp.session.subscribe.ack', (env: Envelope) => {
			this.handleSubscribeAck(env);
		});

		this.ws.on('cp.session.event', (env: Envelope) => {
			this.handleEvent(env);
		});
	}

	/**
	 * Subscribe to a project's session events.
	 * If we already have state for this project (from a previous connection),
	 * we'll request resync from our last seen seq.
	 */
	subscribe(projectId: string): void {
		const existing = this.projects.get(projectId);
		const lastSeq = existing?.lastSeq ?? 0;
		const hadInitialConnect = existing?.hadInitialConnect ?? false;

		log.debug('session.subscribe', {
			message: `Subscribing to project ${projectId}`,
			trace: { gatewayId: this.gatewayId, projectId },
			data: { lastSeq, hadInitialConnect },
		});

		if (!existing) {
			this.projects.set(projectId, {
				projectId,
				subscribed: false,
				lastSeq: 0,
				runs: new Map(),
				internalRunIds: new Set(),
				hadInitialConnect: false,
			});
		} else {
			existing.subscribed = false;
		}

		// Build subscribe request
		const subscribeReq: {
			projectId: string;
			mode: 'watch';
			wantSnapshot: boolean;
			since?: { seq: number };
			replayOnConnect?: { scope: string };
		} = {
			projectId,
			mode: 'watch',
			wantSnapshot: true,
		};

		// For reconnect, include since.seq
		if (lastSeq > 0) {
			subscribeReq.since = { seq: lastSeq };
		}
		// For initial connect, optionally request replay of last completed run
		else if (!hadInitialConnect && this.options.replayLastRunOnConnect) {
			subscribeReq.replayOnConnect = { scope: 'last_run_completed' };
		}

		// Mark initial connect as done
		const state = this.projects.get(projectId);
		if (state) {
			state.hadInitialConnect = true;
		}

		this.ws.send('gateway.session.subscribe', subscribeReq);
	}

	/**
	 * Unsubscribe from a project's session events.
	 */
	unsubscribe(projectId: string): void {
		this.projects.delete(projectId);
	}

	/**
	 * Send user input for a project.
	 */
	sendInput(
		projectId: string,
		content: string,
		conversation?: {
			kind: 'discord' | 'slack' | 'terminal' | 'macos';
			workspaceId?: string;
			channelId?: string;
			threadId?: string;
			userId?: string;
		},
		ui?: {
			gatewayId: string;
			kind: 'message' | 'thread' | 'stream';
			id: string;
			channelId?: string;
		},
	): void {
		this.ws.send('gateway.session.input', {
			projectId,
			content,
			conversation,
			ui,
		});
	}

	/**
	 * Send an action (e.g., permission decision).
	 */
	sendAction(projectId: string, runId: string, actionId: string): void {
		this.ws.send('gateway.session.action', {
			projectId,
			runId,
			actionId,
			at: Date.now(),
		});
	}

	/**
	 * Get current run state for a project/run.
	 */
	getRunState(projectId: string, runId: string): RunState | undefined {
		return this.projects.get(projectId)?.runs.get(runId);
	}

	/**
	 * Update Discord message tracking for a run.
	 */
	setDiscordMessage(projectId: string, runId: string, messageId: string, channelId: string): void {
		const project = this.projects.get(projectId);
		if (!project) return;

		const run = project.runs.get(runId);
		if (run) {
			run.discordMessageId = messageId;
			run.discordChannelId = channelId;
		}
	}

	private handleSubscribeAck(env: Envelope): void {
		const payload = env.payload as ControlPlaneSessionSubscribeAck;
		const { projectId, snapshot } = payload;

		const state = this.projects.get(projectId);
		if (!state) return;

		state.subscribed = true;
		state.lastSeq = snapshot?.seq ?? 0;
		state.focusedRunId = snapshot?.focusedRunId;

		log.info('session.subscribed', {
			message: `Subscribed to project ${projectId}`,
			trace: { gatewayId: this.gatewayId, projectId },
			data: { seq: state.lastSeq, focusedRunId: state.focusedRunId },
		});

		// Replay events if any (replay entries now include seq and runId)
		// Dedupe: only process entries with seq > our current lastSeq
		if (snapshot?.replay) {
			for (const entry of snapshot.replay) {
				const currentState = this.projects.get(projectId);
				if (currentState && entry.seq <= currentState.lastSeq) {
					continue; // Skip already-seen events
				}
				if (entry.runId && currentState?.internalRunIds.has(entry.runId)) {
					continue;
				}
				this.processAndEmit(projectId, entry.event, entry.runId, entry.seq);
			}
		}
	}

	private handleEvent(env: Envelope): void {
		const payload = env.payload as ControlPlaneSessionEvent;
		const { projectId, event, runId, seq } = payload;
		const isInternal = payload.run?.visibility === 'internal';

		// Dedupe: ignore events with seq <= lastSeq (may overlap with replay)
		const state = this.projects.get(projectId);
		if (state && seq <= state.lastSeq) {
			log.debug('session.event.dedupe', {
				message: `Ignoring duplicate event: ${event.type}`,
				trace: { gatewayId: this.gatewayId, projectId, runId },
				data: { eventType: event.type, seq, lastSeq: state.lastSeq },
			});
			return;
		}
		if (state && runId && (isInternal || state.internalRunIds.has(runId))) {
			state.lastSeq = seq;
			if (isInternal) {
				state.internalRunIds.add(runId);
			}
			return;
		}

		log.info('session.event.received', {
			message: `Received event: ${event.type}`,
			trace: { gatewayId: this.gatewayId, projectId, runId },
			data: { eventType: event.type, seq },
		});

		this.processAndEmit(projectId, event, runId, seq);
	}

	private processAndEmit(
		projectId: string,
		event: RexSessionEvent,
		runId: string | undefined,
		seq: number,
	): void {
		const state = this.projects.get(projectId);
		if (!state) return;

		const newState = processEvent(state, event, runId, seq);
		this.projects.set(projectId, newState);

		// Notify about new runs being queued (so Discord can associate messages)
		if (event.type === 'run_queued' && this.onRunQueued) {
			this.onRunQueued(event.projectId, event.runId, event.input.content);
		}

		// Determine which run was affected
		const affectedRunId = this.getAffectedRunId(event, runId);
		if (affectedRunId) {
			const run = newState.runs.get(affectedRunId);
			if (run) {
				const frame = runStateToFrame(run);
				this.onRender(projectId, affectedRunId, frame, run);
			}
		}
	}

	private getAffectedRunId(event: RexSessionEvent, contextRunId?: string): string | undefined {
		switch (event.type) {
			case 'run_queued':
			case 'run_started':
			case 'run_completed':
			case 'run_failed':
			case 'run_cancelled':
			case 'permission_request':
			case 'permission_decision':
				return event.runId;
			default:
				return contextRunId;
		}
	}
}
