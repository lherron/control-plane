import type { ProgressEntry, ProgressMessageState } from '@rex/shared';
import type { Client, TextChannel } from 'discord.js';

/**
 * Discord's hard limit for message content
 */
const MAX_MESSAGE_LENGTH = 2000;

/**
 * Start a new message when we reach this threshold.
 * Leaves buffer for status line and "continued" indicator.
 */
const OVERFLOW_THRESHOLD = 1800;

/**
 * Minimum interval between message edits (ms) to avoid rate limits
 */
const MIN_EDIT_INTERVAL = 1000;

/**
 * Tool display icons
 */
const TOOL_ICONS: Record<string, string> = {
	Read: '📄',
	Write: '✏️',
	Edit: '✏️',
	Bash: '💻',
	Glob: '🔍',
	Grep: '🔍',
	WebFetch: '🌐',
	WebSearch: '🌐',
	Task: '🤖',
	default: '🔧',
};

function getToolIcon(toolName: string): string {
	return TOOL_ICONS[toolName] || TOOL_ICONS.default;
}

/**
 * Configuration for creating a ProgressMessage
 */
export interface ProgressMessageConfig {
	channelId: string;
	initialMessageId: string;
}

/**
 * ProgressMessage manages progressive Discord message updates with automatic
 * overflow handling. When content approaches Discord's 2000 character limit,
 * it automatically creates a new message to continue.
 *
 * This class is designed to be used by any event type (tool use, notifications,
 * etc.) and provides a generic interface for building progress displays.
 */
export class ProgressMessage {
	private discord: Client;
	private channelId: string;
	private messageIds: string[] = [];
	private entries: ProgressEntry[] = [];
	private statusLine: string | null = null;
	private isFinalized = false;

	// Rate limiting
	private lastEditTime = 0;
	private pendingUpdate: NodeJS.Timeout | null = null;
	private pendingResolvers: Array<() => void> = [];

	constructor(discord: Client, config: ProgressMessageConfig) {
		this.discord = discord;
		this.channelId = config.channelId;
		this.messageIds = [config.initialMessageId];
	}

	/**
	 * Restore a ProgressMessage from persisted state
	 */
	static fromState(discord: Client, state: ProgressMessageState): ProgressMessage {
		const pm = new ProgressMessage(discord, {
			channelId: state.channelId,
			initialMessageId: state.messageIds[0],
		});
		pm.messageIds = [...state.messageIds];
		pm.entries = [...state.entries];
		pm.statusLine = state.statusLine;
		pm.isFinalized = state.isFinalized;
		return pm;
	}

	/**
	 * Export state for persistence
	 */
	toState(): ProgressMessageState {
		return {
			channelId: this.channelId,
			messageIds: [...this.messageIds],
			entries: this.entries.map((e) => ({ ...e })),
			statusLine: this.statusLine,
			isFinalized: this.isFinalized,
		};
	}

	/**
	 * Get all message IDs managed by this ProgressMessage
	 */
	getMessageIds(): string[] {
		return [...this.messageIds];
	}

	/**
	 * Add a new entry (e.g., tool starting)
	 */
	addEntry(id: string, toolName: string, status: 'pending' | 'running' = 'running'): void {
		this.entries.push({
			id,
			icon: getToolIcon(toolName),
			text: toolName,
			status,
		});
		this.scheduleUpdate();
	}

	/**
	 * Update an existing entry (e.g., tool completed)
	 */
	updateEntry(id: string, updates: Partial<Pick<ProgressEntry, 'text' | 'status'>>): void {
		const entry = this.entries.find((e) => e.id === id);
		if (entry) {
			if (updates.text !== undefined) entry.text = updates.text;
			if (updates.status !== undefined) entry.status = updates.status;
			this.scheduleUpdate();
		}
	}

	/**
	 * Update the most recent entry with a given name (fallback when ID isn't available)
	 */
	updateLastEntryByName(
		toolName: string,
		currentStatus: 'running',
		updates: Partial<Pick<ProgressEntry, 'text' | 'status'>>,
	): void {
		// Find most recent matching entry
		for (let i = this.entries.length - 1; i >= 0; i--) {
			const entry = this.entries[i];
			// Match by checking if the text starts with the tool name (since text may include summary)
			if (entry.text.startsWith(toolName) && entry.status === currentStatus) {
				if (updates.text !== undefined) entry.text = updates.text;
				if (updates.status !== undefined) entry.status = updates.status;
				this.scheduleUpdate();
				return;
			}
		}
	}

	/**
	 * Set the status line shown at the bottom
	 */
	setStatus(status: string | null): void {
		this.statusLine = status;
		this.scheduleUpdate();
	}

	/**
	 * Mark as finalized - no more updates expected
	 */
	async finalize(finalStatus?: string): Promise<void> {
		if (finalStatus) {
			this.statusLine = finalStatus;
		}
		this.isFinalized = true;

		// Cancel pending throttled update and do immediate final update
		if (this.pendingUpdate) {
			clearTimeout(this.pendingUpdate);
			this.pendingUpdate = null;
		}

		await this.doUpdate();

		// Resolve any pending promises
		for (const resolve of this.pendingResolvers) {
			resolve();
		}
		this.pendingResolvers = [];
	}

	/**
	 * Wait for any pending updates to complete
	 */
	async flush(): Promise<void> {
		if (!this.pendingUpdate) return;

		return new Promise((resolve) => {
			this.pendingResolvers.push(resolve);
		});
	}

	/**
	 * Schedule a throttled update
	 */
	private scheduleUpdate(): void {
		if (this.isFinalized) return;

		const now = Date.now();
		const timeSinceLastEdit = now - this.lastEditTime;

		// Clear existing pending update
		if (this.pendingUpdate) {
			clearTimeout(this.pendingUpdate);
		}

		const delay = Math.max(0, MIN_EDIT_INTERVAL - timeSinceLastEdit);

		this.pendingUpdate = setTimeout(async () => {
			this.pendingUpdate = null;
			await this.doUpdate();

			// Resolve any waiting flushes
			for (const resolve of this.pendingResolvers) {
				resolve();
			}
			this.pendingResolvers = [];
		}, delay);
	}

	/**
	 * Build the message content from entries and status
	 */
	private buildContent(): string {
		const lines: string[] = [];

		for (const entry of this.entries) {
			const statusIcon = this.getStatusIcon(entry.status);
			lines.push(`${entry.icon} ${statusIcon} ${entry.text}`);
		}

		if (this.statusLine) {
			if (lines.length > 0) lines.push('');
			lines.push(this.statusLine);
		}

		return lines.join('\n') || '⏳ Processing...';
	}

	private getStatusIcon(status: ProgressEntry['status']): string {
		switch (status) {
			case 'pending':
				return '○';
			case 'running':
				return '⏳';
			case 'completed':
				return '✓';
			case 'failed':
				return '✗';
		}
	}

	/**
	 * Perform the actual Discord message update
	 */
	private async doUpdate(): Promise<void> {
		this.lastEditTime = Date.now();

		const content = this.buildContent();
		const currentMessageId = this.messageIds[this.messageIds.length - 1];

		try {
			const channel = (await this.discord.channels.fetch(this.channelId)) as TextChannel;
			if (!channel) return;

			// Check if we need to overflow to a new message
			if (content.length > OVERFLOW_THRESHOLD && !this.isFinalized) {
				await this.handleOverflow(channel, content);
				return;
			}

			// Truncate if still over limit (shouldn't happen often with overflow)
			const safeContent =
				content.length > MAX_MESSAGE_LENGTH
					? `${content.slice(0, MAX_MESSAGE_LENGTH - 20)}\n\n... (truncated)`
					: content;

			const message = await channel.messages.fetch(currentMessageId);
			await message.edit(safeContent);
		} catch (error) {
			// Check if this is a content-too-long error
			if (this.isContentTooLongError(error)) {
				console.error('[rex] Message too long, attempting overflow recovery');
				await this.recoverFromOverflow();
			} else {
				console.error('[rex] Failed to edit message:', error);
			}
		}
	}

	/**
	 * Handle overflow by starting a new message
	 */
	private async handleOverflow(channel: TextChannel, _content: string): Promise<void> {
		const currentMessageId = this.messageIds[this.messageIds.length - 1];

		try {
			// Finalize the current message with what we have so far
			const currentMessage = await channel.messages.fetch(currentMessageId);

			// Build content for entries that fit in current message
			const { contentForCurrent, remainingEntryIndex } = this.splitEntriesForOverflow();

			// Update current message with truncated content + continuation notice
			const finalCurrentContent = contentForCurrent + '\n\n*(continued below...)*';
			await currentMessage.edit(finalCurrentContent);

			// Create new message for remaining entries
			const newMessage = await channel.send('⏳ Processing...');
			this.messageIds.push(newMessage.id);

			// Keep only entries from remainingEntryIndex onwards for the new message
			// Store the old entries' completion state but don't display them
			this.entries = this.entries.slice(remainingEntryIndex);

			// Update the new message
			const newContent = this.buildContent();
			await newMessage.edit(newContent);
		} catch (error) {
			console.error('[rex] Failed to handle overflow:', error);
		}
	}

	/**
	 * Split entries to determine what fits in current message vs overflow
	 */
	private splitEntriesForOverflow(): { contentForCurrent: string; remainingEntryIndex: number } {
		const lines: string[] = [];
		let remainingEntryIndex = 0;

		for (let i = 0; i < this.entries.length; i++) {
			const entry = this.entries[i];
			const statusIcon = this.getStatusIcon(entry.status);
			const line = `${entry.icon} ${statusIcon} ${entry.text}`;

			// Check if adding this line would exceed threshold
			const testContent = [...lines, line].join('\n');
			if (testContent.length > OVERFLOW_THRESHOLD - 50) {
				// Leave room for continuation notice
				remainingEntryIndex = i;
				break;
			}

			lines.push(line);
			remainingEntryIndex = i + 1;
		}

		return {
			contentForCurrent: lines.join('\n'),
			remainingEntryIndex,
		};
	}

	/**
	 * Check if an error is due to content being too long
	 */
	private isContentTooLongError(error: unknown): boolean {
		if (error && typeof error === 'object') {
			const err = error as { code?: number; message?: string };
			// Discord API error 50035 with BASE_TYPE_MAX_LENGTH
			if (err.code === 50035) return true;
			if (err.message?.includes('2000 or fewer')) return true;
			if (err.message?.includes('BASE_TYPE_MAX_LENGTH')) return true;
		}
		return false;
	}

	/**
	 * Attempt to recover from a content-too-long error
	 */
	private async recoverFromOverflow(): Promise<void> {
		try {
			const channel = (await this.discord.channels.fetch(this.channelId)) as TextChannel;
			if (!channel) return;

			await this.handleOverflow(channel, this.buildContent());
		} catch (error) {
			console.error('[rex] Failed to recover from overflow:', error);
		}
	}
}
