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
import { extractLastAssistantResponse } from '@rex/shared';
import type { Ledger } from './ledger.js';
import { renderError, renderFinal, renderProgress, renderQueued } from './render.js';

type SendRender = (ui: UiHandle, frame: RenderFrame, opts?: { mustAck?: boolean }) => void;

export class RunManager {
	private readonly activeByProject = new Map<ProjectId, Run>();
	private readonly queueByProject = new Map<ProjectId, Run[]>();
	private readonly byRunId = new Map<RunId, Run>();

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
	}

	onHookEvent(projectId: ProjectId, hook: Record<string, unknown>): void {
		const run = this.activeByProject.get(projectId);
		if (!run) return;
		run.lastHookAt = Date.now();

		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;

		if (hookName === 'PreToolUse') {
			const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : 'tool';
			run.progress = { toolUseId, lastMessage: `Running ${toolName}…` };
			this.deps.sendRender(run.ui, renderProgress(run));
			return;
		}

		if (hookName === 'PostToolUse') {
			const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : 'tool';
			run.progress = { toolUseId, lastMessage: `Completed ${toolName}` };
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
			console.error('[control-plane] run start failed:', error);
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
		const output = transcriptPath ? extractLastAssistantResponse(transcriptPath) : '[completed]';
		this.setStatus(projectId, run.runId, 'completed');
		run.status = 'completed';
		this.deps.sendRender(run.ui, renderFinal(run, output), { mustAck: true });
		this.activeByProject.delete(projectId);
		this.maybeStartNext(projectId);
	}
}
