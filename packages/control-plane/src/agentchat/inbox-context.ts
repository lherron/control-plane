/**
 * Inbox Context Builder for agentchat message processing.
 *
 * Builds the formatted context block for agentchat.inbox runs by:
 * 1. Draining unconsumed inbox messages for a session
 * 2. Formatting them with the guard prefix
 * 3. Marking them as consumed
 *
 * See specs/agentchat-cp-integration.md section 8.4 for full specification.
 */

import type { IAgentchatRepository } from '../repository-interfaces.js';
import type { MessageRow, SessionInboxRow } from './types.js';

// =============================================================================
// Constants
// =============================================================================

/** Default guard prefix for message formatting */
const DEFAULT_GUARD_PREFIX = '# [agentchat] ';

/** Default maximum content chars for injection */
const DEFAULT_MAX_INJECT_CHARS = 8000;

/** Truncation marker format */
const TRUNCATION_MARKER = (originalLength: number, messageId: number) =>
	`[Content truncated: original ${originalLength} chars. Full message: messageId=${messageId}]`;

// =============================================================================
// Types
// =============================================================================

/**
 * A formatted inbox message ready for presentation.
 */
export interface FormattedInboxMessage {
	/** Original inbox entry ID */
	inboxId: number;
	/** Original message ID */
	messageId: number;
	/** Formatted message text with guard prefix */
	formattedText: string;
	/** Message kind */
	kind: string;
	/** Sender agent ID */
	fromAgent: string;
	/** Original timestamp */
	timestamp: number;
}

/**
 * Result of building inbox context.
 */
export interface InboxContextResult {
	/** Formatted context block (all messages combined) */
	contextBlock: string;
	/** Individual formatted messages */
	messages: FormattedInboxMessage[];
	/** Number of messages processed */
	messageCount: number;
	/** IDs of inbox entries that were consumed */
	consumedIds: number[];
}

/**
 * Dependencies for InboxContextBuilder.
 */
export interface InboxContextBuilderDeps {
	/** Repository for agentchat data */
	agentchatRepo: IAgentchatRepository;
	/** Guard prefix for messages (default: '# [agentchat] ') */
	guardPrefix?: string;
	/** Maximum content chars per message (default: 8000) */
	maxInjectChars?: number;
	/** Optional logger */
	logger?: {
		debug: (msg: string, ...args: unknown[]) => void;
		info: (msg: string, ...args: unknown[]) => void;
		warn: (msg: string, ...args: unknown[]) => void;
		error: (msg: string, ...args: unknown[]) => void;
	};
}

// =============================================================================
// InboxContextBuilder Class
// =============================================================================

/**
 * Builder for agentchat inbox context.
 *
 * Usage:
 * ```typescript
 * const builder = new InboxContextBuilder({ agentchatRepo });
 *
 * // Build context for a session (drains and marks consumed)
 * const result = builder.buildAndConsume(sessionId);
 *
 * if (result.messageCount > 0) {
 *   // Include contextBlock in agent prompt
 *   console.log(result.contextBlock);
 * }
 * ```
 */
export class InboxContextBuilder {
	private readonly agentchatRepo: IAgentchatRepository;
	private readonly guardPrefix: string;
	private readonly maxInjectChars: number;
	private readonly logger?: InboxContextBuilderDeps['logger'];

	constructor(deps: InboxContextBuilderDeps) {
		this.agentchatRepo = deps.agentchatRepo;
		this.guardPrefix = deps.guardPrefix ?? DEFAULT_GUARD_PREFIX;
		this.maxInjectChars = deps.maxInjectChars ?? DEFAULT_MAX_INJECT_CHARS;
		this.logger = deps.logger;
	}

	/**
	 * Build context from unconsumed inbox messages and mark them consumed.
	 *
	 * This is the main entry point for agentchat.inbox runs.
	 *
	 * @param sessionId - Session to process inbox for
	 * @returns Formatted context and consumed message IDs
	 */
	buildAndConsume(sessionId: string): InboxContextResult {
		// =========================================================================
		// Step 1: Get unconsumed inbox entries
		// =========================================================================
		const inboxEntries = this.agentchatRepo.getUnconsumedInbox(sessionId);

		if (inboxEntries.length === 0) {
			this.logger?.debug(`[InboxContext] No unconsumed messages for session ${sessionId}`);
			return {
				contextBlock: '',
				messages: [],
				messageCount: 0,
				consumedIds: [],
			};
		}

		this.logger?.debug(
			`[InboxContext] Processing ${inboxEntries.length} unconsumed messages for session ${sessionId}`,
		);

		// =========================================================================
		// Step 2: Fetch and format messages
		// =========================================================================
		const formattedMessages: FormattedInboxMessage[] = [];
		const consumedIds: number[] = [];

		for (const entry of inboxEntries) {
			const message = this.agentchatRepo.getMessage(entry.message_id);

			if (!message) {
				this.logger?.warn(
					`[InboxContext] Message ${entry.message_id} not found for inbox entry ${entry.id}`,
				);
				// Still mark as consumed to avoid retrying missing messages
				consumedIds.push(entry.id);
				continue;
			}

			const formatted = this.formatMessage(entry, message);
			formattedMessages.push(formatted);
			consumedIds.push(entry.id);
		}

		// =========================================================================
		// Step 3: Build combined context block
		// =========================================================================
		const contextBlock = formattedMessages.map((m) => m.formattedText).join('\n\n');

		// =========================================================================
		// Step 4: Mark entries as consumed
		// =========================================================================
		if (consumedIds.length > 0) {
			this.agentchatRepo.markInboxConsumed(consumedIds);
			this.logger?.info(
				`[InboxContext] Marked ${consumedIds.length} inbox entries as consumed for session ${sessionId}`,
			);
		}

		return {
			contextBlock,
			messages: formattedMessages,
			messageCount: formattedMessages.length,
			consumedIds,
		};
	}

	/**
	 * Build context from unconsumed inbox messages WITHOUT marking them consumed.
	 *
	 * Useful for previewing inbox contents.
	 *
	 * @param sessionId - Session to process inbox for
	 * @returns Formatted context (entries not marked consumed)
	 */
	buildPreview(sessionId: string): InboxContextResult {
		const inboxEntries = this.agentchatRepo.getUnconsumedInbox(sessionId);

		if (inboxEntries.length === 0) {
			return {
				contextBlock: '',
				messages: [],
				messageCount: 0,
				consumedIds: [],
			};
		}

		const formattedMessages: FormattedInboxMessage[] = [];
		const consumedIds: number[] = [];

		for (const entry of inboxEntries) {
			const message = this.agentchatRepo.getMessage(entry.message_id);

			if (!message) {
				continue;
			}

			const formatted = this.formatMessage(entry, message);
			formattedMessages.push(formatted);
			consumedIds.push(entry.id);
		}

		const contextBlock = formattedMessages.map((m) => m.formattedText).join('\n\n');

		return {
			contextBlock,
			messages: formattedMessages,
			messageCount: formattedMessages.length,
			consumedIds, // Would be consumed if buildAndConsume was called
		};
	}

	/**
	 * Format a single inbox message.
	 *
	 * Format (spec section 8.4):
	 * ```
	 * # [agentchat] dm from rm-coord-001 (msg 123):
	 * Please implement X…
	 * ```
	 *
	 * @param entry - Inbox entry
	 * @param message - The message to format
	 * @returns Formatted message
	 */
	private formatMessage(entry: SessionInboxRow, message: MessageRow): FormattedInboxMessage {
		// Truncate content if needed
		let content = message.content;
		if (content.length > this.maxInjectChars) {
			const truncatedLength =
				this.maxInjectChars - TRUNCATION_MARKER(content.length, message.id).length;
			if (truncatedLength > 0) {
				content = `${content.slice(0, truncatedLength)}\n${TRUNCATION_MARKER(content.length, message.id)}`;
			} else {
				content = TRUNCATION_MARKER(content.length, message.id);
			}
		}

		// Build header line
		// Format: "# [agentchat] {kind} from {fromAgent} (msg {id}):"
		const kindLabel = this.getKindLabel(message.kind);
		const header = `${this.guardPrefix}${kindLabel} from ${message.from_agent} (msg ${message.id}):`;

		// Combine header and content
		const formattedText = `${header}\n${content}`;

		return {
			inboxId: entry.id,
			messageId: message.id,
			formattedText,
			kind: message.kind,
			fromAgent: message.from_agent,
			timestamp:
				typeof message.timestamp === 'string'
					? new Date(message.timestamp).getTime()
					: message.timestamp,
		};
	}

	/**
	 * Get human-readable label for message kind.
	 */
	private getKindLabel(kind: string): string {
		switch (kind) {
			case 'dm':
				return 'dm';
			case 'chat':
				return 'broadcast';
			case 'status':
				return 'status';
			case 'claim':
				return 'claim';
			case 'release':
				return 'release';
			case 'system':
				return 'system';
			default:
				return kind;
		}
	}
}
