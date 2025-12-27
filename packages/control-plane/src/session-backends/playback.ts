import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type {
	AttachmentRef,
	SpaceConfig,
	SpaceId,
	SessionBackend,
	SessionStatus,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { HookEventBus } from '../hook-event-bus.js';
import type { RecordingsRepository } from '../recordings/repository.js';
import type { TapeEventV1 } from '../recordings/types.js';

const log = createLogger({ component: 'control-plane' });

interface TapeSegment {
	events: TapeEventV1[];
}

interface PlaybackState {
	recordingId: string;
	segments: TapeSegment[];
	nextSegmentIdx: number;
	speed: number;
	maxDelayMs: number;
	loop: boolean;
	running: boolean;
	lastSeenAt?: number;
}

function safeNumber(input: unknown, fallback: number): number {
	return typeof input === 'number' && Number.isFinite(input) ? input : fallback;
}

function loadTapeEvents(path: string): TapeEventV1[] {
	const raw = readFileSync(path, 'utf-8');
	const lines = raw.split('\n').filter(Boolean);
	const events: TapeEventV1[] = [];
	for (const line of lines) {
		try {
			const parsed = JSON.parse(line) as TapeEventV1;
			if (!parsed || parsed.v !== 1) continue;
			if (typeof parsed.seq !== 'number') continue;
			events.push(parsed);
		} catch {
			// ignore malformed lines
		}
	}
	events.sort((a, b) => a.seq - b.seq);
	return events;
}

function segmentByStop(events: TapeEventV1[]): TapeSegment[] {
	const segments: TapeSegment[] = [];
	let current: TapeEventV1[] = [];
	let currentHasStop = false;

	const flush = () => {
		if (current.length === 0) return;
		if (!currentHasStop) return;
		segments.push({ events: current });
		current = [];
		currentHasStop = false;
	};

	for (const ev of events) {
		const hook = ev.hook;
		const hookEventName =
			hook && typeof hook === 'object'
				? (hook as Record<string, unknown>).hook_event_name
				: undefined;

		// If the previous segment already completed (Stop), treat the next prompt/tool start
		// as the beginning of the next segment and flush before adding this event.
		if (
			currentHasStop &&
			(hookEventName === 'UserPromptSubmit' || hookEventName === 'PreToolUse')
		) {
			flush();
		}

		current.push(ev);
		if (hookEventName === 'Stop') currentHasStop = true;
	}
	flush();
	return segments;
}

function eventTimeMs(ev: TapeEventV1): number {
	return safeNumber(ev.meta?.ts, ev.capturedAt);
}

export class PlaybackSessionBackend implements SessionBackend {
	private readonly stateBySpace = new Map<SpaceId, PlaybackState>();

	constructor(
		private readonly getSpace: (spaceId: SpaceId) => SpaceConfig | undefined,
		private readonly hookEventBus: HookEventBus,
		private readonly recordings: RecordingsRepository,
	) {}

	async ensureStarted(space: SpaceConfig): Promise<void> {
		const backend = space.sessionBackend;
		if (!backend || backend.kind !== 'playback') {
			throw new Error(`Space ${space.spaceId} is not configured for playback`);
		}

		const recordingId = backend.recordingId;
		const existing = this.stateBySpace.get(space.spaceId);
		if (existing?.recordingId === recordingId) return;

		const eventsPath = this.recordings.eventsPath(recordingId);
		const tapeEvents = loadTapeEvents(eventsPath);
		const segments = segmentByStop(tapeEvents);
		if (segments.length === 0) {
			throw new Error(`Recording ${recordingId} has no events`);
		}

		const speed = Math.max(0.1, safeNumber(backend.speed, 4));
		const maxDelayMs = Math.max(0, safeNumber(backend.maxDelayMs, 1500));
		const loop = Boolean(backend.loop);

		this.stateBySpace.set(space.spaceId, {
			recordingId,
			segments,
			nextSegmentIdx: 0,
			speed,
			maxDelayMs,
			loop,
			running: false,
			lastSeenAt: Date.now(),
		});
	}

	async restart(spaceId: SpaceId, reason?: string): Promise<void> {
		const space = this.requireSpace(spaceId);
		await this.ensureStarted(space);
		const st = this.stateBySpace.get(spaceId);
		if (st) st.nextSegmentIdx = 0;
		void reason;
	}

	async status(spaceId: SpaceId): Promise<SessionStatus> {
		const st = this.stateBySpace.get(spaceId);
		return {
			spaceId,
			healthy: Boolean(st),
			backendKind: 'playback',
			lastSeenAt: st?.lastSeenAt ?? undefined,
		};
	}

	async sendUserPrompt(
		spaceId: SpaceId,
		_text: string,
		opts?: { attachments?: AttachmentRef[]; runId?: string },
	): Promise<void> {
		void opts;
		const space = this.requireSpace(spaceId);
		await this.ensureStarted(space);
		const st = this.stateBySpace.get(spaceId);
		if (!st) throw new Error(`Playback state not initialized for space ${spaceId}`);
		if (st.running) throw new Error(`Playback already running for space ${spaceId}`);

		const idx = st.nextSegmentIdx;
		let segment = st.segments[idx];
		if (!segment) {
			if (!st.loop) {
				throw new Error(`No more segments to play for recording ${st.recordingId}`);
			}
			st.nextSegmentIdx = 0;
			segment = st.segments[0];
		}

		st.nextSegmentIdx += 1;
		st.running = true;
		st.lastSeenAt = Date.now();

		void this.replay(spaceId, st, segment).finally(() => {
			const latest = this.stateBySpace.get(spaceId);
			if (latest) {
				latest.running = false;
				latest.lastSeenAt = Date.now();
			}
		});
	}

	private async replay(
		spaceId: SpaceId,
		st: PlaybackState,
		segment: TapeSegment,
	): Promise<void> {
		let prevT: number | undefined;
		for (const ev of segment.events) {
			const t = eventTimeMs(ev);
			if (prevT !== undefined) {
				const dt = Math.max(0, t - prevT);
				const scaled = Math.floor(dt / st.speed);
				const wait = Math.min(scaled, st.maxDelayMs);
				if (wait > 0) await delay(wait);
			}
			prevT = t;
			st.lastSeenAt = Date.now();

			if (!ev.hook || typeof ev.hook !== 'object') continue;
			const hookObj = ev.hook as Record<string, unknown>;
			const hookEventName =
				typeof hookObj.hook_event_name === 'string' ? hookObj.hook_event_name : undefined;

			// For Stop hooks with recorded derived output, prefer it and avoid reading transcripts.
			if (hookEventName === 'Stop' && ev.derived?.lastResponse) {
				const rewritten = { ...hookObj, last_response: ev.derived.lastResponse };
				(rewritten as Record<string, unknown>).transcript_path = undefined;
				this.hookEventBus.emitHook(spaceId, rewritten);
				continue;
			}

			this.hookEventBus.emitHook(spaceId, hookObj);
		}

		log.info('playback.segment.done', {
			message: 'Playback segment completed',
			trace: { spaceId },
			data: { recordingId: st.recordingId },
		});
	}

	private requireSpace(spaceId: SpaceId): SpaceConfig {
		const space = this.getSpace(spaceId);
		if (!space) throw new Error(`Unknown spaceId: ${spaceId}`);
		return space;
	}
}
