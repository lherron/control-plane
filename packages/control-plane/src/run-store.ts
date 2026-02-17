import type { Run, RunDetail, RunId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { IRunHistoryRepository } from './repository-interfaces.js';
import { truncateText } from './run-text.js';

const log = createLogger({ component: 'control-plane' });

const MAX_REQUEST_BYTES = Number.parseInt(process.env.CP_RUN_REQUEST_MAX_BYTES || '16384', 10);

export class RunStore {
	private readonly activeBySession = new Map<string, Run>();
	private readonly queueBySession = new Map<string, Run[]>();
	private readonly byRunId = new Map<RunId, Run>();
	private readonly completedBySession = new Map<string, Run[]>();

	constructor(private readonly deps: { runHistory?: IRunHistoryRepository }) {}

	getRun(runId: RunId): Run | undefined {
		return this.byRunId.get(runId);
	}

	setRun(run: Run): void {
		this.byRunId.set(run.runId, run);
	}

	deleteRun(runId: RunId): void {
		this.byRunId.delete(runId);
	}

	getRunDetail(runId: RunId): RunDetail | undefined {
		const run = this.byRunId.get(runId);
		if (!run) return undefined;
		return this.buildRunDetail(run);
	}

	persistRun(run: Run): void {
		if (!this.deps.runHistory) return;
		this.deps.runHistory.saveRunDetail(this.buildRunDetail(run));
	}

	hasActive(key: string): boolean {
		return this.activeBySession.has(key);
	}

	getActive(key: string): Run | undefined {
		return this.activeBySession.get(key);
	}

	setActive(key: string, run: Run): void {
		this.activeBySession.set(key, run);
		this.assertInvariantForRun(key, run);
	}

	clearActive(key: string): void {
		this.activeBySession.delete(key);
	}

	activeRuns(): IterableIterator<Run> {
		return this.activeBySession.values();
	}

	queueEntries(): IterableIterator<[string, Run[]]> {
		return this.queueBySession.entries();
	}

	completedEntries(): IterableIterator<[string, Run[]]> {
		return this.completedBySession.entries();
	}

	getQueue(key: string): Run[] | undefined {
		return this.queueBySession.get(key);
	}

	enqueue(key: string, run: Run): number {
		const queue = this.queueBySession.get(key) ?? [];
		queue.push(run);
		this.queueBySession.set(key, queue);
		this.assertInvariantForRun(key, run);
		return queue.length;
	}

	dequeue(key: string): Run | undefined {
		const queue = this.queueBySession.get(key);
		if (!queue || queue.length === 0) return undefined;
		const run = queue.shift();
		this.queueBySession.set(key, queue);
		if (run) this.assertInvariantForRun(key, run);
		return run;
	}

	claimNextForSession(key: string): Run | undefined {
		const queue = this.queueBySession.get(key);
		if (!queue || queue.length === 0) return undefined;
		const run = queue.shift();
		this.queueBySession.set(key, queue);
		if (!run) return undefined;
		this.activeBySession.set(key, run);
		this.assertInvariantForRun(key, run);
		return run;
	}

	removeFromQueue(key: string, runId: RunId): boolean {
		const queue = this.queueBySession.get(key);
		if (!queue || queue.length === 0) return false;
		const next = queue.filter((run) => run.runId !== runId);
		if (next.length === queue.length) return false;
		this.queueBySession.set(key, next);
		return true;
	}

	addCompleted(key: string, run: Run, maxRuns: number): void {
		const completed = this.completedBySession.get(key) ?? [];
		completed.unshift(run);
		if (completed.length > maxRuns) {
			const evicted = completed.pop();
			if (evicted) this.byRunId.delete(evicted.runId);
		}
		this.completedBySession.set(key, completed);
		this.assertInvariantForRun(key, run);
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
			// Work-item fields
			...(run.workItemId ? { workItemId: run.workItemId } : {}),
			...(run.kind ? { kind: run.kind } : {}),
			...(run.roleName ? { roleName: run.roleName } : {}),
			...(run.agentId ? { agentId: run.agentId } : {}),
			...(run.parentRunId ? { parentRunId: run.parentRunId } : {}),
			...(run.workspaceId ? { workspaceId: run.workspaceId } : {}),
			...(run.requiredLocks ? { requiredLocks: run.requiredLocks } : {}),
			...(run.lastHeartbeatAt ? { lastHeartbeatAt: run.lastHeartbeatAt } : {}),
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

	private assertInvariantForRun(key: string, run: Run): void {
		const active = this.activeBySession.get(key);
		const inActive = active?.runId === run.runId;
		const queue = this.queueBySession.get(key);
		const inQueue = queue ? queue.some((queued) => queued.runId === run.runId) : false;
		const isTerminal =
			run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';
		const isActiveState =
			run.status === 'running' ||
			run.status === 'injecting' ||
			run.status === 'awaiting_permission';

		if (isTerminal && (inActive || inQueue)) {
			log.warn('run.store.invariant.terminal-in-active-or-queue', {
				message: 'Terminal run should not be active or queued',
				trace: { runId: run.runId, projectId: run.projectId },
				data: { key, status: run.status, inActive, inQueue },
			});
		}

		if (run.status === 'queued' && !inQueue && !inActive) {
			log.warn('run.store.invariant.queued-missing', {
				message: 'Queued run missing from queue',
				trace: { runId: run.runId, projectId: run.projectId },
				data: { key },
			});
		}

		if (isActiveState && !inActive) {
			log.warn('run.store.invariant.active-missing', {
				message: 'Active run missing from active map',
				trace: { runId: run.runId, projectId: run.projectId },
				data: { key, status: run.status },
			});
		}
	}
}
