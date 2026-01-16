/**
 * Tests for pi event mapping.
 *
 * Why: ensure pi events map to Rex events for downstream forwarding.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { type PiAgentSessionEvent, mapPiEventToRexEvent } from '@lherron/session-agent-spaces';

describe('mapPiEventToRexEvent', () => {
	test('maps auto_compaction_start to notice event', () => {
		const events = mapPiEventToRexEvent(
			{ type: 'auto_compaction_start' } as PiAgentSessionEvent,
			'project-1',
			'run-1',
		);

		assert.equal(events.length, 1);
		const notice = events[0] as {
			type: 'notice';
			level: 'info' | 'warn' | 'error';
			message: string;
			projectId?: string;
			runId?: string;
		};
		assert.equal(notice.type, 'notice');
		assert.equal(notice.level, 'info');
		assert.equal(notice.message, 'Auto-compaction started');
		assert.equal(notice.projectId, 'project-1');
		assert.equal(notice.runId, 'run-1');
	});

	test('maps message_update text delta', () => {
		const events = mapPiEventToRexEvent(
			{
				type: 'message_update',
				assistantMessageEvent: { type: 'text_delta', delta: 'hello' },
			} as PiAgentSessionEvent,
			'project-1',
		);

		assert.equal(events.length, 1);
		const event = events[0] as { type: 'message_update'; textDelta?: string };
		assert.equal(event.type, 'message_update');
		assert.equal(event.textDelta, 'hello');
	});
});
