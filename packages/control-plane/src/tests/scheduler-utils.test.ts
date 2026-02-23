import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	isHeartbeatContentEffectivelyEmpty,
	isSilentReplyText,
	stripHeartbeatToken,
} from '../scheduler/heartbeat-text.js';
import {
	computeEveryNextRunAtMs,
	computeStaggerOffsetMs,
	parseAbsoluteTimeMs,
	parseDurationMs,
} from '../scheduler/time.js';

describe('scheduler time utils', () => {
	test('parseDurationMs parses supported units', () => {
		assert.equal(parseDurationMs('15m', { defaultUnit: 'm' }), 15 * 60_000);
		assert.equal(parseDurationMs('2h'), 2 * 60 * 60_000);
		assert.equal(parseDurationMs('500ms'), 500);
		assert.equal(parseDurationMs('3', { defaultUnit: 'm' }), 3 * 60_000);
	});

	test('parseAbsoluteTimeMs accepts epoch and ISO', () => {
		assert.equal(parseAbsoluteTimeMs('1730000000000'), 1730000000000);
		assert.equal(parseAbsoluteTimeMs('2025-01-01'), Date.parse('2025-01-01T00:00:00Z'));
		assert.equal(parseAbsoluteTimeMs('2025-01-01T01:02:03'), Date.parse('2025-01-01T01:02:03Z'));
		assert.equal(
			parseAbsoluteTimeMs('2025-01-01T01:02:03-05:00'),
			Date.parse('2025-01-01T01:02:03-05:00'),
		);
	});

	test('computeEveryNextRunAtMs returns smallest aligned time strictly > now', () => {
		const anchor = Date.UTC(2025, 0, 1, 0, 0, 0, 0);
		const everyMs = 15 * 60_000;
		assert.equal(computeEveryNextRunAtMs(everyMs, anchor, anchor), anchor + everyMs);
		assert.equal(
			computeEveryNextRunAtMs(everyMs, anchor, anchor + 29 * 60_000),
			anchor + 30 * 60_000,
		);
	});

	test('computeStaggerOffsetMs is stable', () => {
		const first = computeStaggerOffsetMs('job-a', 300_000);
		const second = computeStaggerOffsetMs('job-a', 300_000);
		assert.equal(first, second);
		assert.ok(first >= 0 && first < 300_000);
	});
});

describe('heartbeat text utils', () => {
	test('isHeartbeatContentEffectivelyEmpty ignores headers and empty checkboxes', () => {
		const text = `
# Header

- [ ]
## Another
`;
		assert.equal(isHeartbeatContentEffectivelyEmpty(text), true);
		assert.equal(isHeartbeatContentEffectivelyEmpty('# Title\n\n- follow up'), false);
	});

	test('stripHeartbeatToken suppresses short ack suffixes', () => {
		assert.equal(stripHeartbeatToken('HEARTBEAT_OK'), '');
		assert.equal(stripHeartbeatToken('HEARTBEAT_OK acknowledged', { ackMaxChars: 50 }), '');
		assert.equal(
			stripHeartbeatToken('HEARTBEAT_OK Please notify user about deployment', {
				ackMaxChars: 10,
			}),
			'Please notify user about deployment',
		);
	});

	test('isSilentReplyText handles heartbeat/no-reply sentinels', () => {
		assert.equal(isSilentReplyText(''), true);
		assert.equal(isSilentReplyText('NO_REPLY'), true);
		assert.equal(isSilentReplyText('HEARTBEAT_OK'), true);
		assert.equal(isSilentReplyText('ship it'), false);
	});
});
