import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createLogger } from '@lherron/shared';
import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunDetail,
	RunId,
	RunStatus,
} from '@lherron/shared';
import {
	applyProjectRosterMember,
	bumpProjectRoster,
	ensureProjectRosterMemberSession,
} from '../project-roster.js';
import type {
	IProjectRosterRepository,
	IRalphConfigRepository,
	IRalphIterationsRepository,
	IRalphRunsRepository,
	IRunHistoryRepository,
	ISessionRepository,
	ISpecsRepository,
} from '../repository-interfaces.js';
import type { IProjectRepository } from '../repository-interfaces.js';
import type { RunManager } from '../run-manager.js';
import { DEFAULT_RALPH_CONFIG } from './defaults.js';
import { extractTaggedJsonReport } from './report.js';
import { RalphConfigSchema, RalphRunStateSchema } from './schemas.js';
import type { RalphConfig, RalphRunState } from './schemas.js';
import { materializeSpecMarkdown } from './spec-materializer.js';

const log = createLogger({ component: 'control-plane' });

export interface HannibalDeps {
	registry: IProjectRepository;
	projectRosters: IProjectRosterRepository;
	sessionRepo: ISessionRepository;
	runs: RunManager;
	runHistory: IRunHistoryRepository;
	specsRepo: ISpecsRepository;
	ralphConfigs: IRalphConfigRepository;
	ralphRuns: IRalphRunsRepository;
	ralphIterations: IRalphIterationsRepository;
}

const TERMINAL_RUN_STATUSES = new Set<RunStatus>(['completed', 'failed', 'cancelled']);

export class HannibalRalphCoordinator {
	private timer: NodeJS.Timeout | undefined;
	private ticking = false;

	constructor(
		private readonly deps: HannibalDeps,
		private readonly intervalMs: number = 1000,
	) {}

	start(): void {
		if (this.timer) return;
		this.timer = setInterval(() => {
			void this.tick();
		}, this.intervalMs);
		log.info('ralph.hannibal.started', {
			message: 'Hannibal Ralph coordinator started',
			data: { intervalMs: this.intervalMs },
		});
	}

	stop(): void {
		if (!this.timer) return;
		clearInterval(this.timer);
		this.timer = undefined;
		log.info('ralph.hannibal.stopped', { message: 'Hannibal Ralph coordinator stopped' });
	}

	private async tick(): Promise<void> {
		if (this.ticking) return;
		this.ticking = true;
		try {
			const runnable = this.deps.ralphRuns.listRunnableRuns({ limit: 50 });
			for (const run of runnable) {
				try {
					await this.processRun(run.rootRunId);
				} catch (err) {
					log.error('ralph.hannibal.process.failed', {
						message: 'Failed to process ralph run',
						err: { message: err instanceof Error ? err.message : String(err) },
						data: { rootRunId: run.rootRunId, projectId: run.projectId },
					});
				}
			}
		} finally {
			this.ticking = false;
		}
	}

	private async processRun(rootRunId: string): Promise<void> {
		const run = this.deps.ralphRuns.getRun(rootRunId);
		if (!run) return;
		if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') return;

		const project = this.deps.registry.getProject(run.projectId);
		if (!project) {
			this.failRun(rootRunId, `Project not found: ${run.projectId}`);
			return;
		}

		const configRes = RalphConfigSchema.safeParse(run.configSnapshot);
		if (!configRes.success) {
			this.failRun(rootRunId, `Invalid ralph config snapshot: ${configRes.error.message}`);
			return;
		}
		const config: RalphConfig = configRes.data;
		if (!config.enabled) {
			this.failRun(rootRunId, 'Ralph is disabled for this project');
			return;
		}

		const stateRes = RalphRunStateSchema.safeParse(run.state);
		if (!stateRes.success) {
			this.failRun(rootRunId, `Invalid ralph state: ${stateRes.error.message}`);
			return;
		}
		let state: RalphRunState = stateRes.data;

		// Normalize queued -> running once we start processing.
		if (run.status === 'queued') {
			this.deps.ralphRuns.updateRun(rootRunId, { status: 'running', updatedAt: Date.now() });
		}

		const isPausing = run.status === 'pausing';
		const isCancelling = run.status === 'cancelling';
		if (run.status === 'paused') return;

		// If we have an active child run, reconcile it.
		if (state.activeChildRunId) {
			const childId = state.activeChildRunId as RunId;
			if (isCancelling) {
				// Best-effort cancel; idempotent.
				this.deps.runs.cancelRun(run.projectId, childId);
			}
			const childDetail = this.getRunDetail(childId);
			if (!childDetail) {
				this.failRun(rootRunId, `Child run not found: ${childId}`);
				return;
			}

			// Update iteration status queued->running once the child leaves the queue.
			const iter = this.deps.ralphIterations.getIterationByRunId(childId);
			if (iter && iter.status === 'queued' && childDetail.status !== 'queued') {
				this.deps.ralphIterations.updateIteration(iter.iterationId, {
					status: 'running',
					updatedAt: Date.now(),
				});
			}

			if (!TERMINAL_RUN_STATUSES.has(childDetail.status)) {
				return;
			}

			// Child terminal: finalize iteration + advance state.
			state = this.onChildTerminal(project, config, run, state, childDetail);
			this.deps.ralphRuns.updateRun(rootRunId, { state, updatedAt: Date.now() });

			// If cancellation was requested, terminal child means we're done.
			if (isCancelling || childDetail.status === 'cancelled') {
				const now = Date.now();
				this.deps.ralphRuns.updateRun(rootRunId, {
					status: 'cancelled',
					state,
					updatedAt: now,
					completedAt: now,
				});
				return;
			}

			// If pause was requested, terminal child means we pause before scheduling.
			if (isPausing) {
				this.deps.ralphRuns.updateRun(rootRunId, {
					status: 'paused',
					state,
					updatedAt: Date.now(),
				});
				return;
			}
		}

		// No active child. If cancellation requested, cancel immediately.
		if (isCancelling) {
			const now = Date.now();
			this.deps.ralphRuns.updateRun(rootRunId, {
				status: 'cancelled',
				state,
				updatedAt: now,
				completedAt: now,
			});
			return;
		}
		// No active child. If pause requested, pause.
		if (isPausing) {
			this.deps.ralphRuns.updateRun(rootRunId, { status: 'paused', state, updatedAt: Date.now() });
			return;
		}

		// No active child: decide next action.
		const now = Date.now();
		if (state.consecutiveFailures >= config.maxConsecutiveFailures) {
			this.deps.ralphRuns.updateRun(rootRunId, {
				status: 'failed',
				state: { ...state, lastError: 'Too many consecutive failures' },
				updatedAt: now,
				completedAt: now,
			});
			return;
		}

		// Check step-specific iteration limits (0 means skip that phase)
		const planCount = state.planIterationCount ?? 0;
		const buildCount = state.buildIterationCount ?? 0;

		// If plan limit reached, transition to build or complete
		if (state.nextStepKind === 'plan' && planCount >= config.maxPlanIterations) {
			if (run.mode === 'plan' || buildCount >= config.maxBuildIterations) {
				// Plan-only mode or build also exhausted - complete
				this.deps.ralphRuns.updateRun(rootRunId, {
					status: 'completed',
					state: { ...state, nextStepKind: 'build' },
					updatedAt: now,
					completedAt: now,
				});
				return;
			}
			// Transition to build phase
			state = { ...state, nextStepKind: 'build' };
			this.deps.ralphRuns.updateRun(rootRunId, { state, updatedAt: now });
		}

		// If build limit reached, complete successfully
		if (state.nextStepKind === 'build' && buildCount >= config.maxBuildIterations) {
			this.deps.ralphRuns.updateRun(rootRunId, {
				status: 'completed',
				updatedAt: now,
				completedAt: now,
			});
			return;
		}

		if (run.mode === 'plan' && state.nextIterationIndex > 0) {
			// Plan-only runs are a single iteration.
			this.deps.ralphRuns.updateRun(rootRunId, {
				status: 'completed',
				updatedAt: now,
				completedAt: now,
			});
			return;
		}

		if (state.lastReportDone && (run.mode === 'auto' || run.mode === 'build')) {
			this.deps.ralphRuns.updateRun(rootRunId, {
				status: 'completed',
				updatedAt: now,
				completedAt: now,
			});
			return;
		}

		// Schedule next iteration.
		try {
			await this.scheduleNextIteration(project, config, run, state);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.deps.ralphRuns.updateRun(rootRunId, {
				status: 'failed',
				state: { ...state, lastError: msg },
				updatedAt: now,
				completedAt: now,
			});
			log.error('ralph.hannibal.schedule.failed', {
				message: 'Failed to schedule next ralph iteration',
				err: { message: msg },
				data: { rootRunId, projectId: run.projectId },
			});
		}
	}

	private onChildTerminal(
		project: ProjectConfig,
		config: RalphConfig,
		run: { rootRunId: string; projectId: ProjectId; mode: string },
		state: RalphRunState,
		child: RunDetail,
	): RalphRunState {
		const now = Date.now();
		const iter = this.deps.ralphIterations.getIterationByRunId(child.runId);
		const stepKind = iter?.stepKind ?? state.activeStepKind ?? state.nextStepKind;

		let iterationStatus: 'completed' | 'failed' | 'cancelled' = 'completed';
		if (child.status === 'failed') iterationStatus = 'failed';
		if (child.status === 'cancelled') iterationStatus = 'cancelled';

		let consecutiveFailures = state.consecutiveFailures;
		let lastReportDone = state.lastReportDone;
		let lastError: string | undefined;
		let report: Record<string, unknown> | null = null;
		let error: Record<string, unknown> | null = null;

		if (iterationStatus === 'completed') {
			const content = child.response?.content ?? '';
			const rep = extractTaggedJsonReport(content, config.report.tag);
			if (rep.ok) {
				report = rep.report as unknown as Record<string, unknown>;
				lastReportDone = rep.report.done;
				consecutiveFailures = 0;
			} else {
				iterationStatus = 'failed';
				consecutiveFailures += 1;
				lastError = rep.error;
				error = { kind: 'report_parse', message: rep.error };
			}
		} else {
			consecutiveFailures += 1;
			lastError = child.error?.message ?? `child ${child.status}`;
			error = {
				kind: 'child_terminal',
				status: child.status,
				...(child.error ? { error: child.error } : {}),
			};
		}

		if (iter) {
			this.deps.ralphIterations.updateIteration(iter.iterationId, {
				status: iterationStatus,
				report,
				error,
				updatedAt: now,
				completedAt: now,
			});
		}

		// Clear active child.
		const nextStepKind = this.computeNextStepKind(run.mode, stepKind);
		return {
			...state,
			activeChildRunId: null,
			activeStepKind: null,
			nextStepKind,
			consecutiveFailures,
			...(lastError ? { lastError } : {}),
			...(typeof lastReportDone === 'boolean' ? { lastReportDone } : {}),
		};
	}

	private computeNextStepKind(mode: string, last: 'plan' | 'build'): 'plan' | 'build' {
		if (mode === 'plan') return 'plan';
		if (mode === 'build') return 'build';
		// auto: alternate, always follow plan -> build -> plan -> ...
		return last === 'plan' ? 'build' : 'plan';
	}

	private async scheduleNextIteration(
		project: ProjectConfig,
		config: RalphConfig,
		run: {
			rootRunId: string;
			projectId: ProjectId;
			specSlug: string;
			specRev: number;
			mode: string;
		},
		state: RalphRunState,
	): Promise<void> {
		const now = Date.now();
		const stepKind = state.nextStepKind;
		const roleName = stepKind === 'plan' ? config.plannerRoleName : config.builderRoleName;

		// Ensure we have an active session for the roster member.
		const ensured = this.deps.projectRosters.withRoster(
			run.projectId,
			{ createIfMissing: false, now },
			(roster) => {
				const member = roster.members.find((m) => m.roleName === roleName);
				if (!member) {
					throw new Error(`Roster member not found for roleName '${roleName}'`);
				}
				if (member.state !== 'active') {
					throw new Error(`Roster member '${roleName}' is not active (${member.state})`);
				}
				const ensured = ensureProjectRosterMemberSession({
					sessionRepo: this.deps.sessionRepo,
					project,
					member,
					model: member.model,
					backendKind: member.backendKind,
					harness: member.harness,
					agentTarget: member.agentTarget,
					policy: config.sessionPolicy,
				});
				const updatedRoster = ensured.changed
					? bumpProjectRoster(applyProjectRosterMember(roster, ensured.member), now)
					: roster;
				return { roster: updatedRoster, value: ensured };
			},
		);
		if (!ensured) {
			throw new Error('Roster not found');
		}

		const session = ensured.value.session;
		const member = ensured.value.member;

		// Materialize spec + ensure artifacts exist.
		const attachments: AttachmentRef[] = [];
		if (config.spec.materialize) {
			const specRes = await materializeSpecMarkdown({
				project,
				projectId: run.projectId,
				specsRepo: this.deps.specsRepo,
				specSlug: run.specSlug,
				expectedRev: run.specRev,
				dir: config.spec.dir,
			});
			attachments.push({
				kind: 'file',
				url: specRes.absPath,
				filename: `${run.specSlug}.md`,
				contentType: 'text/markdown',
			});
		}

		const planAbs = await this.ensureTextFile(
			join(project.rootDir, config.artifacts.implementationPlanPath),
			'# Implementation Plan\n\n',
		);
		attachments.push({
			kind: 'file',
			url: planAbs,
			filename: 'IMPLEMENTATION_PLAN.md',
			contentType: 'text/markdown',
		});

		const agentsAbs = await this.ensureTextFile(
			join(project.rootDir, config.artifacts.agentsMdPath),
			'# AGENTS\n\nOperational notes for humans and agents.\n',
		);
		attachments.push({
			kind: 'file',
			url: agentsAbs,
			filename: 'AGENTS.md',
			contentType: 'text/markdown',
		});

		const prompt = this.buildPrompt(config, run, stepKind);
		const effectiveWorkspaceId = run.projectId;

		const normalizedInput = {
			gatewayId: 'internal',
			conversation: { kind: 'terminal' as const },
			projectId: run.projectId,
			ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'ralph' },
			content: prompt,
			attachments,
			metadata: {
				sessionId: session.sessionId,
				roleName,
				kind: stepKind === 'plan' ? 'ralph.plan' : 'ralph.build',
				workspaceId: effectiveWorkspaceId,
				agentId: member.memberId,
				parentRunId: run.rootRunId,
				ralphRootRunId: run.rootRunId,
				ralphSpecSlug: run.specSlug,
				ralphSpecRev: String(run.specRev),
				ralphStepKind: stepKind,
				ralphIterationIndex: String(state.nextIterationIndex),
				mode: 'detached',
				origin: 'ralph',
			},
			receivedAt: now,
		};

		const childRun = this.deps.runs.enqueue(normalizedInput);
		const iterationId = randomUUID();
		this.deps.ralphIterations.insertIteration({
			iterationId,
			rootRunId: run.rootRunId,
			iterationIndex: state.nextIterationIndex,
			stepKind,
			runId: childRun.runId,
			sessionId: session.sessionId,
			roleName,
			agentId: member.memberId,
			status: 'queued',
			now,
		});

		const nextState: RalphRunState = {
			...state,
			nextIterationIndex: state.nextIterationIndex + 1,
			activeChildRunId: childRun.runId,
			activeStepKind: stepKind,
			planIterationCount: (state.planIterationCount ?? 0) + (stepKind === 'plan' ? 1 : 0),
			buildIterationCount: (state.buildIterationCount ?? 0) + (stepKind === 'build' ? 1 : 0),
		};
		this.deps.ralphRuns.updateRun(run.rootRunId, { state: nextState, updatedAt: now });

		log.info('ralph.hannibal.scheduled', {
			message: 'Scheduled ralph iteration',
			trace: { projectId: run.projectId },
			data: {
				rootRunId: run.rootRunId,
				iterationIndex: state.nextIterationIndex,
				stepKind,
				runId: childRun.runId,
				sessionId: session.sessionId,
				roleName,
			},
		});
	}

	private buildPrompt(
		config: RalphConfig,
		run: { specSlug: string; specRev: number; rootRunId: string; mode: string },
		stepKind: 'plan' | 'build',
	): string {
		const base = stepKind === 'plan' ? config.prompts.plan : config.prompts.build;
		return `${base}\n\n---\n\nContext:\n- Ralph rootRunId: ${run.rootRunId}\n- Spec: ${run.specSlug} (rev ${run.specRev})\n- Mode: ${run.mode}\n- Step: ${stepKind}\n`;
	}

	private getRunDetail(runId: RunId): RunDetail | undefined {
		return this.deps.runs.getRunDetail(runId) ?? this.deps.runHistory.getRunDetail(runId);
	}

	private failRun(rootRunId: string, message: string): void {
		const now = Date.now();
		const existing = this.deps.ralphRuns.getRun(rootRunId);
		const stateRes = existing ? RalphRunStateSchema.safeParse(existing.state) : null;
		const state = stateRes?.success
			? { ...stateRes.data, lastError: message }
			: ({
					v: 1,
					nextIterationIndex: 0,
					nextStepKind: 'plan',
					activeChildRunId: null,
					planIterationCount: 0,
					buildIterationCount: 0,
					consecutiveFailures: 0,
					lastError: message,
				} as RalphRunState);

		this.deps.ralphRuns.updateRun(rootRunId, {
			status: 'failed',
			state,
			updatedAt: now,
			completedAt: now,
		});
		if (existing?.state && (state as RalphRunState).activeChildRunId) {
			try {
				this.deps.runs.cancelRun(
					existing.projectId,
					(state as RalphRunState).activeChildRunId as RunId,
				);
			} catch {
				// ignore
			}
		}
		log.error('ralph.hannibal.run.failed', {
			message: 'Ralph run failed',
			data: { rootRunId, error: message },
		});
	}

	private async ensureTextFile(absPath: string, defaultContent: string): Promise<string> {
		await mkdir(dirname(absPath), { recursive: true });
		try {
			await readFile(absPath, 'utf8');
			return absPath;
		} catch {
			await writeFile(absPath, defaultContent, 'utf8');
			return absPath;
		}
	}
}
