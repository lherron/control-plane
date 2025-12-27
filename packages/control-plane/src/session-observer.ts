import type { ProjectId } from '@lherron/shared';

export class SessionObserver {
	private readonly bySessionId = new Map<string, ProjectId>();
	private readonly bySpace = new Map<
		ProjectId,
		{ sessionId?: string; transcriptPath?: string }
	>();

	observe(projectId: ProjectId, hook: unknown): void {
		if (!hook || typeof hook !== 'object') return;
		const payload = hook as Record<string, unknown>;
		const sessionId = typeof payload.session_id === 'string' ? payload.session_id : undefined;
		const transcriptPath =
			typeof payload.transcript_path === 'string' ? payload.transcript_path : undefined;

		const current = this.bySpace.get(projectId) ?? {};
		const next = {
			...current,
			...(sessionId ? { sessionId } : {}),
			...(transcriptPath ? { transcriptPath } : {}),
		};
		this.bySpace.set(projectId, next);
		if (sessionId) this.bySessionId.set(sessionId, projectId);
	}

	resolveBySessionId(sessionId: string): ProjectId | undefined {
		return this.bySessionId.get(sessionId);
	}

	getTranscriptPath(projectId: ProjectId): string | undefined {
		return this.bySpace.get(projectId)?.transcriptPath;
	}
}
