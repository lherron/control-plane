import { readFileSync } from 'node:fs';
import type { NormalizedEvent } from '../types.js';

/**
 * Agent SDK JSONL event types (subset for backfill)
 * Based on Claude Agent SDK message format
 */
interface SdkJsonlEvent {
	type: string;
	timestamp?: string;
	message?: SdkMessage;
	result?: string | unknown;
	toolUseId?: string;
	toolName?: string;
	input?: Record<string, unknown>;
	output?: unknown;
	isError?: boolean;
}

interface SdkMessage {
	role: 'user' | 'assistant';
	content: string | SdkContentBlock[];
}

type SdkContentBlock =
	| { type: 'text'; text: string }
	| { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
	| { type: 'tool_result'; tool_use_id: string; content: string | unknown[] };

/**
 * Parse an agent-sdk JSONL/transcript file and normalize events.
 */
export function normalizeAgentSdkEvents(path: string, projectId: string): NormalizedEvent[] {
	const raw = readFileSync(path, 'utf-8');
	const lines = raw.split('\n').filter(Boolean);
	const events: NormalizedEvent[] = [];

	for (const line of lines) {
		try {
			const parsed = JSON.parse(line) as SdkJsonlEvent;
			const normalized = normalizeSdkEvent(parsed, projectId);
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

function normalizeSdkEvent(event: SdkJsonlEvent, projectId: string): NormalizedEvent[] | null {
	const ts = event.timestamp ? new Date(event.timestamp).getTime() : Date.now();

	switch (event.type) {
		case 'user': {
			const content = extractMessageContent(event.message);
			if (!content) return null;
			return [
				{
					projectId,
					ts,
					kind: 'user_message',
					content,
					raw: event,
				},
			];
		}

		case 'assistant': {
			const normalized: NormalizedEvent[] = [];
			const msg = event.message;

			if (msg && Array.isArray(msg.content)) {
				for (const block of msg.content) {
					if (block.type === 'text') {
						normalized.push({
							projectId,
							ts,
							kind: 'assistant_message',
							content: block.text,
							raw: block,
						});
					} else if (block.type === 'tool_use') {
						normalized.push({
							projectId,
							ts,
							kind: 'tool_start',
							toolUseId: block.id,
							toolName: block.name,
							toolInput: block.input,
							raw: block,
						});
					}
				}
			} else if (msg && typeof msg.content === 'string') {
				normalized.push({
					projectId,
					ts,
					kind: 'assistant_message',
					content: msg.content,
					raw: event,
				});
			}

			return normalized.length > 0 ? normalized : null;
		}

		case 'tool_result': {
			// Extract tool_result blocks from the event
			const msg = event.message;
			if (msg && Array.isArray(msg.content)) {
				const normalized: NormalizedEvent[] = [];
				for (const block of msg.content) {
					if (block.type === 'tool_result') {
						normalized.push({
							projectId,
							ts,
							kind: 'tool_end',
							toolUseId: block.tool_use_id,
							toolOutput: typeof block.content === 'string' ? block.content : JSON.stringify(block.content),
							raw: block,
						});
					}
				}
				return normalized.length > 0 ? normalized : null;
			}
			return null;
		}

		case 'tool_use_start':
			return [
				{
					projectId,
					ts,
					kind: 'tool_start',
					toolUseId: event.toolUseId,
					toolName: event.toolName,
					toolInput: event.input,
					raw: event,
				},
			];

		case 'tool_use_end':
			return [
				{
					projectId,
					ts,
					kind: 'tool_end',
					toolUseId: event.toolUseId,
					toolName: event.toolName,
					toolOutput: event.output,
					isError: event.isError,
					raw: event,
				},
			];

		case 'result':
			return [
				{
					projectId,
					ts,
					kind: 'stop',
					content: typeof event.result === 'string' ? event.result : undefined,
					raw: event,
				},
			];

		case 'error':
			return [
				{
					projectId,
					ts,
					kind: 'stop',
					isError: true,
					content: typeof event.result === 'string' ? event.result : 'Error occurred',
					raw: event,
				},
			];

		default:
			return null;
	}
}

function extractMessageContent(message: SdkMessage | undefined): string {
	if (!message) return '';

	if (typeof message.content === 'string') {
		return message.content;
	}

	if (Array.isArray(message.content)) {
		return message.content
			.filter((block): block is { type: 'text'; text: string } => block.type === 'text')
			.map((block) => block.text)
			.join('\n');
	}

	return '';
}
