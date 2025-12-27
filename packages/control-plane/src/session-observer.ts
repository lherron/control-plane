import type { SpaceId } from '@lherron/shared';

export class SessionObserver {
	private readonly bySessionId = new Map<string, SpaceId>();
	private readonly bySpace = new Map<
		SpaceId,
		{ sessionId?: string; transcriptPath?: string }
	>();

	observe(spaceId: SpaceId, hook: unknown): void {
		if (!hook || typeof hook !== 'object') return;
		const payload = hook as Record<string, unknown>;
		const sessionId = typeof payload.session_id === 'string' ? payload.session_id : undefined;
		const transcriptPath =
			typeof payload.transcript_path === 'string' ? payload.transcript_path : undefined;

		const current = this.bySpace.get(spaceId) ?? {};
		const next = {
			...current,
			...(sessionId ? { sessionId } : {}),
			...(transcriptPath ? { transcriptPath } : {}),
		};
		this.bySpace.set(spaceId, next);
		if (sessionId) this.bySessionId.set(sessionId, spaceId);
	}

	resolveBySessionId(sessionId: string): SpaceId | undefined {
		return this.bySessionId.get(sessionId);
	}

	getTranscriptPath(spaceId: SpaceId): string | undefined {
		return this.bySpace.get(spaceId)?.transcriptPath;
	}
}
