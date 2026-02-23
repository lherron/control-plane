/**
 * EventHub - manages session event subscriptions and fanout.
 *
 * Replaces RenderHub for the new event-stream-centric protocol.
 * Responsibilities:
 * - Manage subscriptions keyed by (gatewayId, projectId, streamId)
 * - Maintain seq counters per (projectId, streamId)
 * - Cache events for snapshots/replay
 * - Emit cp.session.event to subscribers
 * - Send cp.session.subscribe.ack on subscription
 */

import { randomUUID } from 'node:crypto';
import type {
	ControlPlaneSessionEvent,
	ControlPlaneSessionSubscribeAck,
	Envelope,
	GatewayId,
	GatewaySessionSubscribe,
	ProcessStatus,
	ProjectId,
	ReplayEntry,
	ReplayInfo,
	ReplayOnConnectOptions,
	RexSessionEvent,
	RunId,
	RunSummary,
	SessionEventRunMeta,
	SessionEventsSnapshot,
	SessionId,
	SessionRecord,
	SessionRuntimeSummary,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

interface Subscription {
	gatewayId: GatewayId;
	projectId: ProjectId;
	mode: 'watch' | 'attach';
	runId?: RunId;
	streamId: string;
	/** Last seq seen by this subscriber (for resync) */
	lastSeq: number;
}

type ExternalSink = (payload: ControlPlaneSessionEvent) => void;

interface ExternalSubscription extends Subscription {
	id: string;
	sink: ExternalSink;
}

interface EventCacheEntry {
	seq: number;
	event: RexSessionEvent;
	projectId: ProjectId;
	runId?: RunId;
	timestamp: number;
}

type SendToGateway = (gatewayId: GatewayId, env: Envelope) => void;
type GetRunSummaries = (projectId: ProjectId) => RunSummary[];
type GetLastCompletedRunId = (projectId: ProjectId) => RunId | undefined;
type GetRunMeta = (runId: RunId) => SessionEventRunMeta | undefined;
type GetSession = (sessionId: SessionId) => SessionRecord | undefined;
type GetActiveProcessStatus = (sessionId: SessionId) => ProcessStatus | undefined;
type OnRexEvent = (
	projectId: ProjectId,
	event: RexSessionEvent,
	runId?: RunId,
	sessionId?: SessionId,
) => void;
type OnPersistEvent = (
	projectId: ProjectId,
	seq: number,
	event: RexSessionEvent,
	runId?: RunId,
	sessionId?: SessionId,
) => void;

/** Default max events to cache per space for replay */
const DEFAULT_MAX_EVENTS_PER_SPACE = 1000;
/** Default max age of cached events (60 minutes) */
const DEFAULT_MAX_EVENT_AGE_MS = 60 * 60 * 1000;

export interface EventHubOptions {
	maxEventsPerSpace?: number;
	maxEventAgeMs?: number;
	onPersistEvent?: OnPersistEvent;
	getRunMeta?: GetRunMeta;
	/** Callback to get session record by ID (for sessionRuntime in snapshots) */
	getSession?: GetSession;
	/** Callback to get active process status (for sessionRuntime in snapshots) */
	getActiveProcessStatus?: GetActiveProcessStatus;
}

export class EventHub {
	private readonly subscriptions = new Map<GatewayId, Subscription[]>();
	private readonly externalSubscriptions = new Map<string, ExternalSubscription>();
	private readonly eventCache = new Map<string, EventCacheEntry[]>(); // keyed by projectId
	private readonly seqCounters = new Map<string, number>(); // keyed by `${projectId}:${streamId}`
	private readonly maxEventsPerSpace: number;
	private readonly maxEventAgeMs: number;
	private readonly onPersistEvent?: OnPersistEvent;
	private readonly getRunMeta?: GetRunMeta;
	private readonly getSession?: GetSession;
	private readonly getActiveProcessStatus?: GetActiveProcessStatus;

	constructor(
		private readonly sendToGateway: SendToGateway,
		private readonly getRunSummaries: GetRunSummaries,
		private readonly getLastCompletedRunId: GetLastCompletedRunId = () => undefined,
		private readonly onEvent?: OnRexEvent,
		options?: EventHubOptions,
	) {
		this.maxEventsPerSpace = options?.maxEventsPerSpace ?? DEFAULT_MAX_EVENTS_PER_SPACE;
		this.maxEventAgeMs = options?.maxEventAgeMs ?? DEFAULT_MAX_EVENT_AGE_MS;
		this.onPersistEvent = options?.onPersistEvent;
		this.getRunMeta = options?.getRunMeta;
		this.getSession = options?.getSession;
		this.getActiveProcessStatus = options?.getActiveProcessStatus;
	}

	private seqKey(projectId: ProjectId, streamId: string): string {
		return `${projectId}:${streamId}`;
	}

	private getNextSeq(projectId: ProjectId, streamId: string): number {
		const key = this.seqKey(projectId, streamId);
		const current = this.seqCounters.get(key) ?? 0;
		const next = current + 1;
		this.seqCounters.set(key, next);
		return next;
	}

	private getCurrentSeq(projectId: ProjectId, streamId: string): number {
		return this.seqCounters.get(this.seqKey(projectId, streamId)) ?? 0;
	}

	/**
	 * Subscribe a gateway to session events for a space.
	 */
	subscribe(gatewayId: GatewayId, sub: GatewaySessionSubscribe): void {
		const streamId = sub.streamId ?? 'main';
		const subscription: Subscription = {
			gatewayId,
			projectId: sub.projectId,
			mode: sub.mode,
			runId: sub.runId,
			streamId,
			lastSeq: sub.since?.seq ?? 0,
		};

		// Update or add subscription
		const existing = this.subscriptions.get(gatewayId) ?? [];
		const filtered = existing.filter(
			(s) => !(s.projectId === sub.projectId && s.streamId === streamId),
		);
		filtered.push(subscription);
		this.subscriptions.set(gatewayId, filtered);

		log.info('event-hub.subscribe', {
			message: `Gateway subscribed: ${gatewayId} -> ${sub.projectId} (${sub.mode})`,
			trace: { gatewayId, projectId: sub.projectId },
			data: { mode: sub.mode, runId: sub.runId, streamId, replayOnConnect: sub.replayOnConnect },
		});

		// Build snapshot
		let snapshot: SessionEventsSnapshot | undefined;
		if (sub.wantSnapshot !== false) {
			snapshot = this.buildSnapshot(
				sub.projectId,
				streamId,
				sub.mode,
				sub.runId,
				sub.since?.seq,
				sub.replayOnConnect,
			);
		}

		// Send ack
		const ack: ControlPlaneSessionSubscribeAck = {
			projectId: sub.projectId,
			mode: sub.mode,
			runId: sub.runId,
			streamId,
			snapshot,
		};

		this.sendToGateway(gatewayId, {
			v: 1,
			id: randomUUID(),
			ts: Date.now(),
			type: 'cp.session.subscribe.ack',
			trace: { gatewayId, projectId: sub.projectId },
			payload: ack,
		});
	}

	/**
	 * Subscribe an external sink (e.g., SSE) to session events for a space.
	 */
	subscribeExternal(
		sub: GatewaySessionSubscribe,
		sink: ExternalSink,
	): { subscriptionId: string; ack: ControlPlaneSessionSubscribeAck } {
		const streamId = sub.streamId ?? 'main';
		const subscriptionId = `ext-${randomUUID()}`;
		const subscription: ExternalSubscription = {
			id: subscriptionId,
			gatewayId: subscriptionId,
			projectId: sub.projectId,
			mode: sub.mode,
			runId: sub.runId,
			streamId,
			lastSeq: sub.since?.seq ?? 0,
			sink,
		};

		this.externalSubscriptions.set(subscriptionId, subscription);

		log.info('event-hub.subscribe.external', {
			message: `External subscribed: ${subscriptionId} -> ${sub.projectId} (${sub.mode})`,
			trace: { gatewayId: subscriptionId, projectId: sub.projectId },
			data: { mode: sub.mode, runId: sub.runId, streamId, replayOnConnect: sub.replayOnConnect },
		});

		// Build snapshot
		let snapshot: SessionEventsSnapshot | undefined;
		if (sub.wantSnapshot !== false) {
			snapshot = this.buildSnapshot(
				sub.projectId,
				streamId,
				sub.mode,
				sub.runId,
				sub.since?.seq,
				sub.replayOnConnect,
			);
		}

		const ack: ControlPlaneSessionSubscribeAck = {
			projectId: sub.projectId,
			mode: sub.mode,
			runId: sub.runId,
			streamId,
			snapshot,
		};

		return { subscriptionId, ack };
	}

	/**
	 * Unsubscribe a gateway from all or specific space.
	 */
	unsubscribe(gatewayId: GatewayId, projectId?: ProjectId): void {
		const external = this.externalSubscriptions.get(gatewayId);
		if (external) {
			if (!projectId || external.projectId === projectId) {
				this.externalSubscriptions.delete(gatewayId);
				log.debug('event-hub.unsubscribe.external', {
					message: `External unsubscribed: ${gatewayId} from ${external.projectId}`,
					trace: { gatewayId, projectId: external.projectId },
				});
			}
			return;
		}

		if (!projectId) {
			this.subscriptions.delete(gatewayId);
			log.debug('event-hub.unsubscribe', {
				message: `Gateway unsubscribed from all: ${gatewayId}`,
				trace: { gatewayId },
			});
			return;
		}

		const existing = this.subscriptions.get(gatewayId) ?? [];
		const filtered = existing.filter((s) => s.projectId !== projectId);
		if (filtered.length === 0) {
			this.subscriptions.delete(gatewayId);
		} else {
			this.subscriptions.set(gatewayId, filtered);
		}
		log.debug('event-hub.unsubscribe', {
			message: `Gateway unsubscribed: ${gatewayId} from ${projectId}`,
			trace: { gatewayId, projectId },
		});
	}

	/**
	 * Emit an event to all subscribers for a space.
	 * Supports dual-stream emission: always emits to 'main', and optionally to session stream.
	 *
	 * @param projectId - Space ID
	 * @param event - The event to emit
	 * @param runId - Optional run ID for filtering attach-mode subscribers
	 * @param sessionId - Optional session ID for session-scoped stream emission
	 */
	emit(projectId: ProjectId, event: RexSessionEvent, runId?: RunId, sessionId?: SessionId): void {
		this.onEvent?.(projectId, event, runId, sessionId);
		// Emit to project-level 'main' stream
		this.emitToStream(projectId, 'main', event, runId);

		// Also emit to session-specific stream if sessionId is provided
		if (sessionId) {
			this.emitToStream(projectId, sessionId, event, runId);
		}
	}

	/**
	 * Emit an event to a specific stream.
	 */
	private emitToStream(
		projectId: ProjectId,
		streamId: string,
		event: RexSessionEvent,
		runId?: RunId,
	): void {
		const seq = this.getNextSeq(projectId, streamId);
		const runMeta = runId ? this.getRunMeta?.(runId) : undefined;

		// Cache the event (only for main stream to avoid duplication)
		if (streamId === 'main') {
			this.cacheEvent(projectId, seq, event, runId);

			// Persist to database if handler provided
			this.onPersistEvent?.(projectId, seq, event, runId, undefined);
		}

		// Build the envelope payload
		const payload: ControlPlaneSessionEvent = {
			projectId,
			runId,
			streamId,
			seq,
			event,
			...(runMeta ? { run: runMeta } : {}),
		};

		// Count subscribers for this stream (including external/SSE)
		let subscriberCount = 0;
		for (const subs of this.subscriptions.values()) {
			subscriberCount += subs.filter(
				(s) => s.projectId === projectId && s.streamId === streamId,
			).length;
		}
		let externalSubscriberCount = 0;
		for (const sub of this.externalSubscriptions.values()) {
			if (sub.projectId === projectId && sub.streamId === streamId) {
				externalSubscriberCount++;
			}
		}

		// Log for all streams to debug session-specific event delivery
		const isSessionStream = streamId !== 'main';
		if (streamId === 'main' || isSessionStream) {
			log.info('event-hub.emit', {
				message: `Event: ${event.type} (${subscriberCount} gateway + ${externalSubscriberCount} external)`,
				trace: { projectId, runId, sessionId: isSessionStream ? streamId : undefined },
				data: { eventType: event.type, seq, subscriberCount, externalSubscriberCount, streamId },
			});
		}

		// Broadcast to all matching subscribers
		for (const [gatewayId, subs] of this.subscriptions.entries()) {
			for (const sub of subs) {
				if (sub.projectId !== projectId) continue;
				if (sub.streamId !== streamId) continue;

				// For attach mode, only deliver events for the subscribed run
				// Events without runId or with a different runId are not delivered
				if (sub.mode === 'attach' && sub.runId) {
					if (runId !== sub.runId) {
						continue;
					}
				}

				// Update subscriber's last seen seq
				sub.lastSeq = seq;

				this.sendToGateway(gatewayId, {
					v: 1,
					id: randomUUID(),
					ts: Date.now(),
					type: 'cp.session.event',
					trace: {
						gatewayId,
						projectId,
						runId,
						sessionId: streamId !== 'main' ? streamId : undefined,
					},
					payload,
				});

				log.debug('event-hub.emit', {
					message: `Event sent: ${event.type}`,
					trace: { gatewayId, projectId, runId },
					data: { eventType: event.type, seq, streamId },
				});
			}
		}

		// Broadcast to external subscribers
		for (const sub of this.externalSubscriptions.values()) {
			if (sub.projectId !== projectId) continue;
			if (sub.streamId !== streamId) continue;

			if (sub.mode === 'attach' && sub.runId) {
				if (runId !== sub.runId) {
					continue;
				}
			}

			sub.lastSeq = seq;

			try {
				sub.sink(payload);
				// Log successful delivery for session streams
				if (streamId !== 'main') {
					log.info('event-hub.emit.external.delivered', {
						message: `Delivered ${event.type} to external subscriber`,
						trace: { gatewayId: sub.id, projectId, runId, sessionId: streamId },
						data: { eventType: event.type, seq },
					});
				}
			} catch (error) {
				log.warn('event-hub.emit.external.failed', {
					message: 'External sink failed to handle event',
					trace: { gatewayId: sub.id, projectId, runId },
					err: {
						message: error instanceof Error ? error.message : String(error),
					},
					data: { eventType: event.type, seq, streamId },
				});
			}
		}
	}

	/**
	 * Cache an event for later replay/snapshot.
	 */
	private cacheEvent(
		projectId: ProjectId,
		seq: number,
		event: RexSessionEvent,
		runId?: RunId,
	): void {
		const events = this.eventCache.get(projectId) ?? [];
		const now = Date.now();
		events.push({
			seq,
			event,
			projectId,
			runId,
			timestamp: now,
		});

		// Evict old events by age, then keep only the last N events by seq/order
		const fresh = events.filter((e) => now - e.timestamp < this.maxEventAgeMs);
		this.eventCache.set(projectId, fresh.slice(-this.maxEventsPerSpace));
	}

	/**
	 * Build a snapshot for a new subscriber.
	 *
	 * Replay logic:
	 * 1. If sinceSeq is provided (reconnect): replay events since that seq
	 * 2. If replayOnConnect is provided: use the specified scope
	 * 3. Default for attach mode with runId: replay that run by default (bounded)
	 * 4. Default for watch mode: no replay on initial connect
	 *
	 * Session filtering:
	 * - If streamId is 'main', include all runs for the space
	 * - If streamId is a sessionId, filter runs to only that session
	 */
	private buildSnapshot(
		projectId: ProjectId,
		streamId: string,
		mode: 'watch' | 'attach',
		runId?: RunId,
		sinceSeq?: number,
		replayOnConnect?: ReplayOnConnectOptions,
	): SessionEventsSnapshot {
		const currentSeq = this.getCurrentSeq(projectId, streamId);
		const allRuns = this.getRunSummaries(projectId);

		// Filter runs by session if streamId is a sessionId (not 'main')
		const runs = streamId === 'main' ? allRuns : allRuns.filter((r) => r.sessionId === streamId);

		// Find focused run with explicit priority ordering:
		// awaiting_permission > running > queued > most recent
		let focusedRunId: RunId | undefined;
		if (mode === 'attach' && runId) {
			focusedRunId = runId;
		} else if (runs.length > 0) {
			// Priority: awaiting_permission first (needs user attention), then running, then queued
			const awaitingRun = runs.find((r) => r.status === 'awaiting_permission');
			const runningRun = runs.find((r) => r.status === 'running');
			const queuedRun = runs.find((r) => r.status === 'queued');
			focusedRunId = awaitingRun?.runId ?? runningRun?.runId ?? queuedRun?.runId ?? runs[0]?.runId;
		}

		// Determine replay behavior
		let replay: ReplayEntry[] | undefined;
		let replayInfo: ReplayInfo | undefined;

		// Case 1: Reconnect with sinceSeq - replay missed events
		if (sinceSeq !== undefined && sinceSeq < currentSeq) {
			const result = this.buildReplayFromSeq(projectId, sinceSeq, mode, runId, streamId);
			replay = result.replay;
			replayInfo = result.replayInfo;
		}
		// Case 2: Initial connect - use replayOnConnect options or defaults
		else if (sinceSeq === undefined) {
			// Determine effective replay options
			const effectiveOptions = this.getEffectiveReplayOnConnect(mode, runId, replayOnConnect);

			if (effectiveOptions && effectiveOptions.scope !== 'none') {
				const result = this.buildReplayFromOptions(projectId, effectiveOptions, focusedRunId);
				replay = result.replay;
				replayInfo = result.replayInfo;
			}
		}

		// Build sessionRuntime for session-specific streams (streamId is sessionId, not 'main')
		let sessionRuntime: SessionRuntimeSummary | undefined;
		if (streamId !== 'main' && this.getSession) {
			const session = this.getSession(streamId as SessionId);
			if (session) {
				sessionRuntime = {
					provider: session.harness.provider,
					continuationKeyPresent: !!session.harness.continuationKey,
				};

				// Add active bindings if present
				if (session.active) {
					const activeProcessStatus = session.active.harnessProcessId
						? this.getActiveProcessStatus?.(streamId as SessionId)
						: undefined;

					sessionRuntime.active = {
						...(session.active.harnessProcessId && {
							harnessProcessId: session.active.harnessProcessId,
						}),
						...(session.active.tmuxPane && { tmuxPane: session.active.tmuxPane }),
						...(session.active.ghosttySurfaceId && {
							ghosttySurfaceId: session.active.ghosttySurfaceId,
						}),
						...(activeProcessStatus && { status: activeProcessStatus }),
					};

					// Only include active if it has any properties
					if (Object.keys(sessionRuntime.active).length === 0) {
						sessionRuntime.active = undefined;
					}
				}
			}
		}

		return {
			seq: currentSeq,
			focusedRunId,
			runs,
			replay,
			replayInfo,
			sessionRuntime,
		};
	}

	/**
	 * Get effective replay-on-connect options, applying defaults.
	 */
	private getEffectiveReplayOnConnect(
		mode: 'watch' | 'attach',
		runId?: RunId,
		options?: ReplayOnConnectOptions,
	): ReplayOnConnectOptions | undefined {
		// If explicit options provided, use them
		if (options) {
			return options;
		}

		// Default for attach mode with runId: replay that run (bounded)
		if (mode === 'attach' && runId) {
			return { scope: 'run', runId };
		}

		// Default for watch mode: no replay on initial connect
		return undefined;
	}

	/**
	 * Build replay from a since seq (reconnect scenario).
	 */
	private buildReplayFromSeq(
		projectId: ProjectId,
		sinceSeq: number,
		mode: 'watch' | 'attach',
		runId?: RunId,
		streamId?: string,
	): { replay?: ReplayEntry[]; replayInfo?: ReplayInfo } {
		const cached = this.eventCache.get(projectId) ?? [];

		const missed = cached.filter((e) => {
			if (e.seq <= sinceSeq) return false;
			if (this.isInternalRun(e.runId)) return false;
			// For attach mode, only include events for the subscribed run
			if (mode === 'attach' && runId) {
				if (e.runId !== runId) return false;
			}
			// For session streams, filter by sessionId in the event
			// Note: events in cache may have sessionId in trace or we check the run
			if (streamId && streamId !== 'main') {
				// Get sessionId from event trace if available
				const eventSessionId = (e.event as { sessionId?: string })?.sessionId;
				if (eventSessionId && eventSessionId !== streamId) return false;
			}
			return true;
		});

		if (missed.length === 0) {
			return {};
		}

		// Sort by seq ascending
		missed.sort((a, b) => a.seq - b.seq);

		const replay = missed.map((e) => ({
			seq: e.seq,
			runId: e.runId,
			event: e.event,
		}));

		// Check if truncated (if requested seq is older than our oldest cached event)
		const oldestCachedSeq = cached.length > 0 ? Math.min(...cached.map((e) => e.seq)) : 0;
		const truncated = sinceSeq < oldestCachedSeq;

		return {
			replay,
			replayInfo: {
				truncated,
				oldestSeq: replay.length > 0 ? replay[0].seq : undefined,
			},
		};
	}

	/**
	 * Build replay from replayOnConnect options (initial connect scenario).
	 */
	private buildReplayFromOptions(
		projectId: ProjectId,
		options: ReplayOnConnectOptions,
		focusedRunId?: RunId,
	): { replay?: ReplayEntry[]; replayInfo?: ReplayInfo } {
		const cached = this.eventCache.get(projectId) ?? [];
		if (cached.length === 0) {
			return {};
		}

		// Treat maxEvents <= 0 as an explicit disable escape hatch.
		if (typeof options.maxEvents === 'number' && Number.isFinite(options.maxEvents)) {
			if (options.maxEvents <= 0) return {};
		}

		// Determine which runId to filter by based on scope
		let targetRunId: RunId | undefined;

		switch (options.scope) {
			case 'run':
				targetRunId = options.runId;
				break;
			case 'last_run_completed':
				targetRunId = this.getLastCompletedRunId(projectId);
				break;
			case 'focused_run': {
				// Prefer the snapshot's focused run (computed once in buildSnapshot).
				if (focusedRunId) {
					targetRunId = focusedRunId;
					break;
				}
				// Fallback: compute a focused run from run summaries.
				const runs = this.getRunSummaries(projectId);
				const awaitingRun = runs.find((r) => r.status === 'awaiting_permission');
				const runningRun = runs.find((r) => r.status === 'running');
				const queuedRun = runs.find((r) => r.status === 'queued');
				targetRunId = awaitingRun?.runId ?? runningRun?.runId ?? queuedRun?.runId ?? runs[0]?.runId;
				break;
			}
			case 'none':
				return {};
		}

		if (!targetRunId) {
			// No target run found (e.g., no completed runs yet for last_run_completed)
			return {};
		}
		if (this.isInternalRun(targetRunId)) {
			return {};
		}

		// Filter cached events for the target run
		const filtered = cached.filter((e) => e.runId === targetRunId);

		if (filtered.length === 0) {
			return {};
		}

		// Filter preserves insertion order; seq is monotonic, so this is already ascending.

		// Apply maxEvents limit if specified
		const requestedMaxEvents =
			typeof options.maxEvents === 'number' && Number.isFinite(options.maxEvents)
				? Math.floor(options.maxEvents)
				: undefined;
		const maxEvents = Math.min(
			this.maxEventsPerSpace,
			requestedMaxEvents ?? this.maxEventsPerSpace,
		);
		const truncated = filtered.length > maxEvents;
		const limited = truncated ? filtered.slice(-maxEvents) : filtered;
		if (limited.length === 0) return {};

		const replay = limited.map((e) => ({
			seq: e.seq,
			runId: e.runId,
			event: e.event,
		}));

		return {
			replay,
			replayInfo: {
				truncated,
				oldestSeq: replay.length > 0 ? replay[0].seq : undefined,
			},
		};
	}

	private isInternalRun(runId?: RunId): boolean {
		if (!runId) return false;
		return this.getRunMeta?.(runId)?.visibility === 'internal';
	}

	/**
	 * Get all subscribers for a space.
	 */
	getSubscribersForSpace(projectId: ProjectId): Subscription[] {
		const result: Subscription[] = [];
		for (const subs of this.subscriptions.values()) {
			for (const sub of subs) {
				if (sub.projectId === projectId) {
					result.push(sub);
				}
			}
		}
		for (const sub of this.externalSubscriptions.values()) {
			if (sub.projectId === projectId) {
				result.push(sub);
			}
		}
		return result;
	}

	/**
	 * Check if a space has any subscribers.
	 */
	hasSubscribers(projectId: ProjectId): boolean {
		for (const subs of this.subscriptions.values()) {
			for (const sub of subs) {
				if (sub.projectId === projectId) {
					return true;
				}
			}
		}
		for (const sub of this.externalSubscriptions.values()) {
			if (sub.projectId === projectId) {
				return true;
			}
		}
		return false;
	}
}
