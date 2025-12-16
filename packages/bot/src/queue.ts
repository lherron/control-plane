import type { ProjectConfig, QueuedMessage } from '@rex/shared';
import type { SessionManager } from './sessions.js';

export class MessageQueue {
	private projectConfigs: Map<string, ProjectConfig> = new Map();

	constructor(private sessions: SessionManager) {}

	/**
	 * Send a message to Claude via tmux immediately.
	 * No queuing - tmux/Claude Code handles its own input buffering.
	 */
	async enqueue(message: QueuedMessage, project: ProjectConfig): Promise<void> {
		const { projectId } = message;

		// Store project config for later use
		this.projectConfigs.set(projectId, project);

		console.log(`[rex] Sending message for ${projectId}`);

		try {
			// Ensure tmux session exists
			await this.sessions.ensureSession(project);

			// Build the message content
			let content = message.content;

			// Add attachment paths if any
			if (message.attachmentPaths.length > 0) {
				content += `\n\nAttachments:\n${message.attachmentPaths.map((p) => `- ${p}`).join('\n')}`;
			}

			// Send to Claude via tmux
			await this.sessions.sendMessage(project, content);

			console.log(`[rex] Sent message to Claude for ${projectId}`);
		} catch (error) {
			console.error(`[rex] Failed to send message for ${projectId}:`, error);
		}
	}

	/**
	 * No-op for backwards compatibility with event handler.
	 */
	markComplete(_projectId: string): void {
		// No longer needed - kept for API compatibility
	}

	/**
	 * Always returns false - no longer tracking processing state.
	 */
	isProcessing(_projectId: string): boolean {
		return false;
	}
}
