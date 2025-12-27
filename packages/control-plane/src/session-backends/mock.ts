import type {
	AttachmentRef,
	SpaceConfig,
	SpaceId,
	SessionBackend,
	SessionStatus,
} from '@lherron/shared';

export class MockSessionBackend implements SessionBackend {
	private readonly started = new Set<SpaceId>();
	private readonly prompts = new Map<SpaceId, string[]>();

	async ensureStarted(space: SpaceConfig): Promise<void> {
		this.started.add(space.spaceId);
	}

	async restart(spaceId: SpaceId): Promise<void> {
		this.started.delete(spaceId);
		this.prompts.delete(spaceId);
	}

	async status(spaceId: SpaceId): Promise<SessionStatus> {
		return {
			spaceId,
			healthy: this.started.has(spaceId),
			backendKind: 'mock',
			lastSeenAt: Date.now(),
		};
	}

	async sendUserPrompt(
		spaceId: SpaceId,
		text: string,
		opts?: { attachments?: AttachmentRef[]; runId?: string },
	): Promise<void> {
		const list = this.prompts.get(spaceId) ?? [];
		list.push(text);
		this.prompts.set(spaceId, list);
		void opts;
	}

	getPrompts(spaceId: SpaceId): string[] {
		return this.prompts.get(spaceId) ?? [];
	}
}
