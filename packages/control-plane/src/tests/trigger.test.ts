/**
 * Tests for Turn Trigger mechanism.
 *
 * Why: The turn trigger controls when agentchat.inbox runs are enqueued.
 * Tests verify:
 * - Coalescing: at most one pending run per member
 * - Rate limiting: max turns per minute
 * - Run enqueueing with correct metadata
 * - Clearing pending runs
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { NormalizedInput, Run } from '@lherron/shared';
import { type TriggerRunManager, TurnTrigger } from '../agentchat/trigger.js';
import type { MessageRow } from '../agentchat/types.js';

/**
 * Create a mock run manager.
 */
function createMockRunManager(
	options: {
		activeRun?: Run | undefined;
		onEnqueue?: (input: NormalizedInput) => void;
	} = {},
): TriggerRunManager {
	let runCounter = 0;
	return {
		getActiveRunForSession: () => options.activeRun,
		enqueue: (input: NormalizedInput): Run => {
			options.onEnqueue?.(input);
			runCounter++;
			return {
				runId: `run-${runCounter}`,
				projectId: input.projectId,
				createdAt: Date.now(),
				input,
				ui: input.ui,
				status: 'queued',
				kind: input.metadata?.kind as string | undefined,
			};
		},
	};
}

/**
 * Create a test message.
 */
function createTestMessage(overrides: Partial<MessageRow> = {}): MessageRow {
	return {
		id: 1,
		channel: 'test-channel',
		kind: 'dm',
		from_agent: 'sender-agent',
		to_agent: 'recipient-agent',
		thread_id: null,
		content: 'Test message',
		meta: null,
		timestamp: new Date().toISOString(),
		...overrides,
	};
}

describe('TurnTrigger', () => {
	// =========================================================================
	// Basic Triggering Tests
	// =========================================================================

	describe('Basic Triggering', () => {
		test('triggers a run when no pending run exists', async () => {
			const runManager = createMockRunManager();
			const trigger = new TurnTrigger({ runManager });

			const result = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message: createTestMessage(),
			});

			assert.equal(result.triggered, true);
			assert.ok(result.runId);
			assert.equal(result.coalesced, undefined);
			assert.equal(result.rateLimited, undefined);
		});

		test('enqueues run with correct metadata', async () => {
			let enqueuedInput: NormalizedInput | undefined;
			const runManager = createMockRunManager({
				onEnqueue: (input) => {
					enqueuedInput = input;
				},
			});
			const trigger = new TurnTrigger({ runManager });

			const message = createTestMessage({ id: 42, from_agent: 'sender-xyz' });

			await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message,
			});

			assert.ok(enqueuedInput, 'enqueuedInput should be defined');
			const input = enqueuedInput as NormalizedInput;
			assert.equal(input.projectId, 'test-project');
			assert.equal(input.gatewayId, 'agentchat');
			assert.equal(input.metadata?.sessionId, 'session-abc');
			assert.equal(input.metadata?.kind, 'agentchat.inbox');
			assert.equal(input.metadata?.agentId, 'member-123');
			// triggerMessageId is converted to string in the implementation
			assert.equal(input.metadata?.triggerMessageId, '42');
			assert.equal(input.metadata?.triggerFromAgent, 'sender-xyz');
		});
	});

	// =========================================================================
	// Coalescing Tests
	// =========================================================================

	describe('Coalescing', () => {
		test('coalesces when there is an active agentchat.inbox run', async () => {
			const activeRun: Run = {
				runId: 'existing-run',
				projectId: 'test-project',
				createdAt: Date.now(),
				input: {} as NormalizedInput,
				ui: { gatewayId: 'agentchat', kind: 'stream', id: 'main' },
				status: 'running',
				kind: 'agentchat.inbox',
			};

			const runManager = createMockRunManager({ activeRun });
			const trigger = new TurnTrigger({ runManager });

			// First trigger - should set up tracking
			const result1 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message: createTestMessage(),
			});

			// With an active run of kind agentchat.inbox, this should coalesce
			assert.equal(result1.triggered, false);
			assert.equal(result1.coalesced, true);
		});

		test('coalesces subsequent triggers while run is pending', async () => {
			let enqueueCount = 0;
			let activeRunToReturn: Run | undefined;

			const runManager: TriggerRunManager = {
				getActiveRunForSession: () => activeRunToReturn,
				enqueue: (input: NormalizedInput): Run => {
					enqueueCount++;
					const run: Run = {
						runId: `run-${enqueueCount}`,
						projectId: input.projectId,
						createdAt: Date.now(),
						input,
						ui: input.ui,
						status: 'queued',
						kind: input.metadata?.kind as string | undefined,
					};
					// Simulate run becoming active after enqueue
					activeRunToReturn = { ...run, status: 'running' };
					return run;
				},
			};

			const trigger = new TurnTrigger({ runManager });
			const message = createTestMessage();

			// First trigger - should enqueue
			const result1 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message,
			});
			assert.equal(result1.triggered, true);
			assert.equal(enqueueCount, 1);

			// Second trigger - should coalesce because activeRun is now set
			const result2 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message,
			});

			assert.equal(result2.triggered, false);
			assert.equal(result2.coalesced, true);
			assert.equal(enqueueCount, 1); // Should not have enqueued again
		});

		test('clears pending run tracking', async () => {
			const runManager = createMockRunManager();
			const trigger = new TurnTrigger({ runManager });

			// First trigger
			await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message: createTestMessage(),
			});

			// Clear the pending run
			trigger.clearPendingRun('test-project', 'member-123');

			// Next trigger should create a new run (not coalesce)
			const result = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message: createTestMessage(),
			});

			assert.equal(result.triggered, true);
		});

		test('different members are tracked separately', async () => {
			let enqueueCount = 0;
			const runManager = createMockRunManager({
				onEnqueue: () => {
					enqueueCount++;
				},
			});
			const trigger = new TurnTrigger({ runManager });

			// Trigger for member-1
			const result1 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-1',
				sessionId: 'session-1',
				message: createTestMessage(),
			});

			// Trigger for member-2 (different member)
			const result2 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-2',
				sessionId: 'session-2',
				message: createTestMessage(),
			});

			// Both should trigger separate runs
			assert.equal(result1.triggered, true);
			assert.equal(result2.triggered, true);
			assert.equal(enqueueCount, 2);
		});
	});

	// =========================================================================
	// Rate Limiting Tests
	// =========================================================================

	describe('Rate Limiting', () => {
		test('rate limits after maxTurnsPerMinute', async () => {
			let enqueueCount = 0;
			const runManager = createMockRunManager({
				onEnqueue: () => {
					enqueueCount++;
				},
			});

			// Very low rate limit for testing
			const trigger = new TurnTrigger({ runManager, maxTurnsPerMinute: 2 });

			// First trigger - should succeed
			const result1 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message: createTestMessage(),
			});
			trigger.clearPendingRun('test-project', 'member-123'); // Clear so we can trigger again

			// Second trigger - should succeed
			const result2 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message: createTestMessage(),
			});
			trigger.clearPendingRun('test-project', 'member-123');

			// Third trigger - should be rate limited
			const result3 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-123',
				sessionId: 'session-abc',
				message: createTestMessage(),
			});

			assert.equal(result1.triggered, true);
			assert.equal(result2.triggered, true);
			assert.equal(result3.triggered, false);
			assert.equal(result3.rateLimited, true);
			assert.equal(enqueueCount, 2);
		});

		test('different members have separate rate limits', async () => {
			const runManager = createMockRunManager();
			const trigger = new TurnTrigger({ runManager, maxTurnsPerMinute: 1 });

			// First trigger for member-1 (should succeed)
			const result1 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-1',
				sessionId: 'session-1',
				message: createTestMessage(),
			});
			trigger.clearPendingRun('test-project', 'member-1');

			// Second trigger for member-1 (should be rate limited)
			const result2 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-1',
				sessionId: 'session-1',
				message: createTestMessage(),
			});

			// First trigger for member-2 (different member, should succeed)
			const result3 = await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-2',
				sessionId: 'session-2',
				message: createTestMessage(),
			});

			assert.equal(result1.triggered, true);
			assert.equal(result2.rateLimited, true);
			assert.equal(result3.triggered, true);
		});
	});

	// =========================================================================
	// Statistics Tests
	// =========================================================================

	describe('Statistics', () => {
		test('tracks pending runs count', async () => {
			const runManager = createMockRunManager();
			const trigger = new TurnTrigger({ runManager });

			assert.equal(trigger.getStats().pendingRunsCount, 0);

			await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-1',
				sessionId: 'session-1',
				message: createTestMessage(),
			});

			assert.equal(trigger.getStats().pendingRunsCount, 1);

			await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-2',
				sessionId: 'session-2',
				message: createTestMessage(),
			});

			assert.equal(trigger.getStats().pendingRunsCount, 2);

			trigger.clearPendingRun('test-project', 'member-1');

			assert.equal(trigger.getStats().pendingRunsCount, 1);
		});

		test('tracks rate limited members count', async () => {
			const runManager = createMockRunManager();
			const trigger = new TurnTrigger({ runManager, maxTurnsPerMinute: 1 });

			assert.equal(trigger.getStats().rateLimitedMembers, 0);

			// Trigger and exhaust rate limit for member-1
			await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-1',
				sessionId: 'session-1',
				message: createTestMessage(),
			});
			trigger.clearPendingRun('test-project', 'member-1');

			// This should hit rate limit
			await trigger.triggerTurn({
				projectId: 'test-project',
				memberId: 'member-1',
				sessionId: 'session-1',
				message: createTestMessage(),
			});

			assert.equal(trigger.getStats().rateLimitedMembers, 1);
		});
	});
});
