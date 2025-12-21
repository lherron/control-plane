import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	SessionBackend,
	SessionStatus,
} from '@rex/shared';

export class MockSessionBackend implements SessionBackend {
	private readonly started = new Set<ProjectId>();
	private readonly prompts = new Map<ProjectId, string[]>();

	async ensureStarted(project: ProjectConfig): Promise<void> {
		this.started.add(project.projectId);
	}

	async restart(projectId: ProjectId): Promise<void> {
		this.started.delete(projectId);
		this.prompts.delete(projectId);
	}

	async status(projectId: ProjectId): Promise<SessionStatus> {
		return {
			projectId,
			healthy: this.started.has(projectId),
			backendKind: 'mock',
			tmuxSession: this.started.has(projectId) ? 'mock' : undefined,
			lastSeenAt: Date.now(),
		};
	}

	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: { attachments?: AttachmentRef[]; runId?: string },
	): Promise<void> {
		const list = this.prompts.get(projectId) ?? [];
		list.push(text);
		this.prompts.set(projectId, list);
		void opts;
	}

	getPrompts(projectId: ProjectId): string[] {
		return this.prompts.get(projectId) ?? [];
	}
}
