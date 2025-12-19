import { randomUUID } from 'node:crypto';
import type {
	ControlPlaneSubscribeAck,
	Envelope,
	GatewayId,
	GatewaySubscribe,
	ProjectId,
	RenderFrame,
	RunId,
	UiHandle,
} from '@rex/shared';
import { createLogger } from '@rex/shared';

const log = createLogger({ component: 'control-plane' });

interface Subscription {
	gatewayId: GatewayId;
	projectId: ProjectId;
	mode: 'watch' | 'attach';
	runId?: RunId;
	streamId: string;
}

interface CachedFrame {
	frame: RenderFrame;
	originUi: UiHandle;
	cachedAt: number;
}

type SendToGateway = (gatewayId: GatewayId, env: Envelope) => void;

const MAX_FRAMES_PER_PROJECT = 50;

export class RenderHub {
	private readonly subscriptions = new Map<GatewayId, Subscription[]>();
	private readonly frameCache = new Map<string, CachedFrame>();

	constructor(private readonly sendToGateway: SendToGateway) {}

	private cacheKey(projectId: ProjectId, runId: RunId): string {
		return `${projectId}:${runId}`;
	}

	subscribe(gatewayId: GatewayId, sub: GatewaySubscribe): void {
		const streamId = sub.streamId ?? 'main';
		const subscription: Subscription = {
			gatewayId,
			projectId: sub.projectId,
			mode: sub.mode,
			runId: sub.runId,
			streamId,
		};

		const existing = this.subscriptions.get(gatewayId) ?? [];
		const filtered = existing.filter(
			(s) => !(s.projectId === sub.projectId && s.streamId === streamId),
		);
		filtered.push(subscription);
		this.subscriptions.set(gatewayId, filtered);

		log.info('render-hub.subscribe', {
			message: `Gateway subscribed: ${gatewayId} -> ${sub.projectId} (${sub.mode})`,
			trace: { gatewayId, projectId: sub.projectId },
			data: { mode: sub.mode, runId: sub.runId, streamId },
		});

		const ack: ControlPlaneSubscribeAck = {
			projectId: sub.projectId,
			mode: sub.mode,
			runId: sub.runId,
			streamId,
		};

		if (sub.wantSnapshot !== false) {
			const snapshot = this.getSnapshot(sub.projectId, sub.mode, sub.runId);
			if (snapshot) {
				ack.snapshot = snapshot;
				ack.runId = snapshot.runId;
			}
		}

		this.sendToGateway(gatewayId, {
			v: 1,
			id: randomUUID(),
			ts: Date.now(),
			type: 'cp.subscribe.ack',
			trace: { gatewayId, projectId: sub.projectId },
			payload: ack,
		});
	}

	unsubscribe(gatewayId: GatewayId, projectId?: ProjectId): void {
		if (!projectId) {
			this.subscriptions.delete(gatewayId);
			log.debug('render-hub.unsubscribe', {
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
		log.debug('render-hub.unsubscribe', {
			message: `Gateway unsubscribed: ${gatewayId} from ${projectId}`,
			trace: { gatewayId, projectId },
		});
	}

	cacheFrame(ui: UiHandle, frame: RenderFrame): void {
		const key = this.cacheKey(frame.projectId, frame.runId);
		this.frameCache.set(key, {
			frame,
			originUi: ui,
			cachedAt: Date.now(),
		});

		this.evictOldFrames(frame.projectId);
	}

	private evictOldFrames(projectId: ProjectId): void {
		const projectFrames: Array<{ key: string; cachedAt: number }> = [];
		for (const [key, cached] of this.frameCache.entries()) {
			if (key.startsWith(`${projectId}:`)) {
				projectFrames.push({ key, cachedAt: cached.cachedAt });
			}
		}

		if (projectFrames.length > MAX_FRAMES_PER_PROJECT) {
			projectFrames.sort((a, b) => a.cachedAt - b.cachedAt);
			const toEvict = projectFrames.slice(0, projectFrames.length - MAX_FRAMES_PER_PROJECT);
			for (const { key } of toEvict) {
				this.frameCache.delete(key);
			}
		}
	}

	private getSnapshot(
		projectId: ProjectId,
		mode: 'watch' | 'attach',
		runId?: RunId,
	): RenderFrame | undefined {
		if (mode === 'attach' && runId) {
			const cached = this.frameCache.get(this.cacheKey(projectId, runId));
			return cached?.frame;
		}

		// Watch mode: find best frame for project
		let best: CachedFrame | undefined;
		const phasePriority: Record<string, number> = {
			permission: 4,
			progress: 3,
			queued: 2,
			final: 1,
			error: 0,
		};

		for (const [key, cached] of this.frameCache.entries()) {
			if (!key.startsWith(`${projectId}:`)) continue;

			if (!best) {
				best = cached;
				continue;
			}

			const bestPriority = phasePriority[best.frame.phase] ?? 0;
			const cachedPriority = phasePriority[cached.frame.phase] ?? 0;

			if (cachedPriority > bestPriority) {
				best = cached;
			} else if (cachedPriority === bestPriority && cached.frame.updatedAt > best.frame.updatedAt) {
				best = cached;
			}
		}

		return best?.frame;
	}

	broadcastRender(originUi: UiHandle, frame: RenderFrame, opts?: { mustAck?: boolean }): void {
		this.cacheFrame(originUi, frame);

		for (const [gatewayId, subs] of this.subscriptions.entries()) {
			for (const sub of subs) {
				if (sub.projectId !== frame.projectId) continue;

				if (sub.mode === 'attach' && sub.runId && sub.runId !== frame.runId) {
					continue;
				}

				if (sub.gatewayId === originUi.gatewayId) {
					continue;
				}

				const subscriberUi: UiHandle = {
					gatewayId: sub.gatewayId,
					kind: 'stream',
					id: sub.streamId,
				};

				this.sendToGateway(gatewayId, {
					v: 1,
					id: randomUUID(),
					ts: Date.now(),
					type: 'cp.render',
					trace: {
						gatewayId: sub.gatewayId,
						projectId: frame.projectId,
						runId: frame.runId,
					},
					payload: {
						ui: subscriberUi,
						frame,
						mustAck: opts?.mustAck,
					},
				});

				log.debug('render-hub.broadcast', {
					message: `Broadcast to subscriber: ${gatewayId}`,
					trace: { gatewayId, projectId: frame.projectId, runId: frame.runId },
					data: { phase: frame.phase, streamId: sub.streamId },
				});
			}
		}
	}

	getSubscribersForProject(projectId: ProjectId): Subscription[] {
		const result: Subscription[] = [];
		for (const subs of this.subscriptions.values()) {
			for (const sub of subs) {
				if (sub.projectId === projectId) {
					result.push(sub);
				}
			}
		}
		return result;
	}
}
