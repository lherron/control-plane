import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
	ConversationRef,
	DeliveryTarget,
	HeartbeatActiveHours,
	HeartbeatConfig,
	ProjectConfig,
	ProjectId,
	SessionBackendKind,
	SessionId,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { GatewayServer } from '../gateway-server.js';
import type {
	IHeartbeatConfigRepository,
	IProjectRepository,
	ISessionRepository,
	ISystemEventsRepository,
} from '../repository-interfaces.js';
import type { RunManager } from '../run-manager.js';
import {
	isHeartbeatContentEffectivelyEmpty,
	isSilentReplyText,
	stripHeartbeatToken,
} from './heartbeat-text.js';
import { HeartbeatWake } from './heartbeat-wake.js';
import {
	DEFAULT_HEARTBEAT_ACK_MAX_CHARS,
	DEFAULT_HEARTBEAT_BUSY_RETRY_DELAY_MS,
	DEFAULT_HEARTBEAT_EVERY,
	DEFAULT_HEARTBEAT_PROMPT,
	DEFAULT_HEARTBEAT_WAKE_NOW_BUSY_MAX_WAIT_MS,
} from './runtime-config.js';
import { parseDurationMs } from './time.js';

const log = createLogger({ component: 'control-plane' });

const SYSTEM_EVENT_CLAIM_LIMIT = 20;
const DEFAULT_INTERVAL_TICK_MS = 1000;

interface DeliveryDestination {
	gatewayId: string;
	channelId: string;
	threadId?: string;
}

type HeartbeatSkipReason =
	| 'disabled'
	| 'requests-in-flight'
	| 'outside-active-hours'
	| 'empty-heartbeat-file'
	| 'target-none';

export type HeartbeatRunResult =
	| {
			status: 'ok';
			runId: string;
			sessionId: SessionId;
			delivered: boolean;
			suppressed: boolean;
			reason?: string;
	  }
	| {
			status: 'skipped';
			sessionId: SessionId;
			reason: HeartbeatSkipReason;
	  }
	| {
			status: 'error';
			sessionId: SessionId;
			reason: string;
			runId?: string;
	  };

export interface HeartbeatServiceDeps {
	heartbeatConfigs: IHeartbeatConfigRepository;
	systemEvents: ISystemEventsRepository;
	sessions: ISessionRepository;
	runs: RunManager;
	registry: IProjectRepository;
	gatewayServer: GatewayServer;
	getProject: (projectId: ProjectId) => ProjectConfig | undefined;
	defaultBackendKind: SessionBackendKind;
	enabled?: boolean;
	defaultEvery?: string;
	defaultPrompt?: string;
	defaultAckMaxChars?: number;
	busyRetryDelayMs?: number;
	wakeNowBusyMaxWaitMs?: number;
	runTimeoutMs?: number;
	intervalTickMs?: number;
}

export class HeartbeatService {
	private readonly wake: HeartbeatWake;
	private readonly nextIntervalTickByScope = new Map<string, number>();
	private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

	private readonly enabled: boolean;
	private readonly defaultEvery: string;
	private readonly defaultPrompt: string;
	private readonly defaultAckMaxChars: number;
	private readonly busyRetryDelayMs: number;
	private readonly wakeNowBusyMaxWaitMs: number;
	private readonly runTimeoutMs: number;
	private readonly intervalTickMs: number;

	private intervalTimer: ReturnType<typeof setTimeout> | null = null;
	private running = false;

	constructor(private readonly deps: HeartbeatServiceDeps) {
		this.enabled = deps.enabled ?? true;
		this.defaultEvery = deps.defaultEvery ?? DEFAULT_HEARTBEAT_EVERY;
		this.defaultPrompt = deps.defaultPrompt ?? DEFAULT_HEARTBEAT_PROMPT;
		this.defaultAckMaxChars = deps.defaultAckMaxChars ?? DEFAULT_HEARTBEAT_ACK_MAX_CHARS;
		this.busyRetryDelayMs = deps.busyRetryDelayMs ?? DEFAULT_HEARTBEAT_BUSY_RETRY_DELAY_MS;
		this.wakeNowBusyMaxWaitMs =
			deps.wakeNowBusyMaxWaitMs ?? DEFAULT_HEARTBEAT_WAKE_NOW_BUSY_MAX_WAIT_MS;
		this.runTimeoutMs = deps.runTimeoutMs ?? 10 * 60 * 1000;
		this.intervalTickMs = deps.intervalTickMs ?? DEFAULT_INTERVAL_TICK_MS;
		this.wake = new HeartbeatWake(async (request) => {
			await this.flushWakeRequest(request.projectId, request.sessionId, request.reasons);
		});
	}

	start(): void {
		if (this.running || !this.enabled) return;
		this.running = true;
		log.info('cp.heartbeat.start', {
			message: 'Heartbeat service started',
			data: {
				intervalTickMs: this.intervalTickMs,
				defaultEvery: this.defaultEvery,
			},
		});
		this.scheduleIntervalTick(0);
	}

	stop(): void {
		if (!this.running) return;
		this.running = false;
		if (this.intervalTimer) {
			clearTimeout(this.intervalTimer);
			this.intervalTimer = null;
		}
		this.wake.stop();
		for (const timer of this.retryTimers.values()) {
			clearTimeout(timer);
		}
		this.retryTimers.clear();
		this.nextIntervalTickByScope.clear();
		log.info('cp.heartbeat.stop', { message: 'Heartbeat service stopped' });
	}

	requestHeartbeatNow(options: {
		projectId: ProjectId;
		sessionId?: SessionId;
		reason: string;
	}): void {
		if (!this.enabled || !this.running) return;
		const sessionId = this.resolveSessionId(options.projectId, options.sessionId);
		this.wake.request({
			projectId: options.projectId,
			sessionId,
			reason: options.reason,
		});
	}

	async runOnce(options: {
		projectId: ProjectId;
		sessionId?: SessionId;
		reasons?: string[];
		waitForBusyMs?: number;
		force?: boolean;
	}): Promise<HeartbeatRunResult> {
		const reasons = options.reasons && options.reasons.length > 0 ? options.reasons : ['manual'];
		const sessionId = this.resolveSessionId(options.projectId, options.sessionId);
		if (!this.enabled) {
			return {
				status: 'skipped',
				sessionId,
				reason: 'disabled',
			};
		}
		const waitForBusyMs =
			options.waitForBusyMs === undefined
				? this.wakeNowBusyMaxWaitMs
				: Math.max(0, options.waitForBusyMs);
		const deadlineMs = Date.now() + waitForBusyMs;

		let result = await this.runOnceAttempt({
			projectId: options.projectId,
			sessionId,
			reasons,
			force: options.force,
		});

		while (
			result.status === 'skipped' &&
			result.reason === 'requests-in-flight' &&
			Date.now() < deadlineMs
		) {
			await this.delay(this.busyRetryDelayMs);
			result = await this.runOnceAttempt({
				projectId: options.projectId,
				sessionId,
				reasons,
				force: options.force,
			});
		}

		return result;
	}

	private scheduleIntervalTick(delayMs: number): void {
		if (!this.running) return;
		this.intervalTimer = setTimeout(() => {
			this.onIntervalTick()
				.catch((error) => {
					log.error('cp.heartbeat.tick.error', {
						message: 'Heartbeat interval tick failed',
						err: {
							message: error instanceof Error ? error.message : String(error),
						},
					});
				})
				.finally(() => {
					this.scheduleIntervalTick(this.intervalTickMs);
				});
		}, delayMs);
	}

	private async onIntervalTick(): Promise<void> {
		const nowMs = Date.now();
		const configs = this.deps.heartbeatConfigs.listConfigs({ enabled: true });
		const seenScopes = new Set<string>();

		for (const cfg of configs) {
			const sessionId = this.resolveSessionId(cfg.projectId, cfg.sessionId);
			const key = `${cfg.projectId}:${sessionId}`;
			seenScopes.add(key);

			const everyMs = this.parseHeartbeatEveryMs(cfg.every);
			const nextTickAtMs = this.nextIntervalTickByScope.get(key) ?? nowMs + everyMs;
			if (nowMs >= nextTickAtMs) {
				this.nextIntervalTickByScope.set(key, nowMs + everyMs);
				this.requestHeartbeatNow({
					projectId: cfg.projectId,
					sessionId,
					reason: 'interval',
				});
			} else {
				this.nextIntervalTickByScope.set(key, nextTickAtMs);
			}
		}

		for (const key of [...this.nextIntervalTickByScope.keys()]) {
			if (!seenScopes.has(key)) {
				this.nextIntervalTickByScope.delete(key);
			}
		}
	}

	private async flushWakeRequest(
		projectId: ProjectId,
		sessionId: SessionId,
		reasons: string[],
	): Promise<void> {
		if (!this.running) return;

		const result = await this.runOnceAttempt({ projectId, sessionId, reasons });
		if (result.status === 'skipped' && result.reason === 'requests-in-flight') {
			const key = `${projectId}:${sessionId}`;
			if (this.retryTimers.has(key)) return;
			const timer = setTimeout(() => {
				this.retryTimers.delete(key);
				this.requestHeartbeatNow({
					projectId,
					sessionId,
					reason: 'busy-retry',
				});
			}, this.busyRetryDelayMs);
			this.retryTimers.set(key, timer);
		}
	}

	private async runOnceAttempt(options: {
		projectId: ProjectId;
		sessionId: SessionId;
		reasons: string[];
		force?: boolean;
	}): Promise<HeartbeatRunResult> {
		const cfg = this.deps.heartbeatConfigs.getConfig(options.projectId);
		if (cfg && !cfg.enabled && !options.force) {
			return {
				status: 'skipped',
				sessionId: options.sessionId,
				reason: 'disabled',
			};
		}

		const pendingEventsCount = this.deps.systemEvents.countPending(
			options.projectId,
			options.sessionId,
		);
		const bypassByReason = this.shouldBypassGates(options.reasons);
		const bypass = options.force || pendingEventsCount > 0 || bypassByReason;

		if (!this.isWithinActiveHours(cfg?.activeHours) && !bypass) {
			return {
				status: 'skipped',
				sessionId: options.sessionId,
				reason: 'outside-active-hours',
			};
		}

		const busy =
			Boolean(this.deps.runs.getActiveRunForSession(options.projectId, options.sessionId)) ||
			this.deps.runs.getQueueDepthForSession(options.projectId, options.sessionId) > 0;
		if (busy) {
			return {
				status: 'skipped',
				sessionId: options.sessionId,
				reason: 'requests-in-flight',
			};
		}

		const heartbeatContent = await this.readHeartbeatFile(options.projectId);
		if (heartbeatContent.exists && heartbeatContent.effectivelyEmpty && !bypass) {
			return {
				status: 'skipped',
				sessionId: options.sessionId,
				reason: 'empty-heartbeat-file',
			};
		}

		const claimId = randomUUID();
		const claimedEvents = this.deps.systemEvents.claimEvents({
			projectId: options.projectId,
			sessionId: options.sessionId,
			claimId,
			limit: SYSTEM_EVENT_CLAIM_LIMIT,
		});

		let claimDrained = false;
		try {
			const prompt = this.buildPrompt(cfg, claimedEvents);
			const input = {
				gatewayId: 'internal' as const,
				conversation: { kind: 'terminal' as const },
				projectId: options.projectId,
				ui: { gatewayId: 'internal' as const, kind: 'stream' as const, id: 'heartbeat' },
				content: prompt,
				metadata: {
					sessionId: options.sessionId,
					mode: 'detached',
					origin: 'heartbeat',
					visibility: 'internal',
					kind: 'heartbeat',
					heartbeatReason: options.reasons.join(','),
				},
				receivedAt: Date.now(),
				inputKind: 'message' as const,
			};

			const run = this.deps.runs.enqueue(input);
			const runResult = await this.deps.runs.waitForCompletion(run.runId, {
				timeoutMs: this.runTimeoutMs,
			});

			if (runResult.status !== 'completed' || !runResult.run) {
				return {
					status: 'error',
					sessionId: options.sessionId,
					reason: `heartbeat run ${runResult.status}`,
					runId: run.runId,
				};
			}

			this.deps.systemEvents.drainClaim(claimId);
			claimDrained = true;

			const ackMaxChars = cfg?.ackMaxChars ?? this.defaultAckMaxChars;
			const finalText = runResult.run.finalOutput ?? '';
			if (isSilentReplyText(finalText, { ackMaxChars })) {
				return {
					status: 'ok',
					runId: run.runId,
					sessionId: options.sessionId,
					delivered: false,
					suppressed: true,
					reason: 'silent-token',
				};
			}

			const deliverText = stripHeartbeatToken(finalText, { ackMaxChars }).trim();
			if (!deliverText) {
				return {
					status: 'ok',
					runId: run.runId,
					sessionId: options.sessionId,
					delivered: false,
					suppressed: true,
					reason: 'empty-output',
				};
			}

			const target = cfg?.target ?? { kind: 'last' };
			if (target.kind === 'none') {
				return {
					status: 'skipped',
					sessionId: options.sessionId,
					reason: 'target-none',
				};
			}

			const destination = this.resolveDestination(options.projectId, options.sessionId, target);
			if (!destination) {
				return {
					status: 'error',
					sessionId: options.sessionId,
					reason: 'delivery target unavailable',
					runId: run.runId,
				};
			}

			const sent = this.deps.gatewayServer.sendMessage(
				destination.gatewayId,
				destination.channelId,
				deliverText,
				destination.threadId,
			);
			if (!sent) {
				return {
					status: 'error',
					sessionId: options.sessionId,
					reason: `gateway ${destination.gatewayId} is not connected`,
					runId: run.runId,
				};
			}

			return {
				status: 'ok',
				runId: run.runId,
				sessionId: options.sessionId,
				delivered: true,
				suppressed: false,
			};
		} finally {
			if (!claimDrained) {
				this.deps.systemEvents.releaseClaim(claimId);
			}
		}
	}

	private parseHeartbeatEveryMs(everyRaw?: string): number {
		try {
			return parseDurationMs((everyRaw ?? this.defaultEvery).trim(), { defaultUnit: 'm' });
		} catch {
			return parseDurationMs(this.defaultEvery, { defaultUnit: 'm' });
		}
	}

	private shouldBypassGates(reasons: string[]): boolean {
		return reasons.some((reason) => {
			return (
				reason.startsWith('cron:') ||
				reason.startsWith('exec:') ||
				reason.startsWith('manual') ||
				reason.startsWith('wake')
			);
		});
	}

	private async readHeartbeatFile(
		projectId: ProjectId,
	): Promise<{ exists: boolean; effectivelyEmpty: boolean }> {
		const project = this.deps.getProject(projectId);
		if (!project?.rootDir) {
			return { exists: false, effectivelyEmpty: false };
		}
		const filePath = join(project.rootDir, 'HEARTBEAT.md');
		try {
			const content = await readFile(filePath, 'utf-8');
			return {
				exists: true,
				effectivelyEmpty: isHeartbeatContentEffectivelyEmpty(content),
			};
		} catch {
			return { exists: false, effectivelyEmpty: false };
		}
	}

	private resolveSessionId(projectId: ProjectId, preferredSessionId?: SessionId): SessionId {
		if (preferredSessionId) {
			const existing = this.deps.sessions.getSession(preferredSessionId);
			if (!existing) {
				throw new Error(`Configured heartbeat session not found: ${preferredSessionId}`);
			}
			if (existing.projectId !== projectId) {
				throw new Error(
					`Configured heartbeat session ${preferredSessionId} is not in project ${projectId}`,
				);
			}
			return existing.sessionId;
		}

		const project = this.deps.getProject(projectId);
		const backendKind = project?.sessionBackend?.kind ?? this.deps.defaultBackendKind;
		const resolved = this.deps.sessions.resolveSession(
			projectId,
			{ kind: 'terminal' },
			[],
			backendKind,
		);
		return resolved.session.sessionId;
	}

	private buildPrompt(
		cfg: HeartbeatConfig | null,
		claimedEvents: Array<{ kind: string; text: string }>,
	): string {
		const actionable = claimedEvents.filter((event) => event.kind !== 'heartbeat-noise');
		if (actionable.length > 0) {
			const reminders = actionable.map((event, idx) => `${idx + 1}. ${event.text}`).join('\n');
			return [
				'A scheduled reminder has been triggered.',
				'Review the reminder(s) below and relay anything actionable to the user.',
				reminders,
			].join('\n\n');
		}
		return cfg?.prompt?.trim() || this.defaultPrompt;
	}

	private resolveDestination(
		projectId: ProjectId,
		sessionId: SessionId,
		target: DeliveryTarget,
	): DeliveryDestination | null {
		switch (target.kind) {
			case 'none':
				return null;
			case 'conversation':
				return this.destinationFromConversation(target.gatewayId, target.conversation);
			case 'binding': {
				const binding = this.deps.registry
					.listBindingsForProject(projectId)
					.find((item) => item.bindingId === target.bindingId);
				if (!binding) return null;
				return this.destinationFromConversation(binding.gatewayId, binding.conversation);
			}
			case 'last':
				return this.resolveLastVisibleDestination(projectId, sessionId);
			default: {
				const exhaustive: never = target;
				throw new Error(
					`Unknown heartbeat delivery target: ${(exhaustive as { kind: string }).kind}`,
				);
			}
		}
	}

	private resolveLastVisibleDestination(
		projectId: ProjectId,
		sessionId: SessionId,
	): DeliveryDestination | null {
		const runs = this.deps.runs
			.getRunSummaries(projectId)
			.filter((summary) => summary.sessionId === sessionId)
			.sort((a, b) => b.createdAt - a.createdAt);

		for (const summary of runs) {
			const run = this.deps.runs.getRun(summary.runId);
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

	private isWithinActiveHours(activeHours?: HeartbeatActiveHours): boolean {
		if (!activeHours) return true;

		try {
			const now = new Date();
			const formatter = new Intl.DateTimeFormat('en-US', {
				timeZone: activeHours.timezone,
				hour: '2-digit',
				minute: '2-digit',
				hour12: false,
			});
			const parts = formatter.formatToParts(now);
			const hourPart = parts.find((part) => part.type === 'hour')?.value;
			const minutePart = parts.find((part) => part.type === 'minute')?.value;
			if (!hourPart || !minutePart) return true;

			const nowMinutes = Number.parseInt(hourPart, 10) * 60 + Number.parseInt(minutePart, 10);
			const start = this.parseHourMinutes(activeHours.start);
			const end = this.parseHourMinutes(activeHours.end);
			if (start === null || end === null) return true;

			if (start === end) return true;
			if (start < end) {
				return nowMinutes >= start && nowMinutes < end;
			}
			return nowMinutes >= start || nowMinutes < end;
		} catch {
			return true;
		}
	}

	private parseHourMinutes(raw: string): number | null {
		const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
		if (!match) return null;
		const hour = Number.parseInt(match[1], 10);
		const minute = Number.parseInt(match[2], 10);
		if (
			!Number.isFinite(hour) ||
			!Number.isFinite(minute) ||
			hour < 0 ||
			hour > 23 ||
			minute < 0 ||
			minute > 59
		) {
			return null;
		}
		return hour * 60 + minute;
	}

	private async delay(ms: number): Promise<void> {
		await new Promise((resolve) => setTimeout(resolve, ms));
	}
}
