import type { Binding } from '@lherron/shared';

export function conversationKey(b: {
	kind: string;
	workspaceId?: string;
	channelId?: string;
	threadId?: string;
}): string {
	return [b.kind, b.workspaceId ?? '', b.channelId ?? '', b.threadId ?? ''].join(':');
}

export class BindingIndex {
	private byKey = new Map<string, Binding>();

	replaceAll(bindings: Binding[]): void {
		this.byKey = new Map(bindings.map((b) => [conversationKey(b.conversation), b]));
	}

	getProjectIdFor(conversation: {
		kind: string;
		workspaceId?: string;
		channelId?: string;
		threadId?: string;
	}): string | undefined {
		return this.getBindingFor(conversation)?.projectId;
	}

	getBindingFor(conversation: {
		kind: string;
		workspaceId?: string;
		channelId?: string;
		threadId?: string;
	}): Binding | undefined {
		const exact = this.byKey.get(conversationKey(conversation));
		if (exact) return exact;
		if (!conversation.threadId) return undefined;
		return this.byKey.get(
			conversationKey({
				...conversation,
				threadId: undefined,
			}),
		);
	}

	getBoundChannelIds(): Set<string> {
		const channelIds = new Set<string>();
		for (const binding of this.byKey.values()) {
			if (binding.conversation.channelId) {
				channelIds.add(binding.conversation.channelId);
			}
		}
		return channelIds;
	}

	getChannelForProject(projectId: string): string | undefined {
		for (const binding of this.byKey.values()) {
			if (binding.projectId === projectId && binding.conversation.channelId) {
				return binding.conversation.channelId;
			}
		}
		return undefined;
	}
}
