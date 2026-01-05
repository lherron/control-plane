import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { RecordingsRepository } from '../recordings/repository.js';
import type { TapeEventV1 } from '../recordings/types.js';
import type { RunHistoryRepository } from '../run-history-repository.js';
import { normalizeAgentSdkEvents } from './parsers/agent-sdk-jsonl.js';
import { normalizePiEvents } from './parsers/pi-jsonl.js';
import { assembleRunDetail } from './run-assembler.js';
import { segmentRuns } from './segmenter.js';
import type { BackfillOptions, BackfillResult, NormalizedEvent } from './types.js';
import { writeRecording } from './writers/recording-writer.js';
import { writeRunDetail } from './writers/run-history-writer.js';

export type {
	BackfillBackend,
	BackfillOptions,
	BackfillResult,
	BackfillSource,
	NormalizedEvent,
	RunAssemblerResult,
	RunSegment,
} from './types.js';

export { buildBackfillSource, resolveDefaultSourcePath } from './source-locator.js';
export { normalizePiEvents } from './parsers/pi-jsonl.js';
export { normalizeAgentSdkEvents } from './parsers/agent-sdk-jsonl.js';
export { segmentRuns } from './segmenter.js';
export { assembleRunDetail } from './run-assembler.js';
export { writeRunDetail } from './writers/run-history-writer.js';
export { writeRecording } from './writers/recording-writer.js';

/**
 * Run the backfill pipeline.
 *
 * Flow: Source JSONL → Parser → Normalizer → Segmenter →
 *   ├─ RunAssembler → RunHistoryWriter
 *   └─ TapeWriter   → RecordingsRepository
 */
export function runBackfill(opts: {
	options: BackfillOptions;
	runHistoryRepo: RunHistoryRepository;
	recordingsRepo: RecordingsRepository;
}): BackfillResult {
	const { options, runHistoryRepo, recordingsRepo } = opts;
	const {
		source,
		writeRuns,
		writeRecording: shouldWriteRecording,
		recordingName,
		since,
		dryRun,
	} = options;

	const result: BackfillResult = {
		runsWritten: 0,
		recordingsWritten: 0,
		eventsRead: 0,
		warnings: [],
	};

	// Validate source exists
	if (!existsSync(source.path)) {
		result.warnings.push(`Source file not found: ${source.path}`);
		return result;
	}

	// Step 1: Parse and normalize events
	let events: NormalizedEvent[];
	try {
		switch (source.backend) {
			case 'pi':
				events = normalizePiEvents(source.path, source.projectId);
				break;
			case 'agent-sdk':
				events = normalizeAgentSdkEvents(source.path, source.projectId);
				break;
			default:
				result.warnings.push(`Unknown backend: ${source.backend}`);
				return result;
		}
	} catch (err) {
		result.warnings.push(`Failed to parse source: ${err}`);
		return result;
	}

	result.eventsRead = events.length;

	// Apply since filter
	if (since) {
		events = events.filter((e) => e.ts >= since);
	}

	// Apply session filter
	if (source.sessionId) {
		events = events.filter((e) => !e.sessionId || e.sessionId === source.sessionId);
	}

	// Step 2: Segment into runs
	const segments = segmentRuns(events);

	if (dryRun) {
		console.log(
			`[backfill] Dry run: would process ${segments.length} runs from ${events.length} events`,
		);
		return result;
	}

	// Step 3: Process each segment
	for (const segment of segments) {
		// Assemble run detail
		const { runDetail } = assembleRunDetail(segment);

		// Write run history
		if (writeRuns) {
			writeRunDetail(runHistoryRepo, runDetail);
			result.runsWritten++;
		}

		// Write recording
		if (shouldWriteRecording) {
			const recordingId = `backfill-${randomUUID()}`;
			const name = recordingName ?? `Backfill ${new Date().toISOString()}`;
			const tapeSource: TapeEventV1['source'] = source.backend === 'pi' ? 'pi' : 'sdk';

			const eventCount = writeRecording({
				repo: recordingsRepo,
				recordingId,
				recordingName: name,
				events: segment.events,
				projectId: source.projectId,
				source: tapeSource,
			});

			if (eventCount > 0) {
				result.recordingsWritten++;
			}
		}
	}

	return result;
}
