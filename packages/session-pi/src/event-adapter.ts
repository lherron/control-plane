/**
 * Event adapter for mapping pi-coding-agent's AgentSessionEvent to Rex's RexSessionEvent.
 *
 * Pi's event grammar is adopted as the core event model for Rex, so most mappings
 * are direct (identity mappings). Rex adds extensions for CP-owned concerns like
 * run lifecycle and permissions.
 */

import type {
	AgentEndEvent,
	AgentStartEvent,
	ContentBlock,
	Message,
	MessageEndEvent,
	MessageStartEvent,
	MessageUpdateEvent,
	ProjectId,
	RexSessionEvent,
	ToolExecutionEndEvent,
	ToolExecutionStartEvent,
	ToolExecutionUpdateEvent,
	TurnEndEvent,
	TurnStartEvent,
} from '@lherron/shared';

// ============================================================================
// Pi AgentSessionEvent Types (subset used for mapping)
// ============================================================================

/**
 * Pi's AgentSessionEvent union type (simplified for Rex integration).
 * Based on packages/coding-agent/src/core/agent-session.ts
 */
export type PiAgentSessionEvent =
	| PiAgentStartEvent
	| PiAgentEndEvent
	| PiTurnStartEvent
	| PiTurnEndEvent
	| PiMessageStartEvent
	| PiMessageUpdateEvent
	| PiMessageEndEvent
	| PiToolExecutionStartEvent
	| PiToolExecutionUpdateEvent
	| PiToolExecutionEndEvent
	| PiAutoCompactionStartEvent
	| PiAutoCompactionEndEvent
	| PiAutoRetryStartEvent
	| PiAutoRetryEndEvent;

interface PiAgentStartEvent {
	type: 'agent_start';
}

interface PiAgentEndEvent {
	type: 'agent_end';
	messages?: unknown[];
}

interface PiTurnStartEvent {
	type: 'turn_start';
}

interface PiTurnEndEvent {
	type: 'turn_end';
	message?: unknown;
	toolResults?: unknown[];
}

interface PiMessageStartEvent {
	type: 'message_start';
	message: PiMessage;
}

interface PiMessageUpdateEvent {
	type: 'message_update';
	message?: PiMessage;
	assistantMessageEvent?: PiAssistantMessageEvent;
}

interface PiMessageEndEvent {
	type: 'message_end';
	message: PiMessage;
}

interface PiToolExecutionStartEvent {
	type: 'tool_execution_start';
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
}

interface PiToolExecutionUpdateEvent {
	type: 'tool_execution_update';
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	partialResult?: unknown;
}

interface PiToolExecutionEndEvent {
	type: 'tool_execution_end';
	toolCallId: string;
	toolName: string;
	args?: Record<string, unknown>;
	result: unknown;
	isError?: boolean;
}

// Session-level events (pi-coding-agent additions)
interface PiAutoCompactionStartEvent {
	type: 'auto_compaction_start';
}

interface PiAutoCompactionEndEvent {
	type: 'auto_compaction_end';
	summary?: string;
}

interface PiAutoRetryStartEvent {
	type: 'auto_retry_start';
}

interface PiAutoRetryEndEvent {
	type: 'auto_retry_end';
}

// Pi message structure
interface PiMessage {
	role: 'user' | 'assistant' | 'toolResult';
	content: PiContentBlock[] | string;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	details?: Record<string, unknown>;
	usage?: {
		input?: number;
		output?: number;
		totalTokens?: number;
	};
	stopReason?: string;
}

type PiContentBlock =
	| { type: 'text'; text: string }
	| { type: 'thinking'; thinking: string }
	| { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
	| { type: 'image'; data: string; mimeType: string }
	| { type: 'media_ref'; url: string; mimeType?: string; filename?: string; alt?: string };

interface PiAssistantMessageEvent {
	type:
		| 'text_start'
		| 'text_delta'
		| 'text_end'
		| 'thinking_start'
		| 'thinking_delta'
		| 'thinking_end'
		| 'toolcall_start'
		| 'toolcall_delta'
		| 'toolcall_end';
	text?: string;
	delta?: string;
	content?: string;
	thinking?: string;
	toolCallId?: string;
	toolName?: string;
	arguments?: Record<string, unknown>;
}

// ============================================================================
// Event Mapping Functions
// ============================================================================

/**
 * Map a pi AgentSessionEvent to Rex RexSessionEvent(s).
 *
 * Most events map 1:1, but some pi events may produce multiple Rex events
 * or be filtered out.
 */
export function mapPiEventToRexEvent(
	piEvent: PiAgentSessionEvent,
	projectId: ProjectId,
	runId?: string,
): RexSessionEvent[] {
	switch (piEvent.type) {
		case 'agent_start':
			return [mapAgentStart(piEvent)];

		case 'agent_end':
			return [mapAgentEnd(piEvent)];

		case 'turn_start':
			return [mapTurnStart(piEvent)];

		case 'turn_end':
			return [mapTurnEnd(piEvent)];

		case 'message_start':
			return [mapMessageStart(piEvent)];

		case 'message_update':
			return [mapMessageUpdate(piEvent)];

		case 'message_end':
			return [mapMessageEnd(piEvent)];

		case 'tool_execution_start':
			return [mapToolExecutionStart(piEvent)];

		case 'tool_execution_update':
			return [mapToolExecutionUpdate(piEvent)];

		case 'tool_execution_end':
			return [mapToolExecutionEnd(piEvent)];

		// Session-level events - emit as notices
		case 'auto_compaction_start':
			return [
				{
					type: 'notice',
					level: 'info',
					message: 'Auto-compaction started',
					projectId,
					runId,
				},
			];

		case 'auto_compaction_end':
			return [
				{
					type: 'notice',
					level: 'info',
					message: `Auto-compaction completed${piEvent.summary ? `: ${piEvent.summary.slice(0, 100)}` : ''}`,
					projectId,
					runId,
				},
			];

		case 'auto_retry_start':
			return [
				{
					type: 'notice',
					level: 'info',
					message: 'Auto-retry started',
					projectId,
					runId,
				},
			];

		case 'auto_retry_end':
			return [
				{
					type: 'notice',
					level: 'info',
					message: 'Auto-retry completed',
					projectId,
					runId,
				},
			];

		default:
			// Unknown event type - log and skip
			console.warn('[session-pi] Unknown pi event type:', (piEvent as { type: string }).type);
			return [];
	}
}

function mapAgentStart(_piEvent: PiAgentStartEvent): AgentStartEvent {
	return {
		type: 'agent_start',
	};
}

function mapAgentEnd(piEvent: PiAgentEndEvent): AgentEndEvent {
	return {
		type: 'agent_end',
		reason: 'completed',
	};
}

function mapTurnStart(_piEvent: PiTurnStartEvent): TurnStartEvent {
	return {
		type: 'turn_start',
	};
}

function mapTurnEnd(piEvent: PiTurnEndEvent): TurnEndEvent {
	const toolResults = (piEvent.toolResults ?? []).map((tr: unknown) => {
		const result = tr as { toolUseId?: string; result?: unknown };
		return {
			toolUseId: result.toolUseId ?? '',
			result: {
				content: [{ type: 'text' as const, text: String(result.result ?? '') }],
			},
		};
	});

	return {
		type: 'turn_end',
		toolResults: toolResults.length > 0 ? toolResults : undefined,
	};
}

function mapMessageStart(piEvent: PiMessageStartEvent): MessageStartEvent {
	return {
		type: 'message_start',
		message: mapPiMessage(piEvent.message),
	};
}

function mapMessageUpdate(piEvent: PiMessageUpdateEvent): MessageUpdateEvent {
	const event: MessageUpdateEvent = {
		type: 'message_update',
	};

	// Handle streaming text deltas (pi-coding-agent uses "delta")
	if (piEvent.assistantMessageEvent) {
		const ame = piEvent.assistantMessageEvent;
		if (ame.type === 'text_delta') {
			const delta = ame.delta ?? ame.text;
			if (delta) {
				event.textDelta = delta;
			}
		} else if (ame.type === 'text_end' && ame.content) {
			// Some runtimes provide full content at end instead of deltas
			event.contentBlocks = [{ type: 'text', text: ame.content }];
		}
	}

	// Handle content blocks from partial message
	if (piEvent.message?.content && Array.isArray(piEvent.message.content)) {
		event.contentBlocks = mapContentBlocks(piEvent.message.content);
	}

	return event;
}

function mapMessageEnd(piEvent: PiMessageEndEvent): MessageEndEvent {
	return {
		type: 'message_end',
		message: mapPiMessage(piEvent.message),
	};
}

function mapToolExecutionStart(piEvent: PiToolExecutionStartEvent): ToolExecutionStartEvent {
	return {
		type: 'tool_execution_start',
		toolUseId: piEvent.toolCallId,
		toolName: piEvent.toolName,
		input: piEvent.args,
	};
}

function mapToolExecutionUpdate(piEvent: PiToolExecutionUpdateEvent): ToolExecutionUpdateEvent {
	return {
		type: 'tool_execution_update',
		toolUseId: piEvent.toolCallId,
		partialOutput: piEvent.partialResult ? String(piEvent.partialResult) : undefined,
	};
}

function mapToolExecutionEnd(piEvent: PiToolExecutionEndEvent): ToolExecutionEndEvent {
	// Convert result to content blocks
	let resultContent: ContentBlock[];
	if (typeof piEvent.result === 'string') {
		resultContent = [{ type: 'text', text: piEvent.result }];
	} else if (Array.isArray(piEvent.result)) {
		resultContent = piEvent.result.map((item: unknown) => {
			if (typeof item === 'object' && item !== null && 'type' in item) {
				const block = item as {
					type: string;
					text?: string;
					data?: string;
					mimeType?: string;
					url?: string;
					filename?: string;
					alt?: string;
				};
				// Handle image content blocks from tool results
				if (block.type === 'image' && block.data && block.mimeType) {
					return { type: 'image' as const, data: block.data, mimeType: block.mimeType };
				}
				if (block.type === 'media_ref' && block.url) {
					return {
						type: 'media_ref' as const,
						url: block.url,
						mimeType: block.mimeType,
						filename: block.filename,
						alt: block.alt,
					};
				}
				// Handle text content blocks
				if (block.type === 'text' && block.text !== undefined) {
					return { type: 'text' as const, text: block.text };
				}
				// Fallback for other typed blocks
				return item as ContentBlock;
			}
			return { type: 'text' as const, text: String(item) };
		});
	} else if (typeof piEvent.result === 'object' && piEvent.result !== null) {
		// Handle object results (e.g., from bash tool with stdout/stderr)
		const obj = piEvent.result as Record<string, unknown>;
		if ('content' in obj && Array.isArray(obj.content)) {
			// Map content blocks, handling images properly
			resultContent = (obj.content as unknown[]).map((item: unknown) => {
				if (typeof item === 'object' && item !== null && 'type' in item) {
					const block = item as {
						type: string;
						text?: string;
						data?: string;
						mimeType?: string;
						url?: string;
						filename?: string;
						alt?: string;
					};
					if (block.type === 'image' && block.data && block.mimeType) {
						return { type: 'image' as const, data: block.data, mimeType: block.mimeType };
					}
					if (block.type === 'media_ref' && block.url) {
						return {
							type: 'media_ref' as const,
							url: block.url,
							mimeType: block.mimeType,
							filename: block.filename,
							alt: block.alt,
						};
					}
					if (block.type === 'text' && block.text !== undefined) {
						return { type: 'text' as const, text: block.text };
					}
				}
				return item as ContentBlock;
			});
		} else {
			resultContent = [{ type: 'text', text: JSON.stringify(piEvent.result, null, 2) }];
		}
	} else {
		resultContent = [{ type: 'text', text: String(piEvent.result) }];
	}

	return {
		type: 'tool_execution_end',
		toolUseId: piEvent.toolCallId,
		toolName: piEvent.toolName,
		result: {
			content: resultContent,
		},
		isError: piEvent.isError,
	};
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Map pi message to Rex message format.
 */
function mapPiMessage(piMessage: PiMessage): Message {
	let content: ContentBlock[] | string;

	if (typeof piMessage.content === 'string') {
		content = piMessage.content;
	} else {
		content = mapContentBlocks(piMessage.content);
	}

	return {
		role: piMessage.role,
		content,
	};
}

/**
 * Map pi content blocks to Rex content blocks.
 */
function mapContentBlocks(piBlocks: PiContentBlock[]): ContentBlock[] {
	return piBlocks
		.filter(
			(
				block,
			): block is
				| { type: 'text'; text: string }
				| { type: 'image'; data: string; mimeType: string }
				| { type: 'media_ref'; url: string; mimeType?: string; filename?: string; alt?: string }
				| { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> } => {
				// Map text, image, and toolCall blocks (skip thinking)
				return (
					block.type === 'text' ||
					block.type === 'image' ||
					block.type === 'media_ref' ||
					block.type === 'toolCall'
				);
			},
		)
		.map((block): ContentBlock => {
			if (block.type === 'text') {
				return { type: 'text', text: block.text };
			}
			if (block.type === 'image') {
				return { type: 'image', data: block.data, mimeType: block.mimeType };
			}
			if (block.type === 'media_ref') {
				return {
					type: 'media_ref',
					url: block.url,
					mimeType: block.mimeType,
					filename: block.filename,
					alt: block.alt,
				};
			}
			// toolCall -> tool_use
			return {
				type: 'tool_use',
				id: block.id,
				name: block.name,
				input: block.arguments,
			};
		});
}
