import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunKind,
	SessionBackend,
	SessionBackendKind,
	SessionStatus,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';

export class MockSessionBackend implements SessionBackend {
	private readonly started = new Set<ProjectId>();
	private readonly prompts = new Map<ProjectId, string[]>();

	async ensureStarted(space: ProjectConfig): Promise<void> {
		this.started.add(space.projectId);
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
			lastSeenAt: Date.now(),
		};
	}

	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: {
			attachments?: AttachmentRef[];
			env?: Record<string, string>;
			runId?: string;
			sessionId?: string;
			workItemId?: WorkItemId;
			kind?: RunKind;
			role?: WorkItemRoleName;
			model?: string;
			backendKind?: SessionBackendKind;
			aspTargetName?: string;
			traceId?: string;
		},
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
