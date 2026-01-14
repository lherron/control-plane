import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type {
	BlasterStatus,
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
	SessionId,
	SessionRecord,
} from '@lherron/shared';
import { createLogger, extractLastAssistantResponse } from '@lherron/shared';
import { diffLines } from 'diff';
// import type { AgentSpacesService } from './agent-spaces-integration.js'; // Disabled - needs bundling fix
// biome-ignore lint/suspicious/noExplicitAny: stub type while agent-spaces is disabled
type AgentSpacesService = any;
import type { InjectionRegistry } from './injection-registry.js';
import type { Ledger } from './ledger.js';
import { applyPromptPatches } from './prompt-patches.js';
import type { IRunHistoryRepository, ISessionRepository } from './repository-interfaces.js';
import type { RuntimePatchStore } from './runtime-patch-store.js';
import { parseSkillFrontmatter } from './skills/frontmatter.js';

const log = createLogger({ component: 'control-plane' });

const MAX_REQUEST_BYTES = Number.parseInt(process.env.CP_RUN_REQUEST_MAX_BYTES || '16384', 10);
const MAX_TOOL_INPUT_BYTES = Number.parseInt(process.env.CP_TOOL_INPUT_MAX_BYTES || '16384', 10);
const MAX_TOOL_OUTPUT_BYTES = Number.parseInt(process.env.CP_TOOL_OUTPUT_MAX_BYTES || '65536', 10);
const MAX_RESPONSE_BYTES = Number.parseInt(process.env.CP_RUN_RESPONSE_MAX_BYTES || '131072', 10);
const TRUNCATION_SUFFIX = '\n…(truncated)';

function truncateText(value: string, maxBytes: number): { value: string; truncated: boolean } {
	const buf = Buffer.from(value, 'utf8');
	if (buf.length <= maxBytes) return { value, truncated: false };
	const suffixBytes = Buffer.byteLength(TRUNCATION_SUFFIX, 'utf8');
	const sliceBytes = Math.max(0, maxBytes - suffixBytes);
	const sliced = buf.subarray(0, sliceBytes).toString('utf8');
	return { value: `${sliced}${TRUNCATION_SUFFIX}`, truncated: true };
}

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

function asToolInputRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== 'object') return undefined;
	return value as Record<string, unknown>;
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

function hashContent(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

type StructuredPatch = {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	lines: string[];
};

function isStructuredPatch(value: unknown): value is StructuredPatch {
	if (!value || typeof value !== 'object') return false;
	const patch = value as StructuredPatch;
	return (
		typeof patch.oldStart === 'number' &&
		typeof patch.oldLines === 'number' &&
		typeof patch.newStart === 'number' &&
		typeof patch.newLines === 'number' &&
		Array.isArray(patch.lines)
	);
}

function extractStructuredPatches(
	toolResponse: Record<string, unknown> | undefined,
): StructuredPatch[] | undefined {
	if (!toolResponse) return;
	const candidate = toolResponse.structuredPatch ?? toolResponse.structured_patch;
	if (!Array.isArray(candidate)) return;
	const patches = candidate.filter(isStructuredPatch);
	return patches.length > 0 ? patches : undefined;
}

function buildEditOutputFromStructuredPatches(patches: StructuredPatch[]): {
	output: string;
	added: number;
	removed: number;
} {
	const outputLines: string[] = [];
	let added = 0;
	let removed = 0;

	for (const patch of patches) {
		let oldLine = patch.oldStart;
		let newLine = patch.newStart;

		for (const rawLine of patch.lines) {
			const prefix = rawLine.length > 0 ? rawLine[0] : ' ';
			const content = rawLine.length > 0 ? rawLine.slice(1) : '';

			if (prefix === ' ') {
				outputLines.push(`${newLine}|c|${content}`);
				oldLine++;
				newLine++;
				continue;
			}

			if (prefix === '+') {
				outputLines.push(`${newLine}|+|${content}`);
				added++;
				newLine++;
				continue;
			}

			if (prefix === '-') {
				outputLines.push(`${oldLine}|-|${content}`);
				removed++;
				oldLine++;
			}
		}
	}

	let summary = 'Modified';
	if (added > 0 && removed > 0) {
		summary = `Added ${added} lines, removed ${removed} lines`;
	} else if (added > 0) {
		summary = `Added ${added} lines`;
	} else if (removed > 0) {
		summary = `Removed ${removed} lines`;
	}

	return { output: [summary, ...outputLines].join('\n'), added, removed };
}

function splitDiffValue(value: string): string[] {
	if (value.length === 0) return [];
	const lines = value.split('\n');
	if (lines.length > 0 && lines[lines.length - 1] === '') {
		lines.pop();
	}
	return lines;
}

function buildEditOutputFromLineDiff(
	changes: Array<{ added?: boolean; removed?: boolean; value: string }>,
): { output: string; added: number; removed: number } {
	const outputLines: string[] = [];
	let added = 0;
	let removed = 0;
	let oldLine = 1;
	let newLine = 1;

	for (const change of changes) {
		const lines = splitDiffValue(change.value);
		for (const line of lines) {
			if (change.added) {
				outputLines.push(`${newLine}|+|${line}`);
				added++;
				newLine++;
				continue;
			}

			if (change.removed) {
				outputLines.push(`${oldLine}|-|${line}`);
				removed++;
				oldLine++;
				continue;
			}

			outputLines.push(`${newLine}|c|${line}`);
			oldLine++;
			newLine++;
		}
	}

	let summary = 'Modified';
	if (added > 0 && removed > 0) {
		summary = `Added ${added} lines, removed ${removed} lines`;
	} else if (added > 0) {
		summary = `Added ${added} lines`;
	} else if (removed > 0) {
		summary = `Removed ${removed} lines`;
	}

	return { output: [summary, ...outputLines].join('\n'), added, removed };
}

/**
 * Format tool input for display in progress messages.
 * Returns a short summary of what the tool is doing.
 */
function formatToolSummary(
	toolName: string,
	toolInput: Record<string, unknown> | undefined,
): string {
	if (!toolInput) return toolName;

	const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);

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
				const fileName = toolInput.file_path.split('/').pop() || toolInput.file_path;
				return `${truncate(fileName, 60)}`;
			}
			break;
		case 'Glob':
			if (typeof toolInput.pattern === 'string') {
				return `Glob \`${truncate(toolInput.pattern, 60)}\``;
			}
			break;
		case 'Grep':
			if (typeof toolInput.pattern === 'string') {
				return `Grep \`${truncate(toolInput.pattern, 60)}\``;
			}
			break;
		case 'Task':
			if (typeof toolInput.description === 'string') {
				return `Task: ${truncate(toolInput.description, 60)}`;
			}
			break;
		case 'WebFetch':
			if (typeof toolInput.url === 'string') {
				return `Fetch \`${truncate(toolInput.url, 60)}\``;
			}
			break;
		case 'WebSearch':
			if (typeof toolInput.query === 'string') {
				return `Search: ${truncate(toolInput.query, 60)}`;
			}
			break;
	}

	return toolName;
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
	// Session-keyed maps for multi-session support
	private readonly activeBySession = new Map<string, Run>();
	private readonly queueBySession = new Map<string, Run[]>();
	private readonly byRunId = new Map<RunId, Run>();
	// Track approval info by toolUseId for inclusion in tool history
	private readonly pendingApprovals = new Map<string, { approved: boolean; source: string }>();
	// Track current turn ID per run for event correlation
	private readonly turnIds = new Map<RunId, string>();
	// Bounded history of completed runs per session (most recent first)
	private readonly completedBySession = new Map<string, Run[]>();
	private readonly assistantDrafts = new Map<RunId, string>();
	private onRunCompletedCallback?: (projectId: ProjectId) => Promise<void>;

	constructor(
		private readonly deps: {
			session: SessionBackend;
			ledger: Ledger;
			runHistory?: IRunHistoryRepository;
			runtimePatches: RuntimePatchStore;
			injections: InjectionRegistry;
			agentSpaces?: AgentSpacesService;
			sessionRepo: ISessionRepository;
			getGatewayConnected: (gatewayId: GatewayId) => boolean;
			getProject: (projectId: ProjectId) => ProjectConfig | undefined;
			getSession: (sessionId: SessionId) => SessionRecord | undefined;
			emitEvent: EmitEvent;
		},
	) {}

	/**
	 * Get active run for a space (backward compatible - returns first active run).
	 * For session-scoped lookup, use getActiveRunForSession.
	 */
	getActiveRun(projectId: ProjectId): Run | undefined {
		// For backward compatibility, find first active run for space
		for (const run of this.activeBySession.values()) {
			if (run.projectId === projectId) return run;
		}
		return undefined;
	}

	/**
	 * Get active run for a specific session.
	 */
	getActiveRunForSession(projectId: ProjectId, sessionId?: SessionId): Run | undefined {
		const key = sessionKey(projectId, sessionId);
		return this.activeBySession.get(key);
	}

	getRun(runId: RunId): Run | undefined {
		return this.byRunId.get(runId);
	}

	getRunDetail(runId: RunId): RunDetail | undefined {
		const run = this.byRunId.get(runId);
		if (!run) return undefined;
		return this.buildRunDetail(run);
	}

	setOnRunCompleted(callback: (projectId: ProjectId) => Promise<void>): void {
		this.onRunCompletedCallback = callback;
	}

	/**
	 * Get Blaster status for a project, including active run and recent history.
	 * Used by Master to answer "what are you working on?" questions.
	 */
	getBlasterStatus(projectId: ProjectId): BlasterStatus {
		const now = Date.now();
		const activeRun = this.getActiveRun(projectId);

		// Build active run info
		let activeRunInfo: BlasterStatus['activeRun'];
		if (activeRun) {
			activeRunInfo = {
				runId: activeRun.runId,
				state: activeRun.status,
				prompt: activeRun.input.content.slice(0, 200),
				startedAt: activeRun.createdAt,
				durationMs: now - activeRun.createdAt,
				toolsUsed: (activeRun.toolHistory ?? []).map((t) => t.toolName),
				lastMessage: activeRun.progress?.lastMessage,
			};
		}

		// Collect recent completed runs across all sessions for this project
		const recentRuns: BlasterStatus['recentRuns'] = [];
		for (const completed of this.completedBySession.values()) {
			for (const run of completed) {
				if (run.projectId === projectId && run.status !== 'running') {
					recentRuns.push({
						runId: run.runId,
						prompt: run.input.content.slice(0, 200),
						outcome: run.status as 'completed' | 'failed' | 'cancelled',
						completedAt: run.completedAt ?? run.createdAt,
						durationMs: (run.completedAt ?? now) - run.createdAt,
					});
				}
			}
		}

		// Sort by completedAt descending and take top 5
		recentRuns.sort((a, b) => b.completedAt - a.completedAt);
		const topRecent = recentRuns.slice(0, 5);

		return {
			session: {
				healthy: true, // TODO: integrate with session backend health check
				projectId,
			},
			activeRun: activeRunInfo,
			recentRuns: topRecent,
		};
	}

	/**
	 * Cancel an active or queued run.
	 * If no runId is provided, cancels the currently active run for the project.
	 */
	cancelRun(
		projectId: ProjectId,
		runId?: RunId,
	): { success: boolean; runId?: RunId; message: string } {
		// If no runId provided, find the active run
		let targetRun: Run | undefined;
		if (runId) {
			targetRun = this.byRunId.get(runId);
			if (!targetRun || targetRun.projectId !== projectId) {
				return { success: false, message: `Run ${runId} not found for this project.` };
			}
		} else {
			targetRun = this.getActiveRun(projectId);
			if (!targetRun) {
				return { success: false, message: 'No active run to cancel.' };
			}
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

		const sessionId = getSessionIdFromRun(targetRun);
		const key = sessionKey(projectId, sessionId);
		const now = Date.now();
		const wasQueued = targetRun.status === 'queued';

		// Transition status through setStatus() for proper ledger/persistence
		this.setStatus(projectId, targetRun.runId, 'cancelled');

		// Remove from queue if it was queued
		if (wasQueued) {
			const queue = this.queueBySession.get(key);
			if (queue) {
				const filtered = queue.filter((r) => r.runId !== targetRun!.runId);
				this.queueBySession.set(key, filtered);
			}
		}

		// Clear from active if it was active
		const activeRun = this.activeBySession.get(key);
		if (activeRun && activeRun.runId === targetRun.runId) {
			this.activeBySession.delete(key);
		}

		// Track in completed history (most recent first)
		const completed = this.completedBySession.get(key) ?? [];
		completed.unshift(targetRun);
		if (completed.length > MAX_COMPLETED_RUNS_PER_SESSION) {
			const evicted = completed.pop();
			if (evicted) this.byRunId.delete(evicted.runId);
		}
		this.completedBySession.set(key, completed);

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
			sessionId,
		);

		log.info('run.cancelled', {
			message: 'Run cancelled by user',
			trace: { projectId, runId: targetRun.runId, sessionId },
			data: { wasQueued, wasActive: !wasQueued },
		});

		// Start next queued run if any
		this.maybeStartNext(projectId, sessionId);
		this.notifyRunCompleted(projectId);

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
		const run = this.byRunId.get(runId);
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
			this.persistRun(run);
		}
	}

	/**
	 * Get run summaries for a space (for EventHub snapshots).
	 * Includes queued, active, and recently completed runs across all sessions.
	 * Applies MAX_SESSIONS_IN_SNAPSHOT cap to limit total sessions included.
	 */
	getRunSummaries(projectId: ProjectId): RunSummary[] {
		const summaries: RunSummary[] = [];
		const sessionsIncluded = new Set<string>();

		// Add queued runs from all sessions for this space
		for (const [key, queue] of this.queueBySession) {
			for (const run of queue) {
				if (run.projectId === projectId) {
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
		for (const run of this.activeBySession.values()) {
			if (run.projectId === projectId) {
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
		for (const completed of this.completedBySession.values()) {
			for (const run of completed) {
				if (run.projectId === projectId) {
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

	/**
	 * Get the most recently completed run for a space (across all sessions).
	 */
	getLastCompletedRunId(projectId: ProjectId): RunId | undefined {
		let mostRecent: Run | undefined;
		for (const completed of this.completedBySession.values()) {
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

		const run: Run = {
			runId,
			projectId: input.projectId,
			sessionId: resolvedSessionId,
			createdAt: now,
			input,
			ui: input.ui,
			status: 'queued',
		};

		this.byRunId.set(runId, run);
		this.persistRun(run);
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

		const q = this.queueBySession.get(key) ?? [];
		q.push(run);
		this.queueBySession.set(key, q);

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
				queuePosition: q.length - 1,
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
			createdAt: now,
			input,
			ui,
			status: 'queued',
		};

		this.byRunId.set(runId, run);
		this.persistRun(run);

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
		this.activeBySession.set(key, run);
		this.setStatus(projectId, runId, 'running');
		this.emitRunStartEvents(run, sessionId, now);
		return run;
	}

	/**
	 * Create a terminal-launched run without starting it.
	 * Used for tracking terminal sessions before hooks arrive.
	 * Does NOT emit run_queued or run_started events - those come when hooks arrive.
	 */
	createTerminalRun(projectId: ProjectId, sessionId?: SessionId): Run {
		const runId = randomUUID();
		const now = Date.now();
		const ui: Run['ui'] = { gatewayId: 'terminal', kind: 'stream', id: 'main' };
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
			createdAt: now,
			input,
			ui,
			status: 'launched',
		};

		this.byRunId.set(runId, run);
		this.persistRun(run);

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
		});

		return run;
	}

	setStatus(projectId: ProjectId, runId: RunId, to: Run['status']): void {
		const run = this.byRunId.get(runId);
		if (!run || run.projectId !== projectId) return;
		const from = run.status;
		run.status = to;
		if ((to === 'completed' || to === 'failed' || to === 'cancelled') && !run.completedAt) {
			run.completedAt = Date.now();
		}
		this.persistRun(run);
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

	onHookEvent(projectId: ProjectId, hook: Record<string, unknown>, sessionId?: SessionId): void {
		// Check for cp_run_id in hook payload for terminal-launched runs
		const cpRunId = typeof hook.cp_run_id === 'string' ? hook.cp_run_id : undefined;

		let run: Run | undefined;

		if (cpRunId) {
			// Look up run by cp_run_id for terminal-launched runs
			run = this.byRunId.get(cpRunId);
			if (run && run.projectId === projectId) {
				// If this is the first hook for a 'launched' run, activate it
				if (run.status === 'launched') {
					const now = Date.now();
					// Associate session if provided
					if (sessionId && !run.sessionId) {
						run.sessionId = sessionId;
					}
					// Add to activeBySession map
					const key = sessionKey(projectId, run.sessionId);
					this.activeBySession.set(key, run);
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

		if (hookName === 'PreToolUse') {
			const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : 'tool';
			const rawToolInput = hook.tool_input;
			const toolInput = asToolInputRecord(rawToolInput);
			const summary = formatToolSummary(toolName, toolInput);
			run.progress = { toolUseId, lastMessage: summary };
			this.recordToolStart(run, toolUseId, toolName, rawToolInput, summary);

			// Emit tool_execution_start event
			if (toolUseId) {
				this.deps.emitEvent(
					projectId,
					{
						type: 'tool_execution_start',
						toolUseId,
						toolName,
						input: toolInput ?? {},
					},
					run.runId,
					sessionId,
				);
			}

			return;
		}

		if (hookName === 'PostToolUse') {
			const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : 'tool';
			const rawToolInput = hook.tool_input;
			const toolInput = asToolInputRecord(rawToolInput);

			// Extract tool output - handle both string and object formats
			let toolOutput: string | undefined;
			let toolResponseObject: Record<string, unknown> | undefined;
			if (typeof hook.tool_response === 'string') {
				toolOutput = hook.tool_response;
			} else if (Array.isArray(hook.tool_response)) {
				toolResponseObject = { content: hook.tool_response };
				toolOutput = extractTextFromContent(hook.tool_response as Message['content']);
			} else if (hook.tool_response && typeof hook.tool_response === 'object') {
				const resp = hook.tool_response as Record<string, unknown>;
				toolResponseObject = resp;
				// Prefer stdout, fall back to other string fields
				if (typeof resp.stdout === 'string') {
					toolOutput = resp.stdout;
				} else if (typeof resp.stderr === 'string') {
					toolOutput = resp.stderr;
				}
				if (toolOutput === undefined && Array.isArray(resp.content)) {
					toolOutput = extractTextFromContent(resp.content as Message['content']);
				}
			}

			// Special handling for Write tool - generate output from input
			if (toolName === 'Write' && toolInput) {
				const filePath = typeof toolInput.file_path === 'string' ? toolInput.file_path : '';
				const content = typeof toolInput.content === 'string' ? toolInput.content : '';
				if (filePath && content) {
					const fileName = filePath.split('/').pop() || filePath;
					const lines = content.split('\n');
					const lineCount = lines.length;
					const ext = fileName.split('.').pop()?.toLowerCase() || '';
					const langMap: Record<string, string> = {
						ts: 'typescript',
						tsx: 'typescript',
						js: 'javascript',
						jsx: 'javascript',
						py: 'python',
						rb: 'ruby',
						go: 'go',
						rs: 'rust',
						java: 'java',
						md: 'markdown',
						json: 'json',
						yaml: 'yaml',
						yml: 'yaml',
						sh: 'bash',
						bash: 'bash',
						zsh: 'bash',
						css: 'css',
						html: 'html',
					};
					const lang = langMap[ext] || ext;
					// Show first 10 lines as preview
					const previewLines = lines.slice(0, 10);
					const preview = previewLines.join('\n');
					const truncated = lines.length > 10 ? `\n… +${lines.length - 10} more lines` : '';
					toolOutput = `Created ${fileName} with ${lineCount} lines:\n\n${lang}\n${preview}${truncated}`;
				}
			}

			// Special handling for Edit tool - prefer structuredPatch output when available
			if (toolName === 'Edit' && toolInput) {
				const structuredPatches = extractStructuredPatches(toolResponseObject);
				if (structuredPatches && structuredPatches.length > 0) {
					toolOutput = buildEditOutputFromStructuredPatches(structuredPatches).output;
				} else {
					const oldString = typeof toolInput.old_string === 'string' ? toolInput.old_string : '';
					const newString = typeof toolInput.new_string === 'string' ? toolInput.new_string : '';
					if (oldString || newString) {
						const changes = diffLines(oldString, newString);
						toolOutput = buildEditOutputFromLineDiff(changes).output;
					}
				}
			}

			if (toolOutput === undefined && hook.tool_response !== undefined) {
				toolOutput = stringifyToolValue(hook.tool_response);
			}

			const summary = formatToolSummary(toolName, toolInput);
			run.progress = { toolUseId, lastMessage: `✓ ${summary}` };

			// Add to tool history
			if (!run.toolHistory) run.toolHistory = [];

			// Look up approval info if we have a toolUseId
			const approvalInfo = toolUseId ? this.pendingApprovals.get(toolUseId) : undefined;
			if (toolUseId) this.pendingApprovals.delete(toolUseId);

			const isError = hook.is_error === true;
			this.recordToolEnd(run, {
				toolUseId,
				toolName,
				toolInput: rawToolInput,
				summary,
				output: toolOutput,
				approvalInfo,
				isError,
			});

			// Emit tool_execution_end event
			if (toolUseId) {
				// Respect is_error from the hook payload
				const isError = hook.is_error === true;
				this.deps.emitEvent(
					projectId,
					{
						type: 'tool_execution_end',
						toolUseId,
						toolName,
						result: {
							content: [{ type: 'text', text: toolOutput ?? '' }],
							details: toolResponseObject,
						},
						isError,
					},
					run.runId,
					sessionId,
				);
			}

			return;
		}

		if (hookName === 'Notification') {
			const message = typeof hook.message === 'string' ? hook.message : 'notification';
			run.progress = { toolUseId, lastMessage: message };

			// Emit appropriate event based on context
			if (toolUseId) {
				// If we have a toolUseId, emit as tool_execution_update
				this.deps.emitEvent(
					projectId,
					{
						type: 'tool_execution_update',
						toolUseId,
						message,
					},
					run.runId,
					sessionId,
				);
			} else {
				// Otherwise emit as a notice
				this.deps.emitEvent(
					projectId,
					{
						type: 'notice',
						level: 'info',
						message,
						projectId,
						runId: run.runId,
					},
					run.runId,
					sessionId,
				);
			}

			return;
		}

		if (hookName === 'Stop' || hookName === 'SessionEnd' || hookName === 'SubagentStop') {
			// Fire and forget - completeRun is async but we don't need to block
			this.completeRun(projectId, run, hook).catch((e) => {
				log.warn('completeRun failed', {
					trace: { projectId, runId: run.runId },
					err: { message: e instanceof Error ? e.message : String(e) },
				});
			});
			return;
		}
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

		this.persistRun(run);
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

		this.persistRun(run);
	}

	private buildRunDetail(run: Run): RunDetail {
		const inputResult = truncateText(run.input.content, MAX_REQUEST_BYTES);
		const responseContent = run.finalOutput
			? { value: run.finalOutput, truncated: run.finalOutputTruncated ?? false }
			: undefined;

		return {
			runId: run.runId,
			projectId: run.projectId,
			sessionId: run.sessionId,
			status: run.status,
			createdAt: run.createdAt,
			completedAt: run.completedAt,
			input: {
				content: inputResult.value,
				truncated: inputResult.truncated,
				attachments: run.input.attachments?.map((a) => ({
					kind: a.kind,
					filename: a.filename,
				})),
			},
			progress: run.progress,
			toolHistory: run.toolHistory,
			...(responseContent
				? {
						response: {
							content: responseContent.value,
							truncated: responseContent.truncated,
						},
					}
				: {}),
			...(run.error ? { error: run.error } : {}),
		};
	}

	private persistRun(run: Run): void {
		if (!this.deps.runHistory) return;
		this.deps.runHistory.saveRunDetail(this.buildRunDetail(run));
	}

	private maybeStartNext(projectId: ProjectId, sessionId?: SessionId): void {
		const key = sessionKey(projectId, sessionId);
		if (this.activeBySession.has(key)) return;
		const q = this.queueBySession.get(key);
		if (!q || q.length === 0) return;

		const run = q.shift();
		if (!run) return;
		this.queueBySession.set(key, q);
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
			this.activeBySession.delete(key);
			this.maybeStartNext(projectId, sessionId);
			this.notifyRunCompleted(projectId);
		});
	}

	private async startRun(run: Run): Promise<void> {
		const sessionId = getSessionIdFromRun(run);
		const key = sessionKey(run.projectId, sessionId);
		this.activeBySession.set(key, run);
		this.setStatus(run.projectId, run.runId, 'injecting');

		const detached = run.input.metadata?.mode === 'detached';
		if (!detached && !this.deps.getGatewayConnected(run.ui.gatewayId)) {
			const runError = { code: 'gateway_disconnected', message: 'Gateway disconnected' };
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
			this.activeBySession.delete(key);
			this.maybeStartNext(run.projectId, sessionId);
			this.notifyRunCompleted(run.projectId);
			return;
		}

		const space = this.deps.getProject(run.projectId);
		if (!space) {
			const runError = { code: 'unknown_space', message: 'Unknown space' };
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
			this.activeBySession.delete(key);
			this.maybeStartNext(run.projectId, sessionId);
			this.notifyRunCompleted(run.projectId);
			return;
		}

		// Get session record for session-aware backend initialization
		let sessionRecord = sessionId ? this.deps.getSession(sessionId) : undefined;

		// Materialize agent spaces if configured
		const agentSpaceSkills: Array<{
			name: string;
			markdown: string;
			contentHash: string;
			sourcePath: string;
		}> = [];
		if (this.deps.agentSpaces && space.agentSpaces && space.agentSpaces.length > 0) {
			try {
				const materialized = await this.deps.agentSpaces.materializeForProject(space);
				if (materialized) {
					log.info('run.agent-spaces.materialized', {
						message: `Materialized ${materialized.pluginDirs.length} agent space plugins`,
						trace: { projectId: run.projectId, runId: run.runId },
						data: {
							refs: materialized.refs,
							envHash: materialized.envHash,
							plugins: materialized.pluginDirs.length,
							skills: materialized.skills.length,
						},
					});

					// Read skill files and prepare for injection
					// Skills are directories with a SKILL.md file inside
					for (const skill of materialized.skills) {
						try {
							const markdown = await readFile(skill.sourcePath, 'utf8');
							if (agentSpaceSkills.some((entry) => entry.name === skill.name)) {
								log.warn('run.agent-spaces.skill-duplicate', {
									message: `Duplicate agent space skill name: ${skill.name}`,
									trace: { projectId: run.projectId, runId: run.runId },
									data: { name: skill.name, path: skill.sourcePath },
								});
								continue;
							}
							const contentHash = hashContent(markdown);
							agentSpaceSkills.push({
								name: skill.name,
								markdown,
								contentHash,
								sourcePath: skill.sourcePath,
							});
							log.info('run.agent-spaces.skill-loaded', {
								message: `Loaded agent space skill: ${skill.name}`,
								trace: { projectId: run.projectId, runId: run.runId },
								data: { name: skill.name, path: skill.sourcePath },
							});
						} catch (err) {
							log.warn('run.agent-spaces.skill-read-failed', {
								message: `Failed to read skill: ${skill.name}`,
								trace: { projectId: run.projectId, runId: run.runId },
								err: { message: err instanceof Error ? err.message : String(err) },
							});
						}
					}

					if (sessionId) {
						const validPluginDirs: string[] = [];
						for (const pluginDir of materialized.pluginDirs) {
							const pluginManifest = join(pluginDir, '.claude-plugin', 'plugin.json');
							try {
								await stat(pluginManifest);
								validPluginDirs.push(pluginDir);
							} catch (err) {
								log.warn('run.agent-spaces.plugin-missing', {
									message: 'Agent space plugin manifest missing',
									trace: { projectId: run.projectId, runId: run.runId, sessionId },
									data: { pluginDir, pluginManifest },
									err: { message: err instanceof Error ? err.message : String(err) },
								});
							}
						}

						if (validPluginDirs.length > 0) {
							const existingConfig = (sessionRecord?.backend?.config ?? {}) as Record<
								string,
								unknown
							>;
							const existingDirs = Array.isArray(existingConfig.pluginDirs)
								? existingConfig.pluginDirs.filter((entry) => typeof entry === 'string')
								: [];
							const nextDirs = [...existingDirs];
							for (const pluginDir of validPluginDirs) {
								if (!nextDirs.includes(pluginDir)) {
									nextDirs.push(pluginDir);
								}
							}
							const nextConfig = { ...existingConfig, pluginDirs: nextDirs };
							sessionRecord = this.deps.sessionRepo.updateSession(sessionId, {
								backend: {
									config: nextConfig,
								},
							});
							log.info('run.agent-spaces.plugin-configured', {
								message: 'Configured agent space plugins for session',
								trace: { projectId: run.projectId, runId: run.runId, sessionId },
								data: { pluginDirs: nextDirs },
							});
						}
					}

					if (materialized.pluginDirs.length === 0) {
						log.warn('run.agent-spaces.materialize-empty', {
							message: 'Agent spaces returned no Claude plugins',
							trace: { projectId: run.projectId, runId: run.runId, sessionId },
							data: { refs: materialized.refs },
						});
					}
				} else {
					log.warn('run.agent-spaces.materialize-empty', {
						message: 'Agent spaces returned no materialization',
						trace: { projectId: run.projectId, runId: run.runId, sessionId },
						data: { spaces: space.agentSpaces },
					});
				}
			} catch (err) {
				log.error('run.agent-spaces.materialize-failed', {
					message: 'Failed to materialize agent spaces',
					trace: { projectId: run.projectId, runId: run.runId },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
				// Continue without agent spaces - don't fail the run
			}
		} else if (space.agentSpaces && space.agentSpaces.length > 0) {
			log.warn('run.agent-spaces.service-missing', {
				message: 'Agent spaces configured but service is not available',
				trace: { projectId: run.projectId, runId: run.runId, sessionId },
				data: { spaces: space.agentSpaces },
			});
		}

		if (sessionId && agentSpaceSkills.length > 0) {
			const existing = this.deps.injections
				.list(sessionId)
				.filter((entry) => entry.kind === 'skill' && entry.actor === 'agent-spaces');
			const existingByName = new Map<string, (typeof existing)[number]>();
			for (const entry of existing) {
				const prior = existingByName.get(entry.name);
				if (!prior) {
					existingByName.set(entry.name, entry);
					continue;
				}
				const keep = prior.injectedAt >= entry.injectedAt ? prior : entry;
				const drop = keep === prior ? entry : prior;
				this.deps.injections.remove(sessionId, drop.injectionId);
				existingByName.set(entry.name, keep);
			}

			const desiredNames = new Set(agentSpaceSkills.map((skill) => skill.name));
			for (const entry of existingByName.values()) {
				if (!desiredNames.has(entry.name)) {
					this.deps.injections.remove(sessionId, entry.injectionId);
				}
			}

			for (const skill of agentSpaceSkills) {
				const existingEntry = existingByName.get(skill.name);
				if (existingEntry && existingEntry.contentHash === skill.contentHash) {
					continue;
				}
				if (existingEntry) {
					this.deps.injections.remove(sessionId, existingEntry.injectionId);
				}

				const parsed = parseSkillFrontmatter(skill.markdown);
				if (parsed.name && parsed.name !== skill.name) {
					log.warn('run.agent-spaces.skill-frontmatter-mismatch', {
						message: `Skill frontmatter name mismatch for ${skill.name}`,
						trace: { projectId: run.projectId, runId: run.runId },
						data: { name: skill.name, frontmatterName: parsed.name, path: skill.sourcePath },
					});
				}

				const description = parsed.description ?? `Skill: ${skill.name}`;
				try {
					this.deps.injections.create(sessionId, {
						kind: 'skill',
						name: skill.name,
						description,
						markdown: skill.markdown,
						scope: 'session',
						reason: 'agent-space',
						actor: 'agent-spaces',
					});
				} catch (err) {
					log.warn('run.agent-spaces.skill-injection-failed', {
						message: `Failed to inject agent space skill: ${skill.name}`,
						trace: { projectId: run.projectId, runId: run.runId },
						err: { message: err instanceof Error ? err.message : String(err) },
					});
				}
			}
		}

		try {
			await this.deps.session.ensureStarted(space, sessionRecord);
			this.deps.ledger.append({
				t: Date.now(),
				k: 'session',
				projectId: run.projectId,
				op: 'start',
				ok: true,
			});
		} catch (error) {
			this.deps.ledger.append({
				t: Date.now(),
				k: 'session',
				projectId: run.projectId,
				op: 'start',
				ok: false,
				reason: error instanceof Error ? error.message : 'unknown',
			});
			throw error;
		}

		const now = Date.now();
		this.setStatus(run.projectId, run.runId, 'running');
		this.emitRunStartEvents(run, sessionId, now);

		const sessionPatches = sessionId ? this.deps.runtimePatches.getSessionPatches(sessionId) : [];
		const runPatches = sessionId ? this.deps.runtimePatches.consumeRunPatches(sessionId) : [];
		const userPromptPatches = [...sessionPatches, ...runPatches].filter(
			(patch) => (patch.target ?? 'composedPrompt') === 'userPrompt',
		);
		const patchedPrompt =
			userPromptPatches.length > 0
				? applyPromptPatches(run.input.content, userPromptPatches).after
				: run.input.content;

		const runInjections = sessionId ? this.deps.injections.consumeRunInjections(sessionId) : [];
		const skillInjections = runInjections.filter((entry) => entry.kind === 'skill');
		const hookInjections = runInjections.filter((entry) => entry.kind === 'hook');
		const toolInjections = runInjections.filter((entry) => entry.kind === 'tool');

		log.info('run.injections', {
			message: 'Resolved runtime injections for run',
			trace: { projectId: run.projectId, runId: run.runId, sessionId },
			data: {
				agentSpaceSkills: agentSpaceSkills.map((skill) => skill.name),
				skills: skillInjections.map((entry) => entry.name),
				hooks: hookInjections.map((entry) => entry.name),
				tools: toolInjections.map((entry) => entry.name),
			},
		});

		// Combine runtime injections with agent space skills
		const allSkillMarkdown = [
			...agentSpaceSkills.map((s) => s.markdown),
			...skillInjections.map((entry) => entry.markdown),
		];
		const injectedPrompt =
			allSkillMarkdown.length > 0
				? `${patchedPrompt}\n\n${allSkillMarkdown.join('\n\n')}`
				: patchedPrompt;

		await this.deps.session.sendUserPrompt(run.projectId, injectedPrompt, {
			attachments: run.input.attachments,
			runId: run.runId,
			sessionId,
		});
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

	private notifyRunCompleted(projectId: ProjectId): void {
		if (!this.onRunCompletedCallback) return;
		this.onRunCompletedCallback(projectId).catch((error) => {
			log.warn('run.onRunCompleted.failed', {
				message: 'Run completion callback failed',
				trace: { projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
		});
	}

	private async completeRun(
		projectId: ProjectId,
		run: Run,
		hook: Record<string, unknown>,
	): Promise<void> {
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
		const transcriptPath =
			typeof hook.transcript_path === 'string' ? hook.transcript_path : undefined;
		const lastResponse = typeof hook.last_response === 'string' ? hook.last_response : undefined;

		// Fetch SDK session ID from backend (for claude -r resume support)
		let sdkSessionId: string | undefined;
		try {
			const status = await this.deps.session.status(projectId, sessionId);
			sdkSessionId = status.sdkSessionId;
		} catch {
			// Ignore - sdkSessionId will be undefined
		}
		if (sdkSessionId) {
			log.info('run.sdk-session', {
				message: 'Resolved SDK session id for run',
				trace: { projectId, runId: run.runId, sessionId },
				data: { sdkSessionId },
			});
		}

		// Try transcript path first (when provided), then last_response, then fallback
		let output: string;
		if (transcriptPath) {
			output = extractLastAssistantResponse(transcriptPath);
		} else if (lastResponse) {
			output = lastResponse;
		} else {
			output = '[completed]';
		}

		const now = Date.now();
		this.setStatus(projectId, run.runId, 'completed');
		run.completedAt = now;

		if (output !== '[completed]') {
			const response = truncateText(output, MAX_RESPONSE_BYTES);
			run.finalOutput = response.value;
			run.finalOutputTruncated = response.truncated;
		}

		// Only emit assistant message events if we have actual content
		// Skip for backends that stream their own content (like pi)
		if (output !== '[completed]') {
			const assistantMessageId = randomUUID();
			this.deps.emitEvent(
				projectId,
				{
					type: 'message_start',
					messageId: assistantMessageId,
					message: {
						role: 'assistant',
						content: output,
					},
				},
				run.runId,
				sessionId,
			);
			this.deps.emitEvent(
				projectId,
				{
					type: 'message_end',
					messageId: assistantMessageId,
					message: {
						role: 'assistant',
						content: output,
					},
				},
				run.runId,
				sessionId,
			);
		}

		// Emit turn_end
		const turnId = this.turnIds.get(run.runId);
		this.turnIds.delete(run.runId);
		this.deps.emitEvent(
			projectId,
			{
				type: 'turn_end',
				turnId,
			},
			run.runId,
			sessionId,
		);

		// Emit agent_end (use CP sessionId, include SDK session ID for resume)
		this.deps.emitEvent(
			projectId,
			{
				type: 'agent_end',
				sessionId: sessionId ?? run.runId,
				sdkSessionId,
				reason: 'completed',
			},
			run.runId,
			sessionId,
		);

		// Emit run_completed
		// Only include finalOutput if we have actual content (not fallback placeholder)
		this.deps.emitEvent(
			projectId,
			{
				type: 'run_completed',
				runId: run.runId,
				projectId,
				completedAt: now,
				...(output !== '[completed]' && { finalOutput: output }),
				...(sdkSessionId && { sdkSessionId }),
			},
			run.runId,
			sessionId,
		);

		// Track completed run in history (most recent first, per session)
		const completed = this.completedBySession.get(key) ?? [];
		completed.unshift(run);
		// Keep only the most recent N runs
		if (completed.length > MAX_COMPLETED_RUNS_PER_SESSION) {
			const evicted = completed.pop();
			if (evicted) this.byRunId.delete(evicted.runId);
		}
		this.completedBySession.set(key, completed);

		this.activeBySession.delete(key);
		this.persistRun(run);
		this.maybeStartNext(projectId, sessionId);
		this.notifyRunCompleted(projectId);
	}
}
