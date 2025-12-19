import { randomUUID } from 'node:crypto';
import type {
	GatewayId,
	LedgerEvent,
	NormalizedInput,
	ProjectConfig,
	ProjectId,
	RenderFrame,
	Run,
	RunId,
	SessionBackend,
	UiHandle,
} from '@rex/shared';
import { createLogger, extractLastAssistantResponse } from '@rex/shared';
import type { Ledger } from './ledger.js';
import { renderError, renderFinal, renderProgress, renderQueued } from './render.js';

const log = createLogger({ component: 'control-plane' });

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
				return `Edit \`${truncate(toolInput.file_path, 60)}\``;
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

type SendRender = (ui: UiHandle, frame: RenderFrame, opts?: { mustAck?: boolean }) => void;

export class RunManager {
	private readonly activeByProject = new Map<ProjectId, Run>();
	private readonly queueByProject = new Map<ProjectId, Run[]>();
	private readonly byRunId = new Map<RunId, Run>();
	// Track approval info by toolUseId for inclusion in tool history
	private readonly pendingApprovals = new Map<string, { approved: boolean; source: string }>();

	constructor(
		private readonly deps: {
			session: SessionBackend;
			ledger: Ledger;
			sendRender: SendRender;
			getGatewayConnected: (gatewayId: GatewayId) => boolean;
			getProject: (projectId: ProjectId) => ProjectConfig | undefined;
		},
	) {}

	getActiveRun(projectId: ProjectId): Run | undefined {
		return this.activeByProject.get(projectId);
	}

	getRun(runId: RunId): Run | undefined {
		return this.byRunId.get(runId);
	}

	enqueue(input: NormalizedInput): Run {
		const runId = randomUUID();
		const run: Run = {
			runId,
			projectId: input.projectId,
			createdAt: Date.now(),
			input,
			ui: input.ui,
			status: 'queued',
		};

		this.byRunId.set(runId, run);
		this.deps.ledger.append({
			t: Date.now(),
			k: 'gateway.input',
			projectId: run.projectId,
			runId,
			gatewayId: input.gatewayId,
			ui: JSON.stringify(input.ui),
		} satisfies LedgerEvent);

		log.info('run.enqueue', {
			message: 'Run enqueued',
			trace: { projectId: run.projectId, runId, gatewayId: input.gatewayId },
			data: {
				contentLength: input.content.length,
				attachmentCount: input.attachments?.length ?? 0,
			},
		});

		const q = this.queueByProject.get(run.projectId) ?? [];
		q.push(run);
		this.queueByProject.set(run.projectId, q);

		this.deps.sendRender(run.ui, renderQueued(run));
		this.maybeStartNext(run.projectId);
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

	onHookEvent(projectId: ProjectId, hook: Record<string, unknown>): void {
		const run = this.activeByProject.get(projectId);
		if (!run) return;
		run.lastHookAt = Date.now();

		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;

		if (hookName === 'PreToolUse') {
			const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : 'tool';
			const toolInput =
				hook.tool_input && typeof hook.tool_input === 'object'
					? (hook.tool_input as Record<string, unknown>)
					: undefined;
			const summary = formatToolSummary(toolName, toolInput);
			run.progress = { toolUseId, lastMessage: summary };
			this.deps.sendRender(run.ui, renderProgress(run));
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
			if (typeof hook.tool_response === 'string') {
				toolOutput = hook.tool_response;
			} else if (hook.tool_response && typeof hook.tool_response === 'object') {
				const resp = hook.tool_response as Record<string, unknown>;
				// Prefer stdout, fall back to other string fields
				if (typeof resp.stdout === 'string' && resp.stdout) {
					toolOutput = resp.stdout;
				} else if (typeof resp.stderr === 'string' && resp.stderr) {
					toolOutput = resp.stderr;
				}
			}

			const summary = formatToolSummary(toolName, toolInput);
			run.progress = { toolUseId, lastMessage: `✓ ${summary}` };

			// Add to tool history
			if (!run.toolHistory) run.toolHistory = [];

			// Look up approval info if we have a toolUseId
			const approvalInfo = toolUseId ? this.pendingApprovals.get(toolUseId) : undefined;
			if (toolUseId) this.pendingApprovals.delete(toolUseId);

			run.toolHistory.push({
				toolName,
				summary,
				output: toolOutput,
				approved: approvalInfo?.approved,
				approvalSource: approvalInfo?.source,
			});

			this.deps.sendRender(run.ui, renderProgress(run));
			return;
		}

		if (hookName === 'Notification') {
			const message = typeof hook.message === 'string' ? hook.message : 'notification';
			run.progress = { toolUseId, lastMessage: message };
			this.deps.sendRender(run.ui, renderProgress(run));
			return;
		}

		if (hookName === 'Stop' || hookName === 'SessionEnd' || hookName === 'SubagentStop') {
			this.completeRun(projectId, run, hook);
			return;
		}
	}

	private maybeStartNext(projectId: ProjectId): void {
		if (this.activeByProject.has(projectId)) return;
		const q = this.queueByProject.get(projectId);
		if (!q || q.length === 0) return;

		const run = q.shift();
		if (!run) return;
		this.queueByProject.set(projectId, q);
		this.startRun(run).catch((error) => {
			log.error('run.start.failed', {
				message: 'Failed to start run',
				trace: { projectId, runId: run.runId },
				err: {
					message: error instanceof Error ? error.message : String(error),
					stack: error instanceof Error ? error.stack : undefined,
				},
			});
			run.status = 'failed';
			this.deps.sendRender(run.ui, renderError(run, 'Failed to start run'));
			this.activeByProject.delete(projectId);
			this.maybeStartNext(projectId);
		});
	}

	private async startRun(run: Run): Promise<void> {
		this.activeByProject.set(run.projectId, run);
		this.setStatus(run.projectId, run.runId, 'injecting');

		if (!this.deps.getGatewayConnected(run.ui.gatewayId)) {
			run.status = 'failed';
			this.deps.sendRender(run.ui, renderError(run, 'Gateway disconnected'));
			this.activeByProject.delete(run.projectId);
			this.maybeStartNext(run.projectId);
			return;
		}

		const project = this.deps.getProject(run.projectId);
		if (!project) {
			run.status = 'failed';
			this.deps.sendRender(run.ui, renderError(run, 'Unknown project'));
			this.activeByProject.delete(run.projectId);
			this.maybeStartNext(run.projectId);
			return;
		}

		this.deps.sendRender(run.ui, renderProgress(run, 'starting…'));
		try {
			await this.deps.session.ensureStarted(project);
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

		this.setStatus(run.projectId, run.runId, 'running');
		await this.deps.session.sendUserPrompt(run.projectId, run.input.content, {
			attachments: run.input.attachments,
		});
	}

	private completeRun(projectId: ProjectId, run: Run, hook: Record<string, unknown>): void {
		const transcriptPath =
			typeof hook.transcript_path === 'string' ? hook.transcript_path : undefined;
		const lastResponse = typeof hook.last_response === 'string' ? hook.last_response : undefined;

		// Try transcript first (tmux backend), then last_response (agents-sdk), then fallback
		let output: string;
		if (transcriptPath) {
			output = extractLastAssistantResponse(transcriptPath);
		} else if (lastResponse) {
			output = lastResponse;
		} else {
			output = '[completed]';
		}

		this.setStatus(projectId, run.runId, 'completed');
		run.status = 'completed';
		this.deps.sendRender(run.ui, renderFinal(run, output), { mustAck: true });
		this.activeByProject.delete(projectId);
		this.maybeStartNext(projectId);
	}
}
