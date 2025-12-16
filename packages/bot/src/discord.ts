import type {
	MessageState,
	PermissionRequestPayload,
	PostToolUsePayload,
	PreToolUsePayload,
	StopPayloadWithResponse,
} from '@rex/shared';
import type { Client, Message, TextChannel } from 'discord.js';
import { ProgressMessage } from './progress-message.js';
import type { StateManager } from './state.js';

// Discord message limit
const MAX_MESSAGE_LENGTH = 2000;

export class MessageUpdater {
	private progressMessages: Map<string, ProgressMessage> = new Map();

	constructor(
		private discord: Client,
		private state: StateManager,
	) {}

	/**
	 * Get or create a ProgressMessage for a project
	 */
	private async getProgressMessage(projectId: string): Promise<ProgressMessage | null> {
		// Check cache first
		let pm = this.progressMessages.get(projectId);
		if (pm) return pm;

		// Load from state
		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return null;

		// Restore from persisted state or create new
		if (msgState.progressState) {
			pm = ProgressMessage.fromState(this.discord, msgState.progressState);
		} else {
			pm = new ProgressMessage(this.discord, {
				channelId: msgState.channelId,
				initialMessageId: msgState.replyMessageId,
			});
		}

		this.progressMessages.set(projectId, pm);
		return pm;
	}

	/**
	 * Persist ProgressMessage state
	 */
	private async saveProgressState(projectId: string, pm: ProgressMessage): Promise<void> {
		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return;

		msgState.progressState = pm.toState();
		msgState.updatedAt = new Date().toISOString();
		await this.state.setMessageState(projectId, msgState);
	}

	/**
	 * Update Discord message to show a tool is starting.
	 */
	async showToolStarting(projectId: string, payload: PreToolUsePayload): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		if (!pm) return;

		// Add entry for this tool
		pm.addEntry(payload.tool_use_id, payload.tool_name, 'running');
		pm.setStatus('⏳ Processing...');

		await this.saveProgressState(projectId, pm);
	}

	/**
	 * Update Discord message to show a tool completed.
	 */
	async showToolCompleted(projectId: string, payload: PostToolUsePayload): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		if (!pm) return;

		// Update the entry with summary and completed status
		const summary = this.summarizeTool(payload);
		pm.updateEntry(payload.tool_use_id, {
			text: summary,
			status: 'completed',
		});

		await this.saveProgressState(projectId, pm);
	}

	/**
	 * Show permission request with reaction buttons.
	 */
	async showPermissionRequest(projectId: string, payload: PermissionRequestPayload): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		if (!pm) return;

		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return;

		msgState.status = 'awaiting_permission';
		pm.setStatus(`**⚠️ Permission requested for ${payload.tool_name}**`);

		await this.saveProgressState(projectId, pm);
		await this.state.setMessageState(projectId, msgState);

		// Add reactions for approval/denial/always-approve
		// ✅ = approve once, 🔓 = always approve (session-only), ❌ = deny
		const message = await this.getMessage(msgState);
		if (message) {
			try {
				await message.react('✅');
				await message.react('🔓');
				await message.react('❌');
			} catch (error) {
				console.error('[rex] Failed to add reactions:', error);
			}
		}
	}

	/**
	 * Show final response from Claude.
	 */
	async showFinalResponse(projectId: string, payload: StopPayloadWithResponse): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return;

		msgState.status = 'completed';
		msgState.updatedAt = new Date().toISOString();

		// Finalize the progress message
		if (pm) {
			await pm.finalize('✅ Complete');
			await this.saveProgressState(projectId, pm);
		}

		await this.state.setMessageState(projectId, msgState);

		// Send final response as new message(s)
		if (payload.assistant_response) {
			await this.sendResponse(msgState.channelId, payload.assistant_response);
		}

		// Clean up cached progress message
		this.progressMessages.delete(projectId);
	}

	/**
	 * Send a response as one or more messages (handling 2000 char limit).
	 */
	private async sendResponse(channelId: string, response: string): Promise<void> {
		try {
			const channel = (await this.discord.channels.fetch(channelId)) as TextChannel;
			if (!channel) return;

			// Split into chunks if needed
			const chunks = this.splitMessage(response);
			for (const chunk of chunks) {
				await channel.send(chunk);
			}
		} catch (error) {
			console.error('[rex] Failed to send response:', error);
		}
	}

	/**
	 * Split a long message into chunks respecting Discord's limit.
	 */
	private splitMessage(content: string): string[] {
		const chunks: string[] = [];
		const maxLen = MAX_MESSAGE_LENGTH - 10; // Small buffer

		// Try to split on newlines for cleaner breaks
		let remaining = content;
		while (remaining.length > 0) {
			if (remaining.length <= maxLen) {
				chunks.push(remaining);
				break;
			}

			// Find a good break point (newline or space)
			let breakPoint = remaining.lastIndexOf('\n', maxLen);
			if (breakPoint < maxLen / 2) {
				breakPoint = remaining.lastIndexOf(' ', maxLen);
			}
			if (breakPoint < maxLen / 2) {
				breakPoint = maxLen; // Force break
			}

			chunks.push(remaining.slice(0, breakPoint));
			remaining = remaining.slice(breakPoint).trimStart();
		}

		return chunks;
	}

	/**
	 * Generate tool summary for display.
	 */
	private summarizeTool(payload: PostToolUsePayload): string {
		const { tool_name, tool_input } = payload;

		switch (tool_name) {
			case 'Read':
				return `Read ${tool_input.file_path || 'file'}`;
			case 'Write':
				return `Wrote ${tool_input.file_path || 'file'}`;
			case 'Edit':
				return `Edited ${tool_input.file_path || 'file'}`;
			case 'Bash': {
				const cmd = String(tool_input.command || '').slice(0, 50);
				return `Ran: ${cmd}${cmd.length >= 50 ? '...' : ''}`;
			}
			case 'Glob':
				return `Found files matching ${tool_input.pattern || '*'}`;
			case 'Grep':
				return `Searched for "${tool_input.pattern || ''}"`;
			case 'Task':
				return `Spawned agent: ${tool_input.description || 'task'}`;
			default:
				return tool_name;
		}
	}

	/**
	 * Get the Discord message object for editing.
	 * Returns the last message in the progress chain.
	 */
	private async getMessage(msgState: MessageState): Promise<Message | null> {
		try {
			const channel = (await this.discord.channels.fetch(msgState.channelId)) as TextChannel;
			if (!channel) return null;

			// Use progress state if available, otherwise fall back to replyMessageId
			const messageIds = msgState.progressState?.messageIds;
			const messageId = messageIds ? messageIds[messageIds.length - 1] : msgState.replyMessageId;

			const message = await channel.messages.fetch(messageId);
			return message || null;
		} catch {
			return null;
		}
	}
}
