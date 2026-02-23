import type { ProjectId, SessionId } from '@lherron/shared';

interface WakeEntry {
	projectId: ProjectId;
	sessionId: SessionId;
	reasons: Set<string>;
	timer: ReturnType<typeof setTimeout> | null;
}

export interface HeartbeatWakeRequest {
	projectId: ProjectId;
	sessionId: SessionId;
	reason: string;
}

export class HeartbeatWake {
	private readonly entries = new Map<string, WakeEntry>();

	constructor(
		private readonly flush: (request: {
			projectId: ProjectId;
			sessionId: SessionId;
			reasons: string[];
		}) => Promise<void>,
		private readonly maxJitterMs = 250,
	) {}

	request(options: HeartbeatWakeRequest): void {
		const key = `${options.projectId}:${options.sessionId}`;
		let entry = this.entries.get(key);
		if (!entry) {
			entry = {
				projectId: options.projectId,
				sessionId: options.sessionId,
				reasons: new Set<string>(),
				timer: null,
			};
			this.entries.set(key, entry);
		}

		entry.reasons.add(options.reason);
		if (entry.timer) return;

		const delay = this.maxJitterMs > 0 ? Math.floor(Math.random() * (this.maxJitterMs + 1)) : 0;
		entry.timer = setTimeout(() => {
			void this.flushEntry(key);
		}, delay);
	}

	stop(): void {
		for (const entry of this.entries.values()) {
			if (entry.timer) {
				clearTimeout(entry.timer);
			}
		}
		this.entries.clear();
	}

	private async flushEntry(key: string): Promise<void> {
		const entry = this.entries.get(key);
		if (!entry) return;
		this.entries.delete(key);
		if (entry.timer) {
			clearTimeout(entry.timer);
		}
		await this.flush({
			projectId: entry.projectId,
			sessionId: entry.sessionId,
			reasons: [...entry.reasons],
		});
	}
}
