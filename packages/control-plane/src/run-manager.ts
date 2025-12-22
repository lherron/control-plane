import { randomUUID } from 'node:crypto';
import type {
	GatewayId,
	LedgerEvent,
	NormalizedInput,
	ProjectConfig,
	ProjectId,
	RexSessionEvent,
	Run,
	RunId,
	RunSummary,
	SessionBackend,
	SessionId,
	SessionRecord,
} from '@rex/shared';
import { createLogger, extractLastAssistantResponse } from '@rex/shared';
import { diffLines } from 'diff';
import type { Ledger } from './ledger.js';

const log = createLogger({ component: 'control-plane' });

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

/** Max sessions to include in project-level snapshots */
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

	constructor(
		private readonly deps: {
			session: SessionBackend;
			ledger: Ledger;
			getGatewayConnected: (gatewayId: GatewayId) => boolean;
			getProject: (projectId: ProjectId) => ProjectConfig | undefined;
			getSession: (sessionId: SessionId) => SessionRecord | undefined;
			emitEvent: EmitEvent;
		},
	) {}

	/**
	 * Get active run for a project (backward compatible - returns first active run).
	 * For session-scoped lookup, use getActiveRunForSession.
	 */
	getActiveRun(projectId: ProjectId): Run | undefined {
		// For backward compatibility, find first active run for project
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

	/**
	 * Get run summaries for a project (for EventHub snapshots).
	 * Includes queued, active, and recently completed runs across all sessions.
	 * Applies MAX_SESSIONS_IN_SNAPSHOT cap to limit total sessions included.
	 */
	getRunSummaries(projectId: ProjectId): RunSummary[] {
		const summaries: RunSummary[] = [];
		const sessionsIncluded = new Set<string>();

		// Add queued runs from all sessions for this project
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
						inputPreview: run.input.content.slice(0, 100),
					});
				}
			}
		}

		// Add active runs from all sessions for this project
		for (const run of this.activeBySession.values()) {
			if (run.projectId === projectId) {
				const sid = getSessionIdFromRun(run) ?? 'default';
				sessionsIncluded.add(sid);
				summaries.push({
					runId: run.runId,
					sessionId: getSessionIdFromRun(run),
					status: run.status as RunSummary['status'],
					createdAt: run.createdAt,
					inputPreview: run.input.content.slice(0, 100),
				});
			}
		}

		// Add recently completed runs from all sessions for this project (most recent first)
		// Apply session cap to completed runs to avoid unbounded growth
		for (const completed of this.completedBySession.values()) {
			for (const run of completed) {
				if (run.projectId === projectId) {
					const sid = getSessionIdFromRun(run) ?? 'default';

					// Skip if we've hit the session cap (unless this session is already included)
					if (
						sessionsIncluded.size >= MAX_SESSIONS_IN_SNAPSHOT &&
						!sessionsIncluded.has(sid)
					) {
						continue;
					}

					sessionsIncluded.add(sid);
					summaries.push({
						runId: run.runId,
						sessionId: getSessionIdFromRun(run),
						status: run.status as RunSummary['status'],
						createdAt: run.createdAt,
						inputPreview: run.input.content.slice(0, 100),
					});
				}
			}
		}

		return summaries;
	}

	/**
	 * Get the most recently completed run for a project (across all sessions).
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
			trace: { projectId: run.projectId, runId, gatewayId: input.gatewayId, sessionId: resolvedSessionId },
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

	setStatus(projectId: ProjectId, runId: RunId, to: Run['status']): void {
		const run = this.byRunId.get(runId);
		if (!run || run.projectId !== projectId) return;
		const from = run.status;
		run.status = to;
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
		// If sessionId is provided (from CP session resolution), use it for precise routing
		// Otherwise, fall back to finding any active run for the project
		const run = sessionId
			? this.getActiveRunForSession(projectId, sessionId)
			: this.getActiveRun(projectId);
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
			const toolInput =
				hook.tool_input && typeof hook.tool_input === 'object'
					? (hook.tool_input as Record<string, unknown>)
					: undefined;
			const summary = formatToolSummary(toolName, toolInput);
			run.progress = { toolUseId, lastMessage: summary };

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
			const toolInput =
				hook.tool_input && typeof hook.tool_input === 'object'
					? (hook.tool_input as Record<string, unknown>)
					: undefined;

			// Extract tool output - handle both string and object formats
			let toolOutput: string | undefined;
			let toolResponseObject: Record<string, unknown> | undefined;
			if (typeof hook.tool_response === 'string') {
				toolOutput = hook.tool_response;
			} else if (hook.tool_response && typeof hook.tool_response === 'object') {
				const resp = hook.tool_response as Record<string, unknown>;
				toolResponseObject = resp;
				// Prefer stdout, fall back to other string fields
				if (typeof resp.stdout === 'string' && resp.stdout) {
					toolOutput = resp.stdout;
				} else if (typeof resp.stderr === 'string' && resp.stderr) {
					toolOutput = resp.stderr;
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

			const summary = formatToolSummary(toolName, toolInput);
			run.progress = { toolUseId, lastMessage: `✓ ${summary}` };

			// Add to tool history
			if (!run.toolHistory) run.toolHistory = [];

			// Look up approval info if we have a toolUseId
			const approvalInfo = toolUseId ? this.pendingApprovals.get(toolUseId) : undefined;
			if (toolUseId) this.pendingApprovals.delete(toolUseId);

			// For tmux-claude backend, skip storing output in tool history since Claude's
			// response already contains it (would show duplicate output)
			const project = this.deps.getProject(projectId);
			const isTmuxClaude = project?.sessionBackend?.kind === 'tmux-claude';

			run.toolHistory.push({
				toolName,
				summary,
				output: isTmuxClaude ? undefined : toolOutput,
				// If no explicit approval was recorded, the tool was auto-allowed (no permission needed)
				approved: approvalInfo?.approved ?? true,
				approvalSource: approvalInfo?.source ?? 'auto',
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
			this.completeRun(projectId, run, hook);
			return;
		}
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
			run.status = 'failed';
			this.deps.emitEvent(
				projectId,
				{
					type: 'run_failed',
					runId: run.runId,
					projectId,
					failedAt: Date.now(),
					error: {
						code: 'start_failed',
						message: error instanceof Error ? error.message : 'Failed to start run',
					},
				},
				run.runId,
				sessionId,
			);
			this.activeBySession.delete(key);
			this.maybeStartNext(projectId, sessionId);
		});
	}

	private async startRun(run: Run): Promise<void> {
		const sessionId = getSessionIdFromRun(run);
		const key = sessionKey(run.projectId, sessionId);
		this.activeBySession.set(key, run);
		this.setStatus(run.projectId, run.runId, 'injecting');

		if (!this.deps.getGatewayConnected(run.ui.gatewayId)) {
			run.status = 'failed';
			this.deps.emitEvent(
				run.projectId,
				{
					type: 'run_failed',
					runId: run.runId,
					projectId: run.projectId,
					failedAt: Date.now(),
					error: { code: 'gateway_disconnected', message: 'Gateway disconnected' },
				},
				run.runId,
				sessionId,
			);
			this.activeBySession.delete(key);
			this.maybeStartNext(run.projectId, sessionId);
			return;
		}

		const project = this.deps.getProject(run.projectId);
		if (!project) {
			run.status = 'failed';
			this.deps.emitEvent(
				run.projectId,
				{
					type: 'run_failed',
					runId: run.runId,
					projectId: run.projectId,
					failedAt: Date.now(),
					error: { code: 'unknown_project', message: 'Unknown project' },
				},
				run.runId,
				sessionId,
			);
			this.activeBySession.delete(key);
			this.maybeStartNext(run.projectId, sessionId);
			return;
		}

		// Get session record for session-aware backend initialization
		const sessionRecord = sessionId ? this.deps.getSession(sessionId) : undefined;

		try {
			await this.deps.session.ensureStarted(project, sessionRecord);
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

		await this.deps.session.sendUserPrompt(run.projectId, run.input.content, {
			attachments: run.input.attachments,
			runId: run.runId,
			sessionId,
		});
	}

	private completeRun(projectId: ProjectId, run: Run, hook: Record<string, unknown>): void {
		const sessionId = getSessionIdFromRun(run);
		const key = sessionKey(projectId, sessionId);
		const transcriptPath =
			typeof hook.transcript_path === 'string' ? hook.transcript_path : undefined;
		const lastResponse = typeof hook.last_response === 'string' ? hook.last_response : undefined;

		// Try transcript first (tmux backend), then last_response (agent-sdk), then fallback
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
		run.status = 'completed';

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

		// Emit agent_end (use CP sessionId)
		this.deps.emitEvent(
			projectId,
			{
				type: 'agent_end',
				sessionId: sessionId ?? run.runId,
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
		this.maybeStartNext(projectId, sessionId);
	}
}
