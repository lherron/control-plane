import { readFileSync } from 'node:fs';
import type { NormalizedEvent } from '../types.js';

/**
 * Pi JSONL event types (subset for backfill)
 */
interface PiJsonlMessage {
	role: 'user' | 'assistant' | 'toolResult';
	content: string | PiContentBlock[];
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	timestamp?: number;
}

type PiContentBlock =
	| { type: 'text'; text: string }
	| { type: 'thinking'; thinking: string }
	| { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> };

interface PiJsonlEvent {
	type: string;
	timestamp?: string;
	message?: PiJsonlMessage;
	toolCallId?: string;
	toolName?: string;
	args?: Record<string, unknown>;
	result?: unknown;
	isError?: boolean;
}

/**
 * Parse a pi JSONL file and normalize events for the backfill pipeline.
 */
export function normalizePiEvents(path: string, projectId: string): NormalizedEvent[] {
	const raw = readFileSync(path, 'utf-8');
	const lines = raw.split('\n').filter(Boolean);
	const events: NormalizedEvent[] = [];

	for (const line of lines) {
		try {
			const parsed = JSON.parse(line) as PiJsonlEvent;
			const normalized = normalizePiEvent(parsed, projectId);
			if (normalized) {
				events.push(...normalized);
			}
		} catch {
			// Skip malformed lines
			continue;
		}
	}

	return events;
}

function normalizePiEvent(event: PiJsonlEvent, projectId: string): NormalizedEvent[] | null {
	const ts = event.timestamp ? new Date(event.timestamp).getTime() : Date.now();

	switch (event.type) {
		case 'session':
			// Session metadata - skip for now
			return null;

		case 'message': {
			if (!event.message) return null;
			const msg = event.message;

			if (msg.role === 'user') {
				return [
					{
						projectId,
						ts,
						kind: 'user_message',
						content: extractTextContent(msg.content),
						raw: event,
					},
				];
			}

			if (msg.role === 'assistant') {
				const normalized: NormalizedEvent[] = [];
				const content = extractTextContent(msg.content);

				// Extract tool calls from content blocks
				if (Array.isArray(msg.content)) {
					for (const block of msg.content) {
						if (block.type === 'toolCall') {
							normalized.push({
								projectId,
								ts,
								kind: 'tool_start',
								toolUseId: block.id,
								toolName: block.name,
								toolInput: block.arguments,
								raw: block,
							});
						}
					}
				}

				// Add assistant message if there's text content
				if (content) {
					normalized.push({
						projectId,
						ts,
						kind: 'assistant_message',
						content,
						raw: event,
					});
				}

				return normalized.length > 0 ? normalized : null;
			}

			if (msg.role === 'toolResult') {
				return [
					{
						projectId,
						ts,
						kind: 'tool_end',
						toolUseId: msg.toolCallId,
						toolName: msg.toolName,
						toolOutput: extractTextContent(msg.content),
						isError: msg.isError,
						raw: event,
					},
				];
			}

			return null;
		}

		case 'tool_execution_start':
			return [
				{
					projectId,
					ts,
					kind: 'tool_start',
					toolUseId: event.toolCallId,
					toolName: event.toolName,
					toolInput: event.args,
					raw: event,
				},
			];

		case 'tool_execution_end':
			return [
				{
					projectId,
					ts,
					kind: 'tool_end',
					toolUseId: event.toolCallId,
					toolName: event.toolName,
					toolOutput: event.result,
					isError: event.isError,
					raw: event,
				},
			];

		case 'agent_start':
			return [
				{
					projectId,
					ts,
					kind: 'notice',
					content: 'Agent started',
					raw: event,
				},
			];

		case 'agent_end':
			return [
				{
					projectId,
					ts,
					kind: 'stop',
					raw: event,
				},
			];

		default:
			// Unknown event type - skip
			return null;
	}
}

function extractTextContent(content: string | PiContentBlock[] | undefined): string {
	if (!content) return '';
	if (typeof content === 'string') return content;

	return content
		.filter((block): block is { type: 'text'; text: string } => block.type === 'text')
		.map((block) => block.text)
		.join('\n');
}
