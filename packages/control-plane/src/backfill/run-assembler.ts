import { randomUUID } from 'node:crypto';
import type { RunDetail, RunStatus, ToolHistoryEntry } from '@lherron/shared';
import type { NormalizedEvent, RunAssemblerResult, RunSegment } from './types.js';

const MAX_INPUT_LENGTH = 10000;
const MAX_OUTPUT_LENGTH = 10000;
const MAX_RESPONSE_LENGTH = 50000;

/**
 * Assemble a RunDetail from a segment of normalized events.
 */
export function assembleRunDetail(segment: RunSegment): RunAssemblerResult {
	const runId = `backfill-${randomUUID()}`;

	// Extract input from first user message
	const firstUserMessage = segment.events.find((e) => e.kind === 'user_message');
	const inputContent = firstUserMessage?.content ?? '';

	// Extract response from last assistant message or stop event
	const responseContent = extractResponse(segment.events);

	// Build tool history from tool_start/tool_end pairs
	const toolHistory = buildToolHistory(segment.events);

	// Determine status
	const status = determineStatus(segment.events);

	const runDetail: RunDetail = {
		runId,
		projectId: segment.projectId,
		sessionId: segment.sessionId,
		status,
		createdAt: segment.startedAt,
		completedAt: segment.completedAt,
		input: {
			content: truncateString(inputContent, MAX_INPUT_LENGTH),
			truncated: inputContent.length > MAX_INPUT_LENGTH,
		},
		toolHistory: toolHistory.length > 0 ? toolHistory : undefined,
		response: responseContent
			? {
					content: truncateString(responseContent, MAX_RESPONSE_LENGTH),
					truncated: responseContent.length > MAX_RESPONSE_LENGTH,
				}
			: undefined,
	};

	return {
		runDetail,
		sourceEventCount: segment.events.length,
	};
}

/**
 * Extract the final response text from events.
 */
function extractResponse(events: NormalizedEvent[]): string {
	// Look for stop event with content first
	const stopEvent = events.find((e) => e.kind === 'stop' && e.content);
	if (stopEvent?.content) {
		return stopEvent.content;
	}

	// Otherwise, collect all assistant messages
	const assistantMessages = events
		.filter((e) => e.kind === 'assistant_message' && e.content)
		.map((e) => e.content ?? '');

	// Return the last assistant message (most likely to be the final response)
	if (assistantMessages.length > 0) {
		return assistantMessages[assistantMessages.length - 1];
	}

	return '';
}

/**
 * Build tool history from tool_start/tool_end event pairs.
 */
function buildToolHistory(events: NormalizedEvent[]): ToolHistoryEntry[] {
	const toolStarts = new Map<string, NormalizedEvent>();
	const history: ToolHistoryEntry[] = [];

	for (const event of events) {
		if (event.kind === 'tool_start' && event.toolUseId) {
			toolStarts.set(event.toolUseId, event);
		} else if (event.kind === 'tool_end' && event.toolUseId) {
			const startEvent = toolStarts.get(event.toolUseId);
			const toolName = event.toolName ?? startEvent?.toolName ?? 'unknown';

			// Generate summary from tool name and input
			const inputStr = formatToolInput(startEvent?.toolInput ?? event.toolInput);
			const outputStr = formatToolOutput(event.toolOutput);
			const summary = generateToolSummary(toolName, inputStr);

			const entry: ToolHistoryEntry = {
				toolUseId: event.toolUseId,
				toolName,
				summary,
				input: truncateString(inputStr, MAX_INPUT_LENGTH),
				output: truncateString(outputStr, MAX_OUTPUT_LENGTH),
				status: event.isError ? 'failed' : 'completed',
				startedAt: startEvent?.ts,
				completedAt: event.ts,
				truncated: {
					input: inputStr.length > MAX_INPUT_LENGTH,
					output: outputStr.length > MAX_OUTPUT_LENGTH,
				},
			};

			history.push(entry);
			toolStarts.delete(event.toolUseId);
		}
	}

	// Add any orphaned tool starts as running
	for (const [toolUseId, startEvent] of toolStarts) {
		const toolName = startEvent.toolName ?? 'unknown';
		const inputStr = formatToolInput(startEvent.toolInput);

		history.push({
			toolUseId,
			toolName,
			summary: generateToolSummary(toolName, inputStr),
			input: truncateString(inputStr, MAX_INPUT_LENGTH),
			status: 'running',
			startedAt: startEvent.ts,
			truncated: {
				input: inputStr.length > MAX_INPUT_LENGTH,
			},
		});
	}

	return history;
}

/**
 * Determine the run status from events.
 */
function determineStatus(events: NormalizedEvent[]): RunStatus {
	const stopEvent = events.find((e) => e.kind === 'stop');

	if (stopEvent?.isError) {
		return 'failed';
	}

	if (stopEvent) {
		return 'completed';
	}

	// No stop event - assume completed if we have any events
	return events.length > 0 ? 'completed' : 'failed';
}

/**
 * Format tool input for display.
 */
function formatToolInput(input: unknown): string {
	if (!input) return '';
	if (typeof input === 'string') return input;

	try {
		return JSON.stringify(input, null, 2);
	} catch {
		return String(input);
	}
}

/**
 * Format tool output for display.
 */
function formatToolOutput(output: unknown): string {
	if (!output) return '';
	if (typeof output === 'string') return output;

	try {
		return JSON.stringify(output, null, 2);
	} catch {
		return String(output);
	}
}

/**
 * Generate a summary for a tool execution.
 */
function generateToolSummary(toolName: string, input: string): string {
	// Extract first meaningful part of input for summary
	const preview = input.slice(0, 100).replace(/\n/g, ' ').trim();
	const suffix = input.length > 100 ? '...' : '';

	if (preview) {
		return `${toolName}: ${preview}${suffix}`;
	}

	return toolName;
}

/**
 * Truncate a string to a maximum length.
 */
function truncateString(str: string, maxLength: number): string {
	if (str.length <= maxLength) return str;
	return str.slice(0, maxLength);
}
