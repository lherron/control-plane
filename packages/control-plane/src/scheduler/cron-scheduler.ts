import type {
	ConversationRef,
	CronJob,
	DeliveryTarget,
	NormalizedInput,
	ProjectConfig,
	ProjectId,
	SessionBackendKind,
	SessionId,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { GatewayServer } from '../gateway-server.js';
import type {
	ICronJobsRepository,
	IProjectRepository,
	ISessionRepository,
	ISystemEventsRepository,
} from '../repository-interfaces.js';
import type { RunManager } from '../run-manager.js';
import type { HeartbeatService } from './heartbeat-service.js';
import { isSilentReplyText, stripHeartbeatToken } from './heartbeat-text.js';
import {
	DEFAULT_CRON_DUE_LIMIT,
	DEFAULT_CRON_ERROR_BACKOFF_BASE_MS,
	DEFAULT_CRON_ERROR_BACKOFF_MAX_MS,
	DEFAULT_CRON_JOB_TIMEOUT_MS,
	DEFAULT_CRON_MAX_SCHEDULE_ERRORS,
	DEFAULT_CRON_POLL_INTERVAL_MS,
	DEFAULT_CRON_REAPER_MIN_INTERVAL_MS,
	DEFAULT_CRON_SESSION_RETENTION_MS,
	DEFAULT_CRON_STUCK_RUN_MS,
	computeErrorBackoffMs,
} from './runtime-config.js';
import { computeJobNextRunAtMs } from './time.js';
import { postWebhookJson } from './webhook-delivery.js';

const log = createLogger({ component: 'control-plane' });

type JobStatus = 'ok' | 'error' | 'skipped';

interface JobExecutionResult {
	status: JobStatus;
	summary?: string;
	error?: string;
	output?: string;
	runId?: string;
	sessionId?: SessionId;
}

interface DeliveryDestination {
	gatewayId: string;
	channelId: string;
	threadId?: string;
}

interface NextRunState {
	enabled: boolean;
	nextRunAtMs: number | undefined;
	scheduleErrorCount: number;
	scheduleError: string | undefined;
}

interface DeliveryExecutionContext {
	startedAtMs: number;
	finishedAtMs: number;
	nextRunAtMs: number | undefined;
}

export interface CronSchedulerServiceDeps {
	cronJobs: ICronJobsRepository;
	systemEvents: ISystemEventsRepository;
	sessions: ISessionRepository;
	runs: RunManager;
	heartbeat: HeartbeatService;
	registry: IProjectRepository;
	gatewayServer: GatewayServer;
	getProject: (projectId: ProjectId) => ProjectConfig | undefined;
	defaultBackendKind: SessionBackendKind;
	interruptInFlight?: (
		projectId: ProjectId,
		opts?: { sessionId?: SessionId; runId?: string; reason?: string },
	) => Promise<void>;
	pollIntervalMs?: number;
	dueLimit?: number;
	jobTimeoutMs?: number;
	stuckRunMs?: number;
	maxScheduleErrors?: number;
	errorBackoffBaseMs?: number;
	errorBackoffMaxMs?: number;
	sessionRetentionMs?: number;
	reaperMinIntervalMs?: number;
	webhookHostAllowlist?: string[];
	webhookAllowPrivateIp?: boolean;
	defaultWebhookToken?: string;
}

export class CronSchedulerService {
	private readonly cronJobs: ICronJobsRepository;
	private readonly systemEvents: ISystemEventsRepository;
	private readonly sessions: ISessionRepository;
	private readonly runs: RunManager;
	private readonly heartbeat: HeartbeatService;
	private readonly registry: IProjectRepository;
	private readonly gatewayServer: GatewayServer;
	private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined;
	private readonly defaultBackendKind: SessionBackendKind;
	private readonly interruptInFlight?: (
		projectId: ProjectId,
		opts?: { sessionId?: SessionId; runId?: string; reason?: string },
	) => Promise<void>;
	private readonly pollIntervalMs: number;
	private readonly dueLimit: number;
	private readonly jobTimeoutMs: number;
	private readonly stuckRunMs: number;
	private readonly maxScheduleErrors: number;
	private readonly errorBackoffBaseMs: number;
	private readonly errorBackoffMaxMs: number;
	private readonly sessionRetentionMs?: number;
	private readonly reaperMinIntervalMs: number;
	private readonly webhookHostAllowlist: string[];
	private readonly webhookAllowPrivateIp: boolean;
	private readonly defaultWebhookToken?: string;

	private running = false;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private tickInFlight = false;
	private lastStuckCleanupAt = 0;
	private lastReaperAt = 0;

	constructor(deps: CronSchedulerServiceDeps) {
		this.cronJobs = deps.cronJobs;
		this.systemEvents = deps.systemEvents;
		this.sessions = deps.sessions;
		this.runs = deps.runs;
		this.heartbeat = deps.heartbeat;
		this.registry = deps.registry;
		this.gatewayServer = deps.gatewayServer;
		this.getProject = deps.getProject;
		this.defaultBackendKind = deps.defaultBackendKind;
		this.interruptInFlight = deps.interruptInFlight;
		this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_CRON_POLL_INTERVAL_MS;
		this.dueLimit = deps.dueLimit ?? DEFAULT_CRON_DUE_LIMIT;
		this.jobTimeoutMs = deps.jobTimeoutMs ?? DEFAULT_CRON_JOB_TIMEOUT_MS;
		this.stuckRunMs = deps.stuckRunMs ?? DEFAULT_CRON_STUCK_RUN_MS;
		this.maxScheduleErrors = deps.maxScheduleErrors ?? DEFAULT_CRON_MAX_SCHEDULE_ERRORS;
		this.errorBackoffBaseMs = deps.errorBackoffBaseMs ?? DEFAULT_CRON_ERROR_BACKOFF_BASE_MS;
		this.errorBackoffMaxMs = deps.errorBackoffMaxMs ?? DEFAULT_CRON_ERROR_BACKOFF_MAX_MS;
		this.sessionRetentionMs = deps.sessionRetentionMs ?? DEFAULT_CRON_SESSION_RETENTION_MS;
		this.reaperMinIntervalMs = Math.max(
			60_000,
			deps.reaperMinIntervalMs ?? DEFAULT_CRON_REAPER_MIN_INTERVAL_MS,
		);
		this.webhookHostAllowlist = deps.webhookHostAllowlist ?? [];
		this.webhookAllowPrivateIp = deps.webhookAllowPrivateIp ?? false;
		this.defaultWebhookToken = deps.defaultWebhookToken;
	}

	start(): void {
		if (this.running) return;
		this.running = true;
		this.clearStaleRunningJobs(Date.now());
		log.info('cp.cron.start', {
			message: 'Cron scheduler started',
			data: {
				pollIntervalMs: this.pollIntervalMs,
				dueLimit: this.dueLimit,
				jobTimeoutMs: this.jobTimeoutMs,
			},
		});
		this.scheduleNextTick(0);
	}

	stop(): void {
		if (!this.running) return;
		this.running = false;
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		log.info('cp.cron.stop', { message: 'Cron scheduler stopped' });
	}

	isRunning(): boolean {
		return this.running;
	}

	async forceTick(): Promise<void> {
		await this.tick();
	}

	async runJobNow(jobId: string): Promise<CronJob | null> {
		const job = this.cronJobs.getJob(jobId);
		if (!job) return null;
		await this.executeJob(job);
		return this.cronJobs.getJob(jobId);
	}

	private scheduleNextTick(delayMs: number): void {
		if (!this.running) return;
		this.timer = setTimeout(() => {
			this.tick()
				.catch((error) => {
					log.error('cp.cron.tick.error', {
						message: 'Cron scheduler tick failed',
						err: { message: error instanceof Error ? error.message : String(error) },
					});
				})
				.finally(() => {
					this.scheduleNextTick(this.pollIntervalMs);
				});
		}, delayMs);
	}

	private async tick(): Promise<void> {
		if (this.tickInFlight) return;
		this.tickInFlight = true;
		try {
			const now = Date.now();
			const cleanupIntervalMs = Math.max(60_000, Math.floor(this.stuckRunMs / 6));
			if (now - this.lastStuckCleanupAt >= cleanupIntervalMs) {
				this.clearStaleRunningJobs(now);
				this.lastStuckCleanupAt = now;
			}
			if (
				this.sessionRetentionMs !== undefined &&
				now - this.lastReaperAt >= this.reaperMinIntervalMs
			) {
				this.reapIsolatedCronSessions(now);
				this.lastReaperAt = now;
			}

			const dueJobs = this.cronJobs.listDueJobs(now, { limit: this.dueLimit });
			for (const job of dueJobs) {
				await this.executeJob(job);
			}
		} finally {
			this.tickInFlight = false;
		}
	}

	private clearStaleRunningJobs(nowMs: number): void {
		const staleBefore = nowMs - this.stuckRunMs;
		for (const job of this.cronJobs.listJobs()) {
			const runningAtMs = job.state.runningAtMs;
			if (!runningAtMs || runningAtMs >= staleBefore) continue;

			const consecutiveErrors = (job.state.consecutiveErrors ?? 0) + 1;
			const nextState = this.computeNextRunState(job, nowMs, 'error');
			let nextRunAtMs = nextState.nextRunAtMs;
			if (nextRunAtMs !== undefined) {
				nextRunAtMs = this.applyErrorBackoff(nextRunAtMs, consecutiveErrors, nowMs);
			}

			this.cronJobs.updateJob(job.jobId, {
				enabled: nextState.enabled,
				state: {
					runningAtMs: undefined,
					lastRunAtMs: runningAtMs,
					lastDurationMs: Math.max(0, nowMs - runningAtMs),
					lastStatus: 'error',
					lastError: 'stuck run cleared',
					consecutiveErrors,
					nextRunAtMs,
					scheduleErrorCount: nextState.scheduleErrorCount,
					scheduleError: nextState.scheduleError,
				},
			});

			log.warn('cp.cron.stuck-run.cleared', {
				message: 'Cleared stale running cron lease',
				trace: { projectId: job.projectId },
				data: { jobId: job.jobId, runningAtMs },
			});
		}
	}

	private reapIsolatedCronSessions(nowMs: number): void {
		const retentionMs = this.sessionRetentionMs;
		if (retentionMs === undefined) return;
		const cutoffMs = nowMs - retentionMs;
		const keepSessionIds = new Set<string>();
		for (const job of this.cronJobs.listJobs({ sessionTarget: 'isolated' })) {
			if (job.state.lastRunSessionId) {
				keepSessionIds.add(job.state.lastRunSessionId);
			}
		}

		let reaped = 0;
		for (const project of this.registry.listProjects()) {
			for (const session of this.sessions.listSessionsForProject(project.projectId)) {
				if (session.status !== 'active') continue;
				if (session.source?.kind !== 'batch') continue;
				if (session.source?.batchKind !== 'cron_run') continue;
				if (keepSessionIds.has(session.sessionId)) continue;
				const activityMs = session.lastActivityAt ?? session.createdAt;
				if (activityMs > cutoffMs) continue;
				if (this.sessions.deleteSession(session.sessionId)) {
					reaped += 1;
				}
			}
		}

		if (reaped > 0) {
			log.info('cp.cron.reaper', {
				message: 'Reaped stale isolated cron sessions',
				data: { count: reaped, retentionMs },
			});
		}
	}

	private async executeJob(job: CronJob): Promise<void> {
		const startedAtMs = Date.now();
		if (!this.cronJobs.tryAcquireRunLease(job.jobId, startedAtMs)) {
			return;
		}

		let leaseReleased = false;
		try {
			let result = await this.executePayload(job);
			let finishedAtMs = Date.now();
			let nextState = this.computeNextRunState(job, finishedAtMs, result.status);
			let consecutiveErrors =
				result.status === 'error' ? (job.state.consecutiveErrors ?? 0) + 1 : 0;
			let nextRunAtMs = nextState.nextRunAtMs;
			if (result.status === 'error' && nextRunAtMs !== undefined) {
				nextRunAtMs = this.applyErrorBackoff(nextRunAtMs, consecutiveErrors, finishedAtMs);
			}

			const deliveryError = await this.executeDelivery(job, result, {
				startedAtMs,
				finishedAtMs,
				nextRunAtMs,
			});
			if (deliveryError) {
				result = {
					...result,
					status: 'error',
					error: deliveryError,
					summary: deliveryError,
				};
				finishedAtMs = Date.now();
				nextState = this.computeNextRunState(job, finishedAtMs, result.status);
				consecutiveErrors = (job.state.consecutiveErrors ?? 0) + 1;
				nextRunAtMs = nextState.nextRunAtMs;
				if (nextRunAtMs !== undefined) {
					nextRunAtMs = this.applyErrorBackoff(nextRunAtMs, consecutiveErrors, finishedAtMs);
				}
			}

			const durationMs = Math.max(0, finishedAtMs - startedAtMs);

			if (job.schedule.kind === 'at' && job.deleteAfterRun && result.status === 'ok') {
				this.cronJobs.deleteJob(job.jobId);
				leaseReleased = true;
				return;
			}

			this.cronJobs.updateJob(job.jobId, {
				enabled: nextState.enabled,
				state: {
					runningAtMs: undefined,
					nextRunAtMs,
					lastRunAtMs: startedAtMs,
					lastDurationMs: durationMs,
					lastStatus: result.status,
					lastError: result.error,
					lastSummary: result.summary,
					lastRunSessionId: result.sessionId,
					lastRunId: result.runId,
					consecutiveErrors,
					scheduleErrorCount: nextState.scheduleErrorCount,
					scheduleError: nextState.scheduleError,
				},
			});
			leaseReleased = true;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.cronJobs.updateJob(job.jobId, {
				state: {
					runningAtMs: undefined,
					lastRunAtMs: startedAtMs,
					lastStatus: 'error',
					lastError: message,
					consecutiveErrors: (job.state.consecutiveErrors ?? 0) + 1,
				},
			});
			leaseReleased = true;
			log.error('cp.cron.execute.error', {
				message: 'Cron job execution failed',
				trace: {
					projectId: job.projectId,
				},
				data: { jobId: job.jobId },
				err: { message },
			});
		} finally {
			if (!leaseReleased) {
				this.cronJobs.clearRunLease(job.jobId);
			}
		}
	}

	private computeNextRunState(job: CronJob, nowMs: number, status: JobStatus): NextRunState {
		if (job.schedule.kind === 'at') {
			return {
				enabled: false,
				nextRunAtMs: undefined,
				scheduleErrorCount: 0,
				scheduleError: undefined,
			};
		}

		if (!job.enabled) {
			return {
				enabled: false,
				nextRunAtMs: undefined,
				scheduleErrorCount: job.state.scheduleErrorCount ?? 0,
				scheduleError: job.state.scheduleError,
			};
		}

		try {
			const probe: CronJob = {
				...job,
				state: {
					...job.state,
					lastStatus: status,
				},
			};
			return {
				enabled: true,
				nextRunAtMs: computeJobNextRunAtMs(probe, nowMs),
				scheduleErrorCount: 0,
				scheduleError: undefined,
			};
		} catch (error) {
			const scheduleErrorCount = (job.state.scheduleErrorCount ?? 0) + 1;
			const scheduleError = error instanceof Error ? error.message : String(error);
			return {
				enabled: scheduleErrorCount < this.maxScheduleErrors,
				nextRunAtMs: undefined,
				scheduleErrorCount,
				scheduleError,
			};
		}
	}

	private applyErrorBackoff(
		nextRunAtMs: number,
		consecutiveErrors: number,
		referenceMs: number,
	): number {
		const backoffMs = computeErrorBackoffMs(consecutiveErrors, {
			baseMs: this.errorBackoffBaseMs,
			maxMs: this.errorBackoffMaxMs,
		});
		return Math.max(nextRunAtMs, referenceMs + backoffMs);
	}

	private async executePayload(job: CronJob): Promise<JobExecutionResult> {
		const shapeError = this.validateJobShape(job);
		if (shapeError) {
			return {
				status: 'error',
				error: shapeError,
				summary: shapeError,
			};
		}

		if (job.payload.kind === 'systemEvent') {
			const text = job.payload.text.trim();
			if (!text) {
				return {
					status: 'skipped',
					summary: 'Skipped empty system event payload',
				};
			}

			const sessionId = this.resolveMainSessionForJob(job);
			this.systemEvents.enqueueEvent({
				projectId: job.projectId,
				sessionId,
				kind: 'cron',
				contextKey: job.jobId,
				text,
			});

			if (job.wakeMode === 'now') {
				const wakeResult = await this.heartbeat.runOnce({
					projectId: job.projectId,
					sessionId,
					reasons: [`cron:${job.jobId}`],
				});
				if (wakeResult.status === 'skipped' && wakeResult.reason === 'requests-in-flight') {
					this.heartbeat.requestHeartbeatNow({
						projectId: job.projectId,
						sessionId,
						reason: `cron:${job.jobId}`,
					});
				}
			} else {
				this.heartbeat.requestHeartbeatNow({
					projectId: job.projectId,
					sessionId,
					reason: `cron:${job.jobId}`,
				});
			}

			return {
				status: 'ok',
				summary: text,
				output: text,
				sessionId,
			};
		}

		if (job.payload.kind === 'agentTurn') {
			const message = job.payload.message.trim();
			if (!message) {
				return {
					status: 'skipped',
					summary: 'Skipped empty agent turn payload',
				};
			}

			const sessionId = this.createIsolatedSessionForJob(job);
			const timeoutMs =
				job.payload.timeoutSeconds && job.payload.timeoutSeconds > 0
					? job.payload.timeoutSeconds * 1000
					: this.jobTimeoutMs;

			const input: NormalizedInput = {
				gatewayId: 'internal',
				conversation: { kind: 'terminal' },
				projectId: job.projectId,
				ui: { gatewayId: 'internal', kind: 'stream', id: 'cron' },
				content: message,
				metadata: {
					sessionId,
					mode: 'detached',
					origin: 'cron',
					cronJobId: job.jobId,
					visibility: 'internal',
					kind: 'cron.isolated',
					...(job.payload.model ? { model: job.payload.model } : {}),
					...(job.payload.harness ? { harness: job.payload.harness } : {}),
				},
				receivedAt: Date.now(),
				inputKind: 'message',
			};

			const run = this.runs.enqueue(input);
			const waitResult = await this.runs.waitForCompletion(run.runId, { timeoutMs });

			if (waitResult.status === 'timeout') {
				if (this.interruptInFlight) {
					try {
						await this.interruptInFlight(job.projectId, {
							sessionId,
							runId: run.runId,
							reason: 'cron timeout',
						});
					} catch (error) {
						log.warn('cp.cron.timeout.interrupt.failed', {
							message: 'Failed to interrupt timed-out cron run',
							trace: { projectId: job.projectId, runId: run.runId, sessionId },
							err: {
								message: error instanceof Error ? error.message : String(error),
							},
						});
					}
				}
				this.runs.cancelRun(job.projectId, run.runId, sessionId);
				return {
					status: 'error',
					error: `Cron run timed out after ${timeoutMs}ms`,
					summary: `Timed out run ${run.runId}`,
					runId: run.runId,
					sessionId,
				};
			}

			if (
				waitResult.status === 'failed' ||
				waitResult.status === 'cancelled' ||
				waitResult.status === 'not_found'
			) {
				return {
					status: 'error',
					error: `Cron run ${waitResult.status}`,
					summary: `Run ${run.runId} ${waitResult.status}`,
					runId: run.runId,
					sessionId,
				};
			}

			const output = waitResult.run?.finalOutput?.trim() ?? '';
			return {
				status: 'ok',
				summary: output ? output.slice(0, 300) : `Completed run ${run.runId}`,
				output,
				runId: run.runId,
				sessionId,
			};
		}

		const exhaustive: never = job.payload;
		throw new Error(`Unsupported cron payload: ${(exhaustive as { kind?: string }).kind}`);
	}

	private async executeDelivery(
		job: CronJob,
		result: JobExecutionResult,
		context: DeliveryExecutionContext,
	): Promise<string | null> {
		const delivery = job.delivery;
		if (!delivery || delivery.mode === 'none') {
			return null;
		}

		const durationMs = Math.max(0, context.finishedAtMs - context.startedAtMs);
		const webhookPayload = {
			type: 'cron' as const,
			jobId: job.jobId,
			projectId: job.projectId,
			action: 'finished' as const,
			status: result.status,
			runAtMs: context.startedAtMs,
			durationMs,
			summary: result.summary,
			nextRunAtMs: context.nextRunAtMs,
			sessionId: result.sessionId,
			runId: result.runId,
			output: result.output,
			error: result.error,
		};

		if (delivery.mode === 'webhook') {
			try {
				await postWebhookJson(delivery.to, webhookPayload, {
					hostAllowlist: this.webhookHostAllowlist,
					allowPrivateIp: this.webhookAllowPrivateIp,
					token: delivery.token ?? this.defaultWebhookToken,
				});
				return null;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (delivery.bestEffort) {
					log.warn('cp.cron.delivery.webhook.best-effort', {
						message: 'Cron webhook delivery failed (best-effort)',
						trace: { projectId: job.projectId },
						data: { jobId: job.jobId },
						err: { message },
					});
					return null;
				}
				return `Cron webhook delivery failed: ${message}`;
			}
		}

		if (delivery.mode === 'announce') {
			const baseText =
				result.output?.trim() || result.summary?.trim() || result.error?.trim() || '';
			if (!baseText) return null;
			if (isSilentReplyText(baseText)) return null;
			const text = stripHeartbeatToken(baseText).trim();
			if (!text) return null;

			const sessionHint = job.sessionTarget === 'main' ? result.sessionId : undefined;
			const destination = this.resolveDeliveryDestination(
				job.projectId,
				delivery.target,
				sessionHint,
			);
			if (!destination) {
				const message = 'Cron announce delivery target unavailable';
				if (delivery.bestEffort) {
					log.warn('cp.cron.delivery.announce.best-effort', {
						message,
						trace: { projectId: job.projectId },
						data: { jobId: job.jobId },
					});
					return null;
				}
				return message;
			}

			const sent = this.gatewayServer.sendMessage(
				destination.gatewayId,
				destination.channelId,
				text,
				destination.threadId,
			);
			if (!sent) {
				const message = `Cron announce gateway ${destination.gatewayId} is not connected`;
				if (delivery.bestEffort) {
					log.warn('cp.cron.delivery.announce.disconnected', {
						message,
						trace: { projectId: job.projectId },
						data: { jobId: job.jobId, gatewayId: destination.gatewayId },
					});
					return null;
				}
				return message;
			}

			return null;
		}

		const exhaustive: never = delivery;
		return `Unsupported cron delivery mode: ${(exhaustive as { mode?: string }).mode}`;
	}

	private validateJobShape(job: CronJob): string | null {
		if (job.sessionTarget === 'main' && job.payload.kind !== 'systemEvent') {
			return 'Invalid cron job shape: main sessionTarget requires payload.kind=systemEvent';
		}
		if (job.sessionTarget === 'isolated' && job.payload.kind !== 'agentTurn') {
			return 'Invalid cron job shape: isolated sessionTarget requires payload.kind=agentTurn';
		}
		if (job.sessionTarget === 'isolated' && job.sessionId) {
			return 'Invalid cron job shape: isolated jobs cannot specify sessionId';
		}
		if (job.delivery?.mode === 'announce' && job.sessionTarget !== 'isolated') {
			return 'Invalid cron job shape: delivery.mode=announce requires sessionTarget=isolated';
		}
		return null;
	}

	private resolveDeliveryDestination(
		projectId: ProjectId,
		target: DeliveryTarget,
		sessionHint?: SessionId,
	): DeliveryDestination | null {
		switch (target.kind) {
			case 'none':
				return null;
			case 'conversation':
				return this.destinationFromConversation(target.gatewayId, target.conversation);
			case 'binding': {
				const binding = this.registry
					.listBindingsForProject(projectId)
					.find((item) => item.bindingId === target.bindingId);
				if (!binding) return null;
				return this.destinationFromConversation(binding.gatewayId, binding.conversation);
			}
			case 'last':
				return this.resolveLastVisibleDestination(projectId, sessionHint);
			default: {
				const exhaustive: never = target;
				throw new Error(`Unknown delivery target kind: ${(exhaustive as { kind: string }).kind}`);
			}
		}
	}

	private resolveLastVisibleDestination(
		projectId: ProjectId,
		sessionHint?: SessionId,
	): DeliveryDestination | null {
		const runs = this.runs.getRunSummaries(projectId).sort((a, b) => b.createdAt - a.createdAt);

		const tryResolve = (candidateSessionId?: SessionId): DeliveryDestination | null => {
			for (const summary of runs) {
				if (candidateSessionId && summary.sessionId !== candidateSessionId) continue;
				const run = this.runs.getRun(summary.runId);
				if (!run) continue;
				if (run.input.metadata?.visibility === 'internal') continue;
				if (run.input.gatewayId === 'internal') continue;
				const destination = this.destinationFromConversation(
					run.input.gatewayId,
					run.input.conversation,
				);
				if (destination) return destination;
			}
			return null;
		};

		const hinted = sessionHint ? tryResolve(sessionHint) : null;
		if (hinted) return hinted;
		return tryResolve();
	}

	private destinationFromConversation(
		gatewayId: string,
		conversation?: ConversationRef,
	): DeliveryDestination | null {
		if (!conversation) return null;
		if (conversation.kind !== 'discord' && conversation.kind !== 'slack') {
			return null;
		}
		if (!conversation.channelId) return null;
		return {
			gatewayId,
			channelId: conversation.channelId,
			threadId: conversation.threadId,
		};
	}

	private resolveMainSessionForJob(job: CronJob): SessionId {
		if (job.sessionId) {
			const explicit = this.sessions.getSession(job.sessionId);
			if (!explicit) {
				throw new Error(`Configured session not found: ${job.sessionId}`);
			}
			if (explicit.projectId !== job.projectId) {
				throw new Error(
					`Configured session ${job.sessionId} does not belong to project ${job.projectId}`,
				);
			}
			return explicit.sessionId;
		}

		const project = this.getProject(job.projectId);
		const backendKind = project?.sessionBackend?.kind ?? this.defaultBackendKind;
		const resolved = this.sessions.resolveSession(
			job.projectId,
			{ kind: 'terminal' },
			[],
			backendKind,
		);
		return resolved.session.sessionId;
	}

	private createIsolatedSessionForJob(job: CronJob): SessionId {
		const project = this.getProject(job.projectId);
		const backendKind = project?.sessionBackend?.kind ?? this.defaultBackendKind;
		const runAtMs = Date.now();
		const session = this.sessions.createSession({
			projectId: job.projectId,
			backendKind,
			name: `Cron: ${job.name}`,
			source: {
				kind: 'batch',
				interactive: false,
				batchKind: 'cron_run',
				cronJobId: job.jobId,
				runAtMs,
			},
		});
		return session.sessionId;
	}
}
