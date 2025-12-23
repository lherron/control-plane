import { appendFileSync } from 'node:fs';
import type { HookIngressMeta } from '@lherron/shared';
import { ensureDir } from '../../fs.js';
import type { RecordingsRepository } from '../../recordings/repository.js';
import type { RecordingSummary, TapeEventV1 } from '../../recordings/types.js';
import type { NormalizedEvent } from '../types.js';

/**
 * Write a recording from normalized events.
 * Returns the number of tape events written.
 */
export function writeRecording(opts: {
	repo: RecordingsRepository;
	recordingId: string;
	recordingName: string;
	events: NormalizedEvent[];
	projectId: string;
	source: TapeEventV1['source'];
}): number {
	const { repo, recordingId, recordingName, events, projectId, source } = opts;

	// Ensure recording directory exists
	ensureDir(repo.recordingDir(recordingId));

	const eventsPath = repo.eventsPath(recordingId);
	let seq = 0;
	let lastResponse = '';

	for (const event of events) {
		const tapeEvents = normalizedEventToTapeEvents(event, source, seq, lastResponse);

		for (const tapeEvent of tapeEvents) {
			appendTapeEvent(eventsPath, tapeEvent);
			seq = tapeEvent.seq + 1;

			// Track last response for derived field
			if (tapeEvent.derived?.lastResponse) {
				lastResponse = tapeEvent.derived.lastResponse;
			}
		}

		// Track assistant messages for lastResponse
		if (event.kind === 'assistant_message' && event.content) {
			lastResponse = event.content;
		}
	}

	// Create/update recording summary in index
	const startedAt = events.length > 0 ? events[0].ts : Date.now();
	const stoppedAt = events.length > 0 ? events[events.length - 1].ts : Date.now();

	const summary: RecordingSummary = {
		recordingId,
		projectId,
		name: recordingName,
		startedAt,
		stoppedAt,
		status: 'stopped',
		eventCount: seq,
	};

	repo.upsert(summary);

	return seq;
}

/**
 * Convert a normalized event to TapeEventV1 format.
 */
function normalizedEventToTapeEvents(
	event: NormalizedEvent,
	source: TapeEventV1['source'],
	startSeq: number,
	lastResponse: string,
): TapeEventV1[] {
	const meta: HookIngressMeta = {
		hookRunId: `backfill-${event.ts}`,
		pid: process.pid,
		ts: event.ts,
	};

	switch (event.kind) {
		case 'tool_start':
			return [
				{
					v: 1,
					seq: startSeq,
					capturedAt: event.ts,
					source,
					meta,
					hook: {
						type: 'PreToolUse',
						tool_name: event.toolName,
						tool_input: event.toolInput,
						tool_use_id: event.toolUseId,
					},
				},
			];

		case 'tool_end':
			return [
				{
					v: 1,
					seq: startSeq,
					capturedAt: event.ts,
					source,
					meta,
					hook: {
						type: 'PostToolUse',
						tool_name: event.toolName,
						tool_result: event.toolOutput,
						tool_use_id: event.toolUseId,
						is_error: event.isError,
					},
				},
			];

		case 'stop':
			return [
				{
					v: 1,
					seq: startSeq,
					capturedAt: event.ts,
					source,
					meta,
					hook: {
						type: 'Stop',
						stop_reason: event.isError ? 'error' : 'end_turn',
					},
					derived: lastResponse ? { lastResponse } : undefined,
				},
			];

		case 'user_message':
			return [
				{
					v: 1,
					seq: startSeq,
					capturedAt: event.ts,
					source,
					meta,
					hook: {
						type: 'UserPromptSubmit',
						content: event.content,
					},
				},
			];

		case 'assistant_message':
			return [
				{
					v: 1,
					seq: startSeq,
					capturedAt: event.ts,
					source,
					meta,
					hook: {
						type: 'AssistantMessage',
						content: event.content,
					},
					derived: event.content ? { lastResponse: event.content } : undefined,
				},
			];

		case 'notice':
			return [
				{
					v: 1,
					seq: startSeq,
					capturedAt: event.ts,
					source,
					meta,
					hook: {
						type: 'Notice',
						message: event.content,
					},
				},
			];

		default:
			return [];
	}
}

/**
 * Append a single tape event to a file.
 */
export function appendTapeEvent(path: string, event: TapeEventV1): void {
	appendFileSync(path, `${JSON.stringify(event)}\n`);
}
