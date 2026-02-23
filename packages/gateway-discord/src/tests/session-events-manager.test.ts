import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import type { GatewayWsClient } from '@lherron/gateway-core';
import { SessionEventsManager } from '../session-events-manager.js';

class FakeGatewayWsClient extends EventEmitter {
	readonly sent: Array<{ type: string; payload: unknown }> = [];

	send(type: string, payload: unknown): void {
		this.sent.push({ type, payload });
	}
}

describe('SessionEventsManager internal run suppression', () => {
	test('ignores internal runs and suppresses subsequent events for that runId', () => {
		const ws = new FakeGatewayWsClient();
		const renders: Array<{ projectId: string; runId: string }> = [];

		const manager = new SessionEventsManager(
			ws as unknown as GatewayWsClient,
			'gateway-test',
			(projectId, runId) => {
				renders.push({ projectId, runId });
			},
		);

		manager.subscribe('control-plane');
		assert.equal(ws.sent.length, 1);
		assert.equal(ws.sent[0].type, 'gateway.session.subscribe');

		ws.emit('cp.session.subscribe.ack', {
			payload: {
				projectId: 'control-plane',
				mode: 'watch',
				streamId: 'main',
				snapshot: {
					seq: 0,
					runs: [],
				},
			},
		});

		ws.emit('cp.session.event', {
			payload: {
				projectId: 'control-plane',
				streamId: 'main',
				seq: 1,
				runId: 'run-internal',
				run: { visibility: 'internal' },
				event: {
					type: 'run_queued',
					runId: 'run-internal',
					projectId: 'control-plane',
					queuedAt: 1,
					input: { content: 'hidden' },
				},
			},
		});

		assert.equal(manager.getRunState('control-plane', 'run-internal'), undefined);
		assert.equal(renders.length, 0);

		ws.emit('cp.session.event', {
			payload: {
				projectId: 'control-plane',
				streamId: 'main',
				seq: 2,
				runId: 'run-internal',
				event: {
					type: 'run_started',
					runId: 'run-internal',
					projectId: 'control-plane',
					startedAt: 2,
				},
			},
		});

		assert.equal(manager.getRunState('control-plane', 'run-internal'), undefined);
		assert.equal(renders.length, 0);

		ws.emit('cp.session.event', {
			payload: {
				projectId: 'control-plane',
				streamId: 'main',
				seq: 3,
				runId: 'run-user',
				event: {
					type: 'run_queued',
					runId: 'run-user',
					projectId: 'control-plane',
					queuedAt: 3,
					input: { content: 'visible' },
				},
			},
		});

		assert.ok(manager.getRunState('control-plane', 'run-user'));
		assert.equal(renders.length, 1);
		assert.equal(renders[0].runId, 'run-user');
	});
});
