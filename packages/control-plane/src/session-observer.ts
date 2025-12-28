import type { ProjectId } from '@lherron/shared';

export class SessionObserver {
	private readonly bySessionId = new Map<string, ProjectId>();
	private readonly bySpace = new Map<ProjectId, { sessionId?: string; transcriptPath?: string }>();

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

	/**
	 * Remove a session from the observer when it's archived or deleted.
	 * This prevents unbounded memory growth.
	 */
	remove(sessionId: string): void {
		const projectId = this.bySessionId.get(sessionId);
		if (projectId) {
			this.bySessionId.delete(sessionId);
			// Only remove from bySpace if this session was the current one
			const spaceData = this.bySpace.get(projectId);
			if (spaceData?.sessionId === sessionId) {
				this.bySpace.delete(projectId);
			}
		}
	}

	/**
	 * Remove all sessions associated with a project.
	 * Used when a project is deleted.
	 */
	removeByProject(projectId: ProjectId): void {
		const spaceData = this.bySpace.get(projectId);
		if (spaceData?.sessionId) {
			this.bySessionId.delete(spaceData.sessionId);
		}
		this.bySpace.delete(projectId);
	}

	resolveBySessionId(sessionId: string): ProjectId | undefined {
		return this.bySessionId.get(sessionId);
	}

	getTranscriptPath(projectId: ProjectId): string | undefined {
		return this.bySpace.get(projectId)?.transcriptPath;
	}

	/**
	 * Get current size of observer maps for monitoring.
	 */
	getStats(): { sessionCount: number; projectCount: number } {
		return {
			sessionCount: this.bySessionId.size,
			projectCount: this.bySpace.size,
		};
	}
}
