import { randomUUID } from 'node:crypto';
import type {
	GatewayId,
	LedgerEvent,
	Message,
	NormalizedInput,
	ProjectConfig,
	ProjectId,
	RexSessionEvent,
	Run,
	RunDetail,
	RunId,
	RunSummary,
	SessionBackend,
	SessionEventRunMeta,
	SessionId,
	SessionRecord,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import { resolveAttachmentRefs } from './attachments.js';
import { HookEventHandler } from './hook-event-handler.js';
import type { Ledger } from './ledger.js';
import { PromptComposer } from './prompt-composer.js';
import type {
	IRunHistoryRepository,
	IRunOutputsRepository,
	ISessionRepository,
	IWorkItemEventsRepository,
} from './repository-interfaces.js';
import { RunCompleter } from './run-completer.js';
import { RunStarter } from './run-starter.js';
import { transitionRunStatus } from './run-state-machine.js';
import { RunStore } from './run-store.js';
import { truncateText } from './run-text.js';
import type { RuntimePatchStore } from './runtime-patch-store.js';

const log = createLogger({ component: 'control-plane' });

const MAX_TOOL_INPUT_BYTES = Number.parseInt(process.env.CP_TOOL_INPUT_MAX_BYTES || '16384', 10);
const MAX_TOOL_OUTPUT_BYTES = Number.parseInt(process.env.CP_TOOL_OUTPUT_MAX_BYTES || '65536', 10);
const MAX_RESPONSE_BYTES = Number.parseInt(process.env.CP_RUN_RESPONSE_MAX_BYTES || '131072', 10);
const INTERNAL_RUN_KINDS = new Set(['heartbeat', 'cron.isolated', 'cron.maintenance']);

const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const DEFAULT_WAIT_POLL_INTERVAL_MS = 100;

function stringifyToolValue(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
		return String(value);
	}
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function extractTextFromContent(content: Message['content']): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
			.filter(Boolean)
			.join('\n');
	}
	return '';
}

function extractTextFromMessage(message: Message): string {
	return extractTextFromContent(message.content);
}

type EmitEvent = (
	projectId: ProjectId,
	event: RexSessionEvent,
	runId?: RunId,
	sessionId?: SessionId,
) => void;

/** Max completed runs to retain per session for replay */
const MAX_COMPLETED_RUNS_PER_SESSION = 5;

/** Max sessions to include in space-level snapshots */
const MAX_SESSIONS_IN_SNAPSHOT = 20;

/**
 * Generate a key for session-scoped storage.
 * Uses sessionId if available, otherwise falls back to projectId for backward compatibility.
 */
function sessionKey(projectId: ProjectId, sessionId?: SessionId): string {
	return sessionId ? `${projectId}:${sessionId}` : projectId;
}

/**
 * Extract sessionId from run metadata (passed from session resolution).
 */
function getSessionIdFromRun(run: Run): SessionId | undefined {
	return run.sessionId ?? run.input.metadata?.sessionId;
}

export class RunManager {
	private readonly store: RunStore;
	// Track approval info by toolUseId for inclusion in tool history
	private readonly pendingApprovals = new Map<string, { approved: boolean; source: string }>();
	// Track current turn ID per run for event correlation
	private readonly turnIds = new Map<RunId, string>();
	private readonly assistantDrafts = new Map<RunId, string>();
	private readonly promptComposer: PromptComposer;
	private readonly runStarter: RunStarter;
	private readonly hookEventHandler: HookEventHandler;
	private readonly runCompleter: RunCompleter;

	constructor(
		private readonly deps: {
			session: SessionBackend;
			ledger: Ledger;
			runHistory?: IRunHistoryRepository;
			runOutputs: IRunOutputsRepository;
			stateDir: string;
			runtimePatches: RuntimePatchStore;
			sessionRepo: ISessionRepository;
			workItemEvents?: IWorkItemEventsRepository;
			getGatewayConnected: (gatewayId: GatewayId) => boolean;
			getProject: (projectId: ProjectId) => ProjectConfig | undefined;
			getSession: (sessionId: SessionId) => SessionRecord | undefined;
			emitEvent: EmitEvent;
			/** Optional callback when a run completes with output — used for agentchat mirroring */
			onRunOutputReady?: (run: Run, output: string) => void;
		},
	) {
		this.store = new RunStore({ runHistory: deps.runHistory });
		this.promptComposer = new PromptComposer({
			runtimePatches: deps.runtimePatches,
		});
		this.runStarter = new RunStarter({
			session: deps.session,
			ledger: deps.ledger,
			promptComposer: this.promptComposer,
			getGatewayConnected: deps.getGatewayConnected,
			getProject: deps.getProject,
			getSession: deps.getSession,
			resolveAttachments: ({ attachments, projectId, runId }) =>
				resolveAttachmentRefs(attachments, {
					stateDir: deps.stateDir,
					projectId,
					runId,
				}),
		});
		this.runCompleter = new RunCompleter({
			session: deps.session,
			runOutputs: deps.runOutputs,
			stateDir: deps.stateDir,
			emitEvent: deps.emitEvent,
			setStatus: (projectId, runId, status) => this.setStatus(projectId, runId, status),
			getSessionEventsPath: (sessionId) => `${deps.stateDir}/sessions/${sessionId}/events.jsonl`,
		});
		this.hookEventHandler = new HookEventHandler({
			emitEvent: deps.emitEvent,
			recordToolStart: (run, toolUseId, toolName, toolInput, summary) =>
				this.recordToolStart(run, toolUseId, toolName, toolInput, summary),
			recordToolEnd: (run, opts) => this.recordToolEnd(run, opts),
			takeApprovalInfo: (toolUseId) => this.takeApprovalInfo(toolUseId),
			onCompleteRun: (projectId, run, hook, sessionId) => {
				this.completeRun(projectId, run, hook, 'hook').catch((e) => {
					log.warn('completeRun failed', {
						trace: { projectId, runId: run.runId, sessionId },
						err: { message: e instanceof Error ? e.message : String(e) },
					});
				});
			},
		});
	}

	/**
	 * Get active run for a space (backward compatible - returns first active run).
	 * For session-scoped lookup, use getActiveRunForSession.
	 */
	getActiveRun(projectId: ProjectId): Run | undefined {
		// For backward compatibility, find first active run for space
		for (const run of this.store.activeRuns()) {
			if (run.projectId === projectId) return run;
		}
		return undefined;
	}

	/**
	 * Get active run for a specific session.
	 */
	getActiveRunForSession(projectId: ProjectId, sessionId?: SessionId): Run | undefined {
		const key = sessionKey(projectId, sessionId);
		return this.store.getActive(key);
	}

	getRun(runId: RunId): Run | undefined {
		return this.store.getRun(runId);
	}

	getRunDetail(runId: RunId): RunDetail | undefined {
		return this.store.getRunDetail(runId);
	}

	getRunMeta(runId: RunId): SessionEventRunMeta | undefined {
		const inMemory = this.store.getRun(runId);
		if (inMemory) {
			return this.buildRunMeta({
				kind: inMemory.kind ?? inMemory.input.metadata?.kind,
				visibility: inMemory.input.metadata?.visibility,
			});
		}

		const fromHistory = this.deps.runHistory?.getRunDetail(runId);
		if (!fromHistory) return undefined;
		return this.buildRunMeta({ kind: fromHistory.kind });
	}

	getQueueDepthForSession(projectId: ProjectId, sessionId?: SessionId): number {
		const key = sessionKey(projectId, sessionId);
		return this.store.getQueue(key)?.length ?? 0;
	}

	async waitForCompletion(
		runId: RunId,
		options?: { timeoutMs?: number; pollIntervalMs?: number },
	): Promise<{
		status: 'completed' | 'failed' | 'cancelled' | 'timeout' | 'not_found';
		run?: Run;
	}> {
		const timeoutMs = Math.max(1, options?.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);
		const pollIntervalMs = Math.max(10, options?.pollIntervalMs ?? DEFAULT_WAIT_POLL_INTERVAL_MS);
		const deadlineMs = Date.now() + timeoutMs;

		while (Date.now() <= deadlineMs) {
			const run = this.store.getRun(runId);
			if (!run) {
				return { status: 'not_found' };
			}
			if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
				return {
					status: run.status,
					run,
				};
			}
			await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
		}

		const run = this.store.getRun(runId);
		return {
			status: 'timeout',
			...(run ? { run } : {}),
		};
	}

	/**
	 * Cancel an active or queued run.
	 * If no runId is provided, cancels the currently active run for the project.
	 */
	cancelRun(
		projectId: ProjectId,
		runId?: RunId,
		sessionId?: SessionId,
	): { success: boolean; runId?: RunId; message: string } {
		// If no runId provided, find the active run
		let targetRun: Run | undefined;
		if (runId) {
			targetRun = this.store.getRun(runId);
			if (!targetRun || targetRun.projectId !== projectId) {
				return { success: false, message: `Run ${runId} not found for this project.` };
			}
		} else if (sessionId) {
			targetRun = this.getActiveRunForSession(projectId, sessionId);
			if (!targetRun) {
				return { success: false, message: 'No active run to cancel for this session.' };
			}
		} else {
			return { success: false, message: 'runId or sessionId required to cancel a run.' };
		}

		// Check if run is already in a terminal state (idempotent check)
		if (
			targetRun.status === 'completed' ||
			targetRun.status === 'failed' ||
			targetRun.status === 'cancelled'
		) {
			return {
				success: false,
				runId: targetRun.runId,
				message: `Run already ${targetRun.status}.`,
			};
		}

		const resolvedSessionId = getSessionIdFromRun(targetRun);
		const key = sessionKey(projectId, resolvedSessionId);
		const now = Date.now();
		const wasQueued = targetRun.status === 'queued';

		// Transition status through setStatus() for proper ledger/persistence
		this.setStatus(projectId, targetRun.runId, 'cancelled');

		// Remove from queue if it was queued
		if (wasQueued) {
			this.store.removeFromQueue(key, targetRun.runId);
		}

		// Clear from active if it was active
		const activeRun = this.store.getActive(key);
		if (activeRun && activeRun.runId === targetRun.runId) {
			this.store.clearActive(key);
		}

		// Track in completed history (most recent first)
		this.store.addCompleted(key, targetRun, MAX_COMPLETED_RUNS_PER_SESSION);

		// Emit run_cancelled event
		this.deps.emitEvent(
			projectId,
			{
				type: 'run_cancelled',
				runId: targetRun.runId,
				projectId,
				cancelledAt: now,
			},
			targetRun.runId,
			resolvedSessionId,
		);

		log.info('run.cancelled', {
			message: 'Run cancelled by user',
			trace: { projectId, runId: targetRun.runId, sessionId: resolvedSessionId },
			data: { wasQueued, wasActive: !wasQueued },
		});

		// Start next queued run if any
		this.maybeStartNext(projectId, resolvedSessionId);

		return {
			success: true,
			runId: targetRun.runId,
			message: `Cancelled run: "${targetRun.input.content.slice(0, 50)}..."`,
		};
	}

	onSessionEvent(
		projectId: ProjectId,
		event: RexSessionEvent,
		runId?: RunId,
		sessionId?: SessionId,
	): void {
		if (!runId) return;
		const run = this.store.getRun(runId);
		if (!run || run.projectId !== projectId) return;

		if (event.type === 'message_start') {
			if (event.message?.role === 'assistant') {
				const content = extractTextFromMessage(event.message);
				this.assistantDrafts.set(runId, content);
			}
			return;
		}

		if (event.type === 'message_update') {
			if (typeof event.textDelta === 'string' && event.textDelta.length > 0) {
				const prev = this.assistantDrafts.get(runId) ?? '';
				this.assistantDrafts.set(runId, `${prev}${event.textDelta}`);
			} else if (event.contentBlocks && Array.isArray(event.contentBlocks)) {
				const content = extractTextFromContent(event.contentBlocks);
				if (content) {
					this.assistantDrafts.set(runId, content);
				}
			}
			return;
		}

		if (event.type === 'message_end') {
			if (event.message?.role !== 'assistant') return;
			const content =
				extractTextFromMessage(event.message) || this.assistantDrafts.get(runId) || '';
			this.assistantDrafts.delete(runId);
			if (!content) return;
			const response = truncateText(content, MAX_RESPONSE_BYTES);
			run.finalOutput = response.value;
			run.finalOutputTruncated = response.truncated;
			this.store.persistRun(run);
			return;
		}

		// Handle run_completed events from session backends (e.g., ASP)
		if (event.type === 'run_completed') {
			// Guard against duplicate backend events and re-entrant session-event routing.
			if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
				log.warn('run.session-event.already-terminal', {
					message: `Ignoring run_completed for run already in ${run.status}`,
					trace: { projectId, runId },
				});
				return;
			}

			// Use finalOutput from event if available
			if (event.finalOutput && !run.finalOutput) {
				const response = truncateText(event.finalOutput, MAX_RESPONSE_BYTES);
				run.finalOutput = response.value;
				run.finalOutputTruncated = response.truncated;
			}
			// Build hook-like object for completeRun compatibility
			const hook = {
				type: 'session_completed',
				completedAt: event.completedAt,
			};
			this.completeRun(projectId, run, hook, 'session_event').catch((e) => {
				log.warn('run.session-event.complete-failed', {
					message: 'Failed to complete run from session event',
					trace: { projectId, runId },
					err: { message: e instanceof Error ? e.message : String(e) },
				});
			});
			return;
		}

		// Handle run_failed events from session backends (e.g., ASP)
		if (event.type === 'run_failed') {
			// Guard against double-failure
			if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
				log.warn('run.session-event.already-terminal', {
					message: `Ignoring run_failed for run already in ${run.status}`,
					trace: { projectId, runId },
				});
				return;
			}
			const resolvedSessionId = getSessionIdFromRun(run);
			const key = sessionKey(projectId, resolvedSessionId);
			run.error = event.error;
			run.completedAt = event.failedAt;
			this.setStatus(projectId, runId, 'failed');
			this.store.clearActive(key);
			this.store.addCompleted(key, run, MAX_COMPLETED_RUNS_PER_SESSION);
			this.store.persistRun(run);
			this.appendWorkItemRunEvent(run, 'run_failed', {
				runId: run.runId,
				memberId: run.agentId,
				roleName: run.roleName,
				kind: run.kind,
				failedAt: run.completedAt,
				error: run.error,
			});
			this.maybeStartNext(projectId, resolvedSessionId);

			log.error('run.session-event.failed', {
				message: 'Run failed from session event',
				trace: { projectId, runId },
				data: { errorCode: event.error.code, errorMessage: event.error.message },
			});
			return;
		}
	}

	/**
	 * Get run summaries for a space (for EventHub snapshots).
	 * Includes queued, active, and recently completed runs across all sessions.
	 * Applies MAX_SESSIONS_IN_SNAPSHOT cap to limit total sessions included.
	 */
	getRunSummaries(projectId: ProjectId, options?: { includeInternal?: boolean }): RunSummary[] {
		const summaries: RunSummary[] = [];
		const sessionsIncluded = new Set<string>();
		const includeInternal = options?.includeInternal ?? false;

		// Add queued runs from all sessions for this space
		for (const [, queue] of this.store.queueEntries()) {
			for (const run of queue) {
				if (run.projectId === projectId) {
					if (!includeInternal && this.isInternalRun(run)) continue;
					const sid = getSessionIdFromRun(run) ?? 'default';
					sessionsIncluded.add(sid);
					summaries.push({
						runId: run.runId,
						sessionId: getSessionIdFromRun(run),
						status: run.status as RunSummary['status'],
						createdAt: run.createdAt,
						completedAt: run.completedAt,
						inputPreview: run.input.content.slice(0, 100),
					});
				}
			}
		}

		// Add active runs from all sessions for this space
		for (const run of this.store.activeRuns()) {
			if (run.projectId === projectId) {
				if (!includeInternal && this.isInternalRun(run)) continue;
				const sid = getSessionIdFromRun(run) ?? 'default';
				sessionsIncluded.add(sid);
				summaries.push({
					runId: run.runId,
					sessionId: getSessionIdFromRun(run),
					status: run.status as RunSummary['status'],
					createdAt: run.createdAt,
					completedAt: run.completedAt,
					inputPreview: run.input.content.slice(0, 100),
				});
			}
		}

		// Add recently completed runs from all sessions for this space (most recent first)
		// Apply session cap to completed runs to avoid unbounded growth
		for (const [, completed] of this.store.completedEntries()) {
			for (const run of completed) {
				if (run.projectId === projectId) {
					if (!includeInternal && this.isInternalRun(run)) continue;
					const sid = getSessionIdFromRun(run) ?? 'default';

					// Skip if we've hit the session cap (unless this session is already included)
					if (sessionsIncluded.size >= MAX_SESSIONS_IN_SNAPSHOT && !sessionsIncluded.has(sid)) {
						continue;
					}

					sessionsIncluded.add(sid);
					summaries.push({
						runId: run.runId,
						sessionId: getSessionIdFromRun(run),
						status: run.status as RunSummary['status'],
						createdAt: run.createdAt,
						completedAt: run.completedAt,
						inputPreview: run.input.content.slice(0, 100),
					});
				}
			}
		}

		return summaries;
	}

	private buildRunMeta(input: {
		kind?: string;
		visibility?: string;
	}): SessionEventRunMeta | undefined {
		const kind = input.kind;
		const visibility =
			input.visibility === 'internal' || input.visibility === 'user'
				? input.visibility
				: kind && INTERNAL_RUN_KINDS.has(kind)
					? 'internal'
					: undefined;
		if (!kind && !visibility) return undefined;
		return {
			...(kind ? { kind } : {}),
			...(visibility ? { visibility } : {}),
		};
	}

	private isInternalRun(run: Run): boolean {
		const meta = this.buildRunMeta({
			kind: run.kind ?? run.input.metadata?.kind,
			visibility: run.input.metadata?.visibility,
		});
		return meta?.visibility === 'internal';
	}

	/**
	 * Get the most recently completed run for a space (across all sessions).
	 */
	getLastCompletedRunId(projectId: ProjectId): RunId | undefined {
		let mostRecent: Run | undefined;
		for (const [, completed] of this.store.completedEntries()) {
			for (const run of completed) {
				if (run.projectId === projectId) {
					if (!mostRecent || run.createdAt > mostRecent.createdAt) {
						mostRecent = run;
					}
				}
			}
		}
		return mostRecent?.runId;
	}

	enqueue(input: NormalizedInput): Run {
		const runId = randomUUID();
		const now = Date.now();
		// Extract sessionId from metadata (set by session resolution in CP)
		const resolvedSessionId = input.metadata?.sessionId;
		// Extract work-item fields from metadata (set by work-item run creation)
		const workItemId = input.metadata?.workItemId as string | undefined;
		const kind = input.metadata?.kind as string | undefined;
		const roleName = input.metadata?.roleName as string | undefined;
		const agentId = input.metadata?.agentId as string | undefined;
		const parentRunId = input.metadata?.parentRunId as string | undefined;
		const workspaceId = input.metadata?.workspaceId as string | undefined;

		const run: Run = {
			runId,
			projectId: input.projectId,
			sessionId: resolvedSessionId,
			completionAuthority: 'session_event',
			createdAt: now,
			input,
			ui: input.ui,
			status: 'queued',
			// Work-item fields (optional, set when run is created via work-item API)
			...(workItemId ? { workItemId } : {}),
			...(kind ? { kind } : {}),
			...(roleName ? { roleName } : {}),
			...(agentId ? { agentId } : {}),
			...(parentRunId ? { parentRunId } : {}),
			...(workspaceId ? { workspaceId } : {}),
		};

		this.store.setRun(run);
		this.store.persistRun(run);
		this.deps.ledger.append({
			t: now,
			k: 'gateway.input',
			projectId: run.projectId,
			runId,
			gatewayId: input.gatewayId,
			ui: JSON.stringify(input.ui),
		} satisfies LedgerEvent);

		const key = sessionKey(run.projectId, resolvedSessionId);
		log.info('run.enqueue', {
			message: 'Run enqueued',
			trace: {
				projectId: run.projectId,
				runId,
				gatewayId: input.gatewayId,
				sessionId: resolvedSessionId,
			},
			data: {
				contentLength: input.content.length,
				attachmentCount: input.attachments?.length ?? 0,
				sessionKey: key,
			},
		});

		const queuePosition = this.store.enqueue(key, run) - 1;

		// Emit run_queued event
		this.deps.emitEvent(
			run.projectId,
			{
				type: 'run_queued',
				runId,
				projectId: run.projectId,
				queuedAt: now,
				input: {
					content: input.content,
					attachments: input.attachments?.map((a) => ({
						kind: a.kind,
						filename: a.filename,
					})),
				},
				queuePosition,
			},
			runId,
			resolvedSessionId,
		);

		this.maybeStartNext(run.projectId, resolvedSessionId);
		return run;
	}

	/**
	 * Create and start a synthetic run from hook-based input (e.g., Claude Code).
	 * Does not invoke any session backend.
	 */
	startHookRun(projectId: ProjectId, sessionId: SessionId, prompt: string): Run | undefined {
		const existing = this.getActiveRunForSession(projectId, sessionId);
		if (existing) return existing;

		const runId = randomUUID();
		const now = Date.now();
		const ui: Run['ui'] = { gatewayId: 'claude-code', kind: 'stream', id: 'main' };
		const input: NormalizedInput = {
			gatewayId: 'claude-code',
			conversation: { kind: 'terminal' },
			projectId,
			ui,
			content: prompt,
			metadata: { sessionId },
			receivedAt: now,
			inputKind: 'message',
		};

		const run: Run = {
			runId,
			projectId,
			sessionId,
			completionAuthority: 'hook',
			createdAt: now,
			input,
			ui,
			status: 'queued',
		};

		this.store.setRun(run);
		this.store.persistRun(run);

		this.deps.ledger.append({
			t: now,
			k: 'gateway.input',
			projectId: run.projectId,
			runId,
			gatewayId: input.gatewayId,
			ui: JSON.stringify(input.ui),
		});

		this.deps.emitEvent(
			projectId,
			{
				type: 'run_queued',
				runId,
				projectId,
				queuedAt: now,
				input: {
					content: prompt,
				},
				queuePosition: 0,
			},
			runId,
			sessionId,
		);

		const key = sessionKey(projectId, sessionId);
		this.store.setActive(key, run);
		this.setStatus(projectId, runId, 'running');
		this.emitRunStartEvents(run, sessionId, now);
		return run;
	}

	/**
	 * Create a terminal-launched run without starting it.
	 * Used for tracking terminal sessions before hooks arrive.
	 * Does NOT emit run_queued or run_started events - those come when hooks arrive.
	 *
	 * @param projectId - The project this run belongs to
	 * @param options - Optional configuration including sessionId and work-item metadata
	 */
	createTerminalRun(
		projectId: ProjectId,
		options?: {
			sessionId?: SessionId;
			workItemId?: string;
			kind?: string;
			roleName?: string;
			agentId?: string;
			parentRunId?: string;
			workspaceId?: string;
		},
	): Run {
		const runId = randomUUID();
		const now = Date.now();
		const ui: Run['ui'] = { gatewayId: 'terminal', kind: 'stream', id: 'main' };
		const sessionId = options?.sessionId;
		const input: NormalizedInput = {
			gatewayId: 'terminal',
			conversation: { kind: 'terminal' },
			projectId,
			ui,
			content: '[terminal-launched]',
			metadata: sessionId ? { sessionId } : undefined,
			receivedAt: now,
			inputKind: 'message',
		};

		const run: Run = {
			runId,
			projectId,
			sessionId,
			completionAuthority: 'hook',
			createdAt: now,
			input,
			ui,
			status: 'launched',
			// Work-item metadata fields (optional)
			workItemId: options?.workItemId,
			kind: options?.kind,
			roleName: options?.roleName,
			agentId: options?.agentId,
			parentRunId: options?.parentRunId,
			workspaceId: options?.workspaceId,
		};

		this.store.setRun(run);
		this.store.persistRun(run);

		this.deps.ledger.append({
			t: now,
			k: 'gateway.input',
			projectId,
			runId,
			gatewayId: 'terminal',
			ui: JSON.stringify(ui),
		});

		log.info('run.terminal-created', {
			message: 'Terminal run created',
			trace: { projectId, runId, sessionId },
			data: {
				workItemId: options?.workItemId,
				kind: options?.kind,
				roleName: options?.roleName,
			},
		});

		return run;
	}

	setStatus(projectId: ProjectId, runId: RunId, to: Run['status']): void {
		const run = this.store.getRun(runId);
		if (!run || run.projectId !== projectId) return;
		const from = run.status;
		const transition = transitionRunStatus(from, to);
		if (!transition.allowed) {
			log.warn('run.state.invalid', {
				message: 'Invalid run state transition',
				trace: { projectId, runId },
				data: { from, to, reason: transition.reason },
			});
			return;
		}
		if (!transition.changed) return;
		run.status = to;
		if ((to === 'completed' || to === 'failed' || to === 'cancelled') && !run.completedAt) {
			run.completedAt = Date.now();
		}
		this.store.persistRun(run);
		this.deps.ledger.append({
			t: Date.now(),
			k: 'run.state',
			projectId,
			runId,
			from,
			to,
		});
		log.info('run.state', {
			message: `Run state: ${from} → ${to}`,
			trace: { projectId, runId },
			data: { from, to },
		});
	}

	/**
	 * Record an approval decision for a tool use.
	 * Called by PermissionManager when a permission is granted/denied.
	 */
	recordApproval(toolUseId: string, approved: boolean, source: string): void {
		this.pendingApprovals.set(toolUseId, { approved, source });
	}

	private takeApprovalInfo(
		toolUseId: string | undefined,
	): { approved: boolean; source: string } | undefined {
		if (!toolUseId) return undefined;
		const approvalInfo = this.pendingApprovals.get(toolUseId);
		if (approvalInfo) {
			this.pendingApprovals.delete(toolUseId);
		}
		return approvalInfo;
	}

	onHookEvent(projectId: ProjectId, hook: Record<string, unknown>, sessionId?: SessionId): void {
		// Check for cp_run_id in hook payload for terminal-launched runs
		const cpRunId = typeof hook.cp_run_id === 'string' ? hook.cp_run_id : undefined;

		let run: Run | undefined;

		if (cpRunId) {
			// Look up run by cp_run_id for terminal-launched runs
			run = this.store.getRun(cpRunId);
			if (run && run.projectId === projectId) {
				// If this is the first hook for a 'launched' run, activate it
				if (run.status === 'launched') {
					const now = Date.now();
					// Associate session if provided
					if (sessionId && !run.sessionId) {
						run.sessionId = sessionId;
					}
					// Add to active run map
					const key = sessionKey(projectId, run.sessionId);
					const activeRun = this.store.getActive(key);
					if (activeRun && activeRun.runId !== run.runId) {
						const activeSessionId = getSessionIdFromRun(activeRun);
						const isTerminal =
							activeRun.status === 'completed' ||
							activeRun.status === 'failed' ||
							activeRun.status === 'cancelled';
						if (isTerminal) {
							log.warn('run.terminal-activated.stale-active', {
								message: 'Clearing stale active run before terminal activation',
								trace: { projectId, runId: activeRun.runId, sessionId: activeSessionId },
								data: { activeStatus: activeRun.status, cpRunId },
							});
							this.store.clearActive(key);
						} else {
							const error = {
								code: 'parallel_run_detected',
								message:
									'Parallel run detected while activating terminal run; preempting active run',
							};
							activeRun.error = error;
							this.setStatus(projectId, activeRun.runId, 'failed');
							this.deps.emitEvent(
								projectId,
								{
									type: 'run_failed',
									runId: activeRun.runId,
									projectId,
									failedAt: now,
									error,
								},
								activeRun.runId,
								activeSessionId,
							);
							this.store.clearActive(key);
							this.store.addCompleted(key, activeRun, MAX_COMPLETED_RUNS_PER_SESSION);
							this.store.persistRun(activeRun);

							log.warn('run.terminal-activated.preempted-active', {
								message: 'Preempted active run to enforce session serialization',
								trace: { projectId, runId: activeRun.runId, sessionId: activeSessionId },
								data: { replacedBy: run.runId, cpRunId },
							});
						}
					}
					this.store.setActive(key, run);
					// Transition to running
					this.setStatus(projectId, run.runId, 'running');
					// Emit start events
					this.emitRunStartEvents(run, run.sessionId, now);
					log.info('run.terminal-activated', {
						message: 'Terminal run activated by first hook',
						trace: { projectId, runId: run.runId, sessionId: run.sessionId },
						data: { cpRunId },
					});
				}
			} else {
				// cp_run_id didn't match a valid run for this project
				run = undefined;
			}
		}

		// Fall back to session-based lookup if no cp_run_id or cp_run_id didn't match
		if (!run) {
			// If sessionId is provided (from CP session resolution), use it for precise routing
			if (sessionId) {
				run = this.getActiveRunForSession(projectId, sessionId);
			} else {
				// SAFETY: Do NOT fall back to getActiveRun(projectId) without a sessionId
				// as this could route hooks from session A to session B's run.
				// Log and drop the hook instead.
				const hookName =
					typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
				log.warn('run.hook.dropped-no-session', {
					message: 'Hook dropped: no sessionId or cp_run_id for deterministic routing',
					trace: { projectId },
					data: { hookName },
				});
				return;
			}
		}

		if (!run) return;
		run.lastHookAt = Date.now();

		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : undefined;

		log.info('run.hook.received', {
			message: `Hook: ${hookName} ${toolName ?? ''}`.trim(),
			trace: { projectId, runId: run.runId },
			data: { hookName, toolName, toolUseId },
		});
		this.hookEventHandler.handle({ projectId, run, hook, sessionId });
	}

	private recordToolStart(
		run: Run,
		toolUseId: string | undefined,
		toolName: string,
		toolInput: unknown,
		summary: string,
	): void {
		const inputText = stringifyToolValue(toolInput);
		const inputResult = inputText ? truncateText(inputText, MAX_TOOL_INPUT_BYTES) : undefined;
		const entry = {
			toolUseId,
			toolName,
			summary,
			input: inputResult?.value,
			status: 'running' as const,
			startedAt: Date.now(),
			truncated: inputResult?.truncated ? { input: true } : undefined,
		};

		if (!run.toolHistory) run.toolHistory = [];
		if (toolUseId) {
			const existingIndex = run.toolHistory.findIndex((item) => item.toolUseId === toolUseId);
			if (existingIndex >= 0) {
				run.toolHistory[existingIndex] = { ...run.toolHistory[existingIndex], ...entry };
			} else {
				run.toolHistory.push(entry);
			}
		} else {
			run.toolHistory.push(entry);
		}

		this.store.persistRun(run);
	}

	private recordToolEnd(
		run: Run,
		opts: {
			toolUseId: string | undefined;
			toolName: string;
			toolInput: unknown;
			summary: string;
			output: string | undefined;
			approvalInfo?: { approved: boolean; source: string };
			isError: boolean;
		},
	): void {
		const inputText = stringifyToolValue(opts.toolInput);
		const inputResult = inputText ? truncateText(inputText, MAX_TOOL_INPUT_BYTES) : undefined;
		const outputResult = opts.output ? truncateText(opts.output, MAX_TOOL_OUTPUT_BYTES) : undefined;
		const status: 'completed' | 'failed' = opts.isError ? 'failed' : 'completed';
		const entry = {
			toolUseId: opts.toolUseId,
			toolName: opts.toolName,
			summary: opts.summary,
			input: inputResult?.value,
			output: outputResult?.value,
			status,
			completedAt: Date.now(),
			approved: opts.approvalInfo?.approved ?? true,
			approvalSource: opts.approvalInfo?.source ?? 'auto',
			truncated:
				inputResult?.truncated || outputResult?.truncated
					? { input: inputResult?.truncated, output: outputResult?.truncated }
					: undefined,
		};

		if (!run.toolHistory) run.toolHistory = [];
		if (opts.toolUseId) {
			const existingIndex = run.toolHistory.findIndex((item) => item.toolUseId === opts.toolUseId);
			if (existingIndex >= 0) {
				run.toolHistory[existingIndex] = { ...run.toolHistory[existingIndex], ...entry };
			} else {
				run.toolHistory.push(entry);
			}
		} else {
			run.toolHistory.push(entry);
		}

		this.store.persistRun(run);
	}

	private maybeStartNext(projectId: ProjectId, sessionId?: SessionId): void {
		const key = sessionKey(projectId, sessionId);
		if (this.store.hasActive(key)) return;
		const run = this.store.claimNextForSession(key);
		if (!run) return;
		this.startRun(run).catch((error) => {
			log.error('run.start.failed', {
				message: 'Failed to start run',
				trace: { projectId, runId: run.runId, sessionId },
				err: {
					message: error instanceof Error ? error.message : String(error),
					stack: error instanceof Error ? error.stack : undefined,
				},
			});
			const runError = {
				code: 'start_failed',
				message: error instanceof Error ? error.message : 'Failed to start run',
			};
			run.error = runError;
			this.setStatus(run.projectId, run.runId, 'failed');
			this.deps.emitEvent(
				projectId,
				{
					type: 'run_failed',
					runId: run.runId,
					projectId,
					failedAt: Date.now(),
					error: runError,
				},
				run.runId,
				sessionId,
			);
			this.store.clearActive(key);
			this.maybeStartNext(projectId, sessionId);
		});
	}

	private async startRun(run: Run): Promise<void> {
		const sessionId = getSessionIdFromRun(run);
		const key = sessionKey(run.projectId, sessionId);
		if (this.store.getActive(key)?.runId !== run.runId) {
			this.store.setActive(key, run);
		}

		// Set status to 'running' and emit events BEFORE the blocking start() call.
		// This ensures the run shows as 'running' during execution, not 'injecting'.
		// The start() call may block for the entire turn duration (e.g., ASP backend).
		const now = Date.now();
		this.setStatus(run.projectId, run.runId, 'running');
		this.emitRunStartEvents(run, sessionId, now);

		const result = await this.runStarter.start(run, sessionId);
		if (!result.ok) {
			const runError = result.error;
			run.error = runError;
			this.setStatus(run.projectId, run.runId, 'failed');
			this.deps.emitEvent(
				run.projectId,
				{
					type: 'run_failed',
					runId: run.runId,
					projectId: run.projectId,
					failedAt: Date.now(),
					error: runError,
				},
				run.runId,
				sessionId,
			);
			this.store.clearActive(key);
			this.maybeStartNext(run.projectId, sessionId);
			return;
		}
		// Note: For blocking backends (ASP), run completion is handled by onSessionEvent
		// when run_completed events are received. No additional action needed here.
	}

	private emitRunStartEvents(run: Run, sessionId: SessionId | undefined, now: number): void {
		// Emit run_started event
		this.deps.emitEvent(
			run.projectId,
			{
				type: 'run_started',
				runId: run.runId,
				projectId: run.projectId,
				startedAt: now,
			},
			run.runId,
			sessionId,
		);

		// Emit agent lifecycle events (use CP sessionId for agent_start/end)
		this.deps.emitEvent(
			run.projectId,
			{
				type: 'agent_start',
				sessionId: sessionId ?? run.runId,
			},
			run.runId,
			sessionId,
		);

		// Emit turn start
		const turnId = randomUUID();
		this.turnIds.set(run.runId, turnId);
		this.deps.emitEvent(
			run.projectId,
			{
				type: 'turn_start',
				turnId,
			},
			run.runId,
			sessionId,
		);

		// Emit user message
		const messageId = randomUUID();
		this.deps.emitEvent(
			run.projectId,
			{
				type: 'message_start',
				messageId,
				message: {
					role: 'user',
					content: run.input.content,
				},
			},
			run.runId,
			sessionId,
		);
		this.deps.emitEvent(
			run.projectId,
			{
				type: 'message_end',
				messageId,
				message: {
					role: 'user',
					content: run.input.content,
				},
			},
			run.runId,
			sessionId,
		);
	}

	private async completeRun(
		projectId: ProjectId,
		run: Run,
		hook: Record<string, unknown>,
		source: 'hook' | 'session_event',
	): Promise<void> {
		if (run.completionAuthority && run.completionAuthority !== source) {
			log.warn('run.complete.authority-mismatch', {
				message: `Ignoring completion from ${source}; authority is ${run.completionAuthority}`,
				trace: { projectId, runId: run.runId },
				data: { source, completionAuthority: run.completionAuthority, status: run.status },
			});
			return;
		}

		// Terminal state guard: prevent completing an already-terminal run
		// This guards against double-completion, which could corrupt history and emit duplicate events
		if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
			log.warn('run.complete.already-terminal', {
				message: `Attempted to complete run that is already ${run.status}`,
				trace: { projectId, runId: run.runId },
				data: { currentStatus: run.status },
			});
			return;
		}

		const sessionId = getSessionIdFromRun(run);
		const key = sessionKey(projectId, sessionId);
		const turnId = this.turnIds.get(run.runId);
		this.turnIds.delete(run.runId);
		await this.runCompleter.complete({
			projectId,
			run,
			hook,
			sessionId,
			turnId,
		});

		this.store.clearActive(key);
		this.store.addCompleted(key, run, MAX_COMPLETED_RUNS_PER_SESSION);
		this.store.persistRun(run);
		this.appendWorkItemRunEvent(run, 'run_completed', {
			runId: run.runId,
			memberId: run.agentId,
			roleName: run.roleName,
			kind: run.kind,
			completedAt: run.completedAt,
			finalOutputPreview: run.finalOutput ? truncateText(run.finalOutput, 512).value : undefined,
		});

		// Notify callback for agentchat mirroring (Discord → agentchat outbound)
		if (run.finalOutput && this.deps.onRunOutputReady) {
			try {
				this.deps.onRunOutputReady(run, run.finalOutput);
			} catch (err) {
				log.warn('run.output-ready-callback-error', {
					message: 'onRunOutputReady callback failed',
					trace: { projectId, runId: run.runId },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
			}
		}

		this.maybeStartNext(projectId, sessionId);
	}

	private appendWorkItemRunEvent(run: Run, type: string, payload: Record<string, unknown>): void {
		if (!run.workItemId || !this.deps.workItemEvents) return;
		try {
			this.deps.workItemEvents.appendEvent({
				workItemId: run.workItemId,
				runId: run.runId,
				type,
				payload,
			});
		} catch (error) {
			log.warn('run.work-item-event.append.failed', {
				message: 'Failed to append work item run event',
				trace: { runId: run.runId },
				data: { workItemId: run.workItemId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
		}
	}
}
