import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ControlPlaneSessionEvent, Envelope, RexSessionEvent } from '@lherron/shared';
import { EventHub } from '../event-hub.js';

function findEnvelopes<T extends object>(messages: Envelope[], type: string): Array<Envelope<T>> {
	return messages.filter((message) => message.type === type) as Array<Envelope<T>>;
}

describe('EventHub run metadata and internal replay filtering', () => {
	test('attaches run metadata to emitted cp.session.event payloads', () => {
		const sent: Envelope[] = [];
		const eventHub = new EventHub(
			(_gatewayId, env) => sent.push(env),
			() => [],
			() => undefined,
			undefined,
			{
				getRunMeta: (runId) =>
					runId === 'run-internal'
						? { visibility: 'internal', kind: 'heartbeat' }
						: { visibility: 'user', kind: 'chat' },
			},
		);

		eventHub.subscribe('gw-1', {
			projectId: 'control-plane',
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
		});

		const userEvent: RexSessionEvent = {
			type: 'run_started',
			runId: 'run-user',
			projectId: 'control-plane',
			startedAt: Date.now(),
		};
		eventHub.emit('control-plane', userEvent, 'run-user');

		const internalEvent: RexSessionEvent = {
			type: 'run_started',
			runId: 'run-internal',
			projectId: 'control-plane',
			startedAt: Date.now(),
		};
		eventHub.emit('control-plane', internalEvent, 'run-internal');

		const events = findEnvelopes<ControlPlaneSessionEvent>(sent, 'cp.session.event');
		assert.equal(events.length, 2);
		assert.equal(events[0].payload.run?.visibility, 'user');
		assert.equal(events[0].payload.run?.kind, 'chat');
		assert.equal(events[1].payload.run?.visibility, 'internal');
		assert.equal(events[1].payload.run?.kind, 'heartbeat');
	});

	test('excludes internal runs from replay on reconnect snapshots', () => {
		const sent: Envelope[] = [];
		const eventHub = new EventHub(
			(_gatewayId, env) => sent.push(env),
			() => [],
			() => undefined,
			undefined,
			{
				getRunMeta: (runId) =>
					runId === 'run-internal'
						? { visibility: 'internal', kind: 'heartbeat' }
						: { visibility: 'user', kind: 'chat' },
			},
		);

		eventHub.emit(
			'control-plane',
			{
				type: 'run_started',
				runId: 'run-internal',
				projectId: 'control-plane',
				startedAt: Date.now(),
			},
			'run-internal',
		);
		eventHub.emit(
			'control-plane',
			{
				type: 'run_started',
				runId: 'run-user',
				projectId: 'control-plane',
				startedAt: Date.now(),
			},
			'run-user',
		);

		eventHub.subscribe('gw-2', {
			projectId: 'control-plane',
			mode: 'watch',
			streamId: 'main',
			wantSnapshot: true,
			since: { seq: 0 },
		});

		const acks = findEnvelopes<Record<string, unknown>>(sent, 'cp.session.subscribe.ack');
		assert.equal(acks.length, 1);
		const snapshot = (acks[0].payload as { snapshot?: { replay?: Array<{ runId?: string }> } })
			.snapshot;
		const replay = snapshot?.replay ?? [];
		assert.equal(replay.length, 1);
		assert.equal(replay[0].runId, 'run-user');
	});
});
