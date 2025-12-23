import type { NormalizedEvent, RunSegment } from './types.js';

/**
 * Segment a stream of normalized events into discrete runs.
 *
 * Run boundaries:
 * - Start: first user_message
 * - End: stop event, or next user_message (implying new run)
 *
 * Supports multiple runs per file.
 */
export function segmentRuns(events: NormalizedEvent[]): RunSegment[] {
	if (events.length === 0) return [];

	const segments: RunSegment[] = [];
	let currentSegment: RunSegment | null = null;

	for (const event of events) {
		if (event.kind === 'user_message') {
			// User message starts a new run
			// If we have a pending segment, finalize it
			if (currentSegment && currentSegment.events.length > 0) {
				finalizeSegment(currentSegment);
				segments.push(currentSegment);
			}

			// Start new segment
			currentSegment = {
				projectId: event.projectId,
				sessionId: event.sessionId,
				startedAt: event.ts,
				events: [event],
			};
		} else if (event.kind === 'stop') {
			// Stop event ends the current run
			if (currentSegment) {
				currentSegment.events.push(event);
				finalizeSegment(currentSegment);
				segments.push(currentSegment);
				currentSegment = null;
			}
		} else {
			// Other events are added to current segment
			if (currentSegment) {
				currentSegment.events.push(event);
			}
			// If no current segment, skip orphan events (shouldn't happen in well-formed logs)
		}
	}

	// Finalize any remaining segment
	if (currentSegment && currentSegment.events.length > 0) {
		finalizeSegment(currentSegment);
		segments.push(currentSegment);
	}

	return segments;
}

/**
 * Finalize a segment by setting completedAt from the last event.
 */
function finalizeSegment(segment: RunSegment): void {
	const lastEvent = segment.events[segment.events.length - 1];
	if (lastEvent) {
		segment.completedAt = lastEvent.ts;
	}
}
