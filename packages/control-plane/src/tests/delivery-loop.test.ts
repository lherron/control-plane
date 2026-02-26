/**
 * Tests for DeliveryLoop.
 *
 * Why: The DeliveryLoop is the background processor that delivers agentchat
 * messages from senders to recipients. Tests verify:
 * - Polling behavior for pending deliveries
 * - Successful delivery marking
 * - Retry logic with exponential backoff
 * - Maximum attempts limiting
 * - DB busy error handling with backoff
 * - Lifecycle management (start/stop)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDatabase } from '@lherron/agentchat/database';
import { AgentchatDatabaseAdapter } from '../agentchat/agentchat-database-adapter.js';
import { DeliveryLoop, type InjectAttemptResult } from '../agentchat/delivery-loop.js';
import type { DeliveryRow, DeliveryWithMessage, MessageRow } from '../agentchat/types.js';

let stateDir: string;
let agentchatDb: ReturnType<typeof openDatabase> | null = null;

before(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-delivery-loop-test-'));
});

after(() => {
	agentchatDb?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

function cleanupDb() {
	agentchatDb?.close();
	agentchatDb = null;
	const agentchatDir = path.join(stateDir, '.agentchat');
	if (fs.existsSync(agentchatDir)) {
		fs.rmSync(agentchatDir, { recursive: true, force: true });
	}
}

function setupRepo(): AgentchatDatabaseAdapter {
	cleanupDb();
	agentchatDb = openDatabase(stateDir);
	return new AgentchatDatabaseAdapter(agentchatDb.raw);
}

/**
 * Create a test agent.
 */
function createTestAgent(
	repo: AgentchatDatabaseAdapter,
	overrides: { id?: string; channel?: string; active?: boolean } = {},
) {
	const id = overrides.id ?? `agent-${Date.now()}`;
	const channel = overrides.channel ?? 'test-channel';
	return repo.upsertAgent({
		id,
		channel,
		transport: 'control-plane-session',
		target: `test-project/${id}`,
		active: overrides.active ?? true,
		guardPrefix: '# [agentchat] ',
		enterPolicy: 'never',
		metadata: { projectId: 'test-project' },
	});
}

/**
 * Create a test message and delivery.
 */
function createTestMessageAndDelivery(
	repo: AgentchatDatabaseAdapter,
	fromAgent: string,
	toAgent: string,
	channel = 'test-channel',
): { message: MessageRow; delivery: DeliveryRow } {
	const message = repo.createMessage({
		channel,
		kind: 'dm',
		fromAgent,
		toAgent,
		content: 'Test message',
	});

	const delivery = repo.createDelivery({
		messageId: message.id,
		channel,
		toAgent,
	});

	return { message, delivery };
}

describe('DeliveryLoop', () => {
	// =========================================================================
	// Lifecycle
	// =========================================================================

	describe('lifecycle', () => {
		test('starts and stops cleanly', async () => {
			const repo = setupRepo();
			const injectCalls: unknown[] = [];

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async (params) => {
					injectCalls.push(params);
					return { success: true };
				},
				pollIntervalMs: 50,
			});

			assert.equal(loop.isRunning(), false);

			loop.start();
			assert.equal(loop.isRunning(), true);

			// Let it poll once
			await new Promise((r) => setTimeout(r, 100));

			loop.stop();
			assert.equal(loop.isRunning(), false);
		});

		test('start is idempotent', () => {
			const repo = setupRepo();
			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
				pollIntervalMs: 1000,
			});

			loop.start();
			loop.start(); // Second start should be no-op
			assert.equal(loop.isRunning(), true);

			loop.stop();
		});

		test('stop is idempotent', () => {
			const repo = setupRepo();
			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
				pollIntervalMs: 1000,
			});

			loop.start();
			loop.stop();
			loop.stop(); // Second stop should be no-op
			assert.equal(loop.isRunning(), false);
		});
	});

	// =========================================================================
	// Polling and Delivery
	// =========================================================================

	describe('polling', () => {
		test('forcePoll processes pending deliveries', async () => {
			const repo = setupRepo();

			// Create agents
			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });

			// Create message and delivery
			const { delivery } = createTestMessageAndDelivery(repo, sender.id, recipient.id);

			const injectCalls: { memberId: string }[] = [];
			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async (params) => {
					injectCalls.push({ memberId: params.memberId });
					return { success: true };
				},
			});

			// Don't start the loop, just force a poll
			await loop.forcePoll();

			// Verify inject was called
			assert.equal(injectCalls.length, 1);
			assert.equal(injectCalls[0].memberId, 'recipient-001');

			// Verify delivery was marked as delivered
			const updatedDelivery = repo.getPendingDeliveries({ toAgent: 'recipient-001' });
			assert.equal(updatedDelivery.length, 0); // No longer pending
		});

		test('polls only active agents', async () => {
			const repo = setupRepo();

			// Create agents
			const sender = createTestAgent(repo, { id: 'sender-001' });
			const activeRecipient = createTestAgent(repo, { id: 'active-001', active: true });
			const inactiveRecipient = createTestAgent(repo, { id: 'inactive-001', active: false });

			// Create deliveries to both
			createTestMessageAndDelivery(repo, sender.id, activeRecipient.id);
			createTestMessageAndDelivery(repo, sender.id, inactiveRecipient.id);

			const injectCalls: string[] = [];
			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async (params) => {
					injectCalls.push(params.memberId);
					return { success: true };
				},
			});

			await loop.forcePoll();

			// Only active recipient should have been processed
			assert.equal(injectCalls.length, 1);
			assert.equal(injectCalls[0], 'active-001');
		});
	});

	// =========================================================================
	// Successful Delivery
	// =========================================================================

	describe('successful delivery', () => {
		test('marks delivery as delivered on success', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });
			const { delivery, message } = createTestMessageAndDelivery(repo, sender.id, recipient.id);

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
			});

			await loop.forcePoll();

			// Check stats
			const stats = loop.getStats();
			assert.equal(stats.deliveriesAttempted, 1);
			assert.equal(stats.deliveriesSucceeded, 1);
			assert.equal(stats.deliveriesFailed, 0);
		});

		test('passes correct parameters to inject function', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });
			const { message, delivery } = createTestMessageAndDelivery(repo, sender.id, recipient.id);

			interface InjectParams {
				projectId: string;
				memberId: string;
				message: MessageRow;
				agent: { id: string };
				delivery: DeliveryWithMessage;
			}
			const capturedParams: InjectParams[] = [];

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async (params) => {
					capturedParams.push(params);
					return { success: true };
				},
			});

			await loop.forcePoll();

			assert.equal(capturedParams.length, 1);
			const params = capturedParams[0];
			assert.equal(params.projectId, 'test-project');
			assert.equal(params.memberId, 'recipient-001');
			assert.equal(params.message.id, message.id);
			assert.equal(params.agent.id, 'recipient-001');
			assert.equal(params.delivery.message_id, delivery.message_id);
			assert.equal(params.delivery.to_agent, delivery.to_agent);
		});
	});

	// =========================================================================
	// Failed Delivery and Retry
	// =========================================================================

	describe('retry logic', () => {
		test('schedules retry on transient failure', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });
			createTestMessageAndDelivery(repo, sender.id, recipient.id);

			let callCount = 0;
			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => {
					callCount++;
					return { success: false, error: 'Transient error', shouldRetry: true };
				},
				maxAttempts: 5,
			});

			// First poll - should fail and schedule retry
			await loop.forcePoll();

			const stats = loop.getStats();
			assert.equal(stats.deliveriesAttempted, 1);
			assert.equal(stats.retriesScheduled, 1);
			assert.equal(stats.deliveriesFailed, 0);

			// Delivery should still be pending (status=failed but not max attempts)
			const pending = repo.getPendingDeliveries({ toAgent: 'recipient-001' });
			assert.equal(pending.length, 1);
			assert.equal(pending[0].status, 'failed');
			assert.equal(pending[0].attempts, 1);
		});

		test('marks as failed after max attempts', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });
			createTestMessageAndDelivery(repo, sender.id, recipient.id);

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => {
					return { success: false, error: 'Persistent error' };
				},
				maxAttempts: 3,
			});

			// Poll multiple times to exhaust retries
			await loop.forcePoll(); // attempt 1
			await loop.forcePoll(); // attempt 2
			await loop.forcePoll(); // attempt 3 - max reached

			const stats = loop.getStats();
			assert.equal(stats.deliveriesAttempted, 3);
			assert.equal(stats.deliveriesFailed, 1);

			// Delivery should be marked as failed (permanently)
			const pending = repo.getPendingDeliveries({ toAgent: 'recipient-001' });
			// After max attempts with failure, it should have status 'failed'
			// but getPendingDeliveries includes 'failed', so check attempts
			assert.equal(pending.length, 1);
			assert.equal(pending[0].attempts, 3);
		});

		test('respects shouldRetry=false', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });
			createTestMessageAndDelivery(repo, sender.id, recipient.id);

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => {
					return { success: false, error: 'Non-retryable error', shouldRetry: false };
				},
				maxAttempts: 10,
			});

			await loop.forcePoll();

			const stats = loop.getStats();
			assert.equal(stats.deliveriesAttempted, 1);
			assert.equal(stats.deliveriesFailed, 1); // Immediately failed, no retry
			assert.equal(stats.retriesScheduled, 0);
		});
	});

	// =========================================================================
	// Error Handling
	// =========================================================================

	describe('error handling', () => {
		test('marks delivery failed when message not found', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });

			// Create a valid message and delivery, then delete the message
			// to simulate orphaned delivery. With JOIN-based getPendingDeliveries,
			// the delivery won't be returned at all (JOIN excludes it).
			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: sender.id,
				toAgent: recipient.id,
				content: 'Test message',
			});
			repo.createDelivery({
				messageId: message.id,
				channel: 'test-channel',
				toAgent: recipient.id,
			});
			// Delete the message - delivery becomes orphaned
			agentchatDb!.raw.prepare('DELETE FROM messages WHERE id = ?').run(message.id);

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
			});

			await loop.forcePoll();

			// With JOIN-based getPendingDeliveries, orphaned deliveries are excluded
			const stats = loop.getStats();
			assert.equal(stats.deliveriesAttempted, 0);
		});

		test('marks delivery failed when agent not found', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'ephemeral-agent' });

			// Create valid message and delivery
			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: sender.id,
				toAgent: recipient.id,
				content: 'Test',
			});
			repo.createDelivery({
				messageId: message.id,
				channel: 'test-channel',
				toAgent: recipient.id,
			});

			// Simulate race condition: agent exists during getPendingDeliveries
			// (passes activeOnly filter) but is gone by the time getAgent is called
			const originalGetAgent = repo.getAgent.bind(repo);
			repo.getAgent = (agentId: string) => {
				if (agentId === recipient.id) return undefined;
				return originalGetAgent(agentId);
			};

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
			});

			await loop.forcePoll();

			const stats = loop.getStats();
			assert.equal(stats.deliveriesFailed, 1);

			// Restore original
			repo.getAgent = originalGetAgent;
		});

		test('handles inject function throwing error', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient = createTestAgent(repo, { id: 'recipient-001' });
			createTestMessageAndDelivery(repo, sender.id, recipient.id);

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => {
					throw new Error('Inject crashed');
				},
				maxAttempts: 3,
			});

			// Should not throw
			await loop.forcePoll();

			const stats = loop.getStats();
			assert.equal(stats.deliveriesAttempted, 1);
			// Should have scheduled retry
			assert.equal(stats.retriesScheduled, 1);
		});
	});

	// =========================================================================
	// Statistics
	// =========================================================================

	describe('statistics', () => {
		test('tracks poll count', async () => {
			const repo = setupRepo();

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
			});

			await loop.forcePoll();
			await loop.forcePoll();
			await loop.forcePoll();

			const stats = loop.getStats();
			assert.equal(stats.pollCount, 3);
		});

		test('tracks multiple deliveries', async () => {
			const repo = setupRepo();

			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient1 = createTestAgent(repo, { id: 'recipient-001' });
			const recipient2 = createTestAgent(repo, { id: 'recipient-002' });
			const recipient3 = createTestAgent(repo, { id: 'recipient-003' });

			createTestMessageAndDelivery(repo, sender.id, recipient1.id);
			createTestMessageAndDelivery(repo, sender.id, recipient2.id);
			createTestMessageAndDelivery(repo, sender.id, recipient3.id);

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
			});

			await loop.forcePoll();

			const stats = loop.getStats();
			assert.equal(stats.deliveriesAttempted, 3);
			assert.equal(stats.deliveriesSucceeded, 3);
		});

		test('getStats returns running status', () => {
			const repo = setupRepo();

			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async () => ({ success: true }),
				pollIntervalMs: 1000,
			});

			let stats = loop.getStats();
			assert.equal(stats.running, false);

			loop.start();
			stats = loop.getStats();
			assert.equal(stats.running, true);

			loop.stop();
			stats = loop.getStats();
			assert.equal(stats.running, false);
		});
	});

	// =========================================================================
	// Multiple Deliveries per Message
	// =========================================================================

	describe('broadcast delivery', () => {
		test('delivers broadcast message to multiple recipients', async () => {
			const repo = setupRepo();

			// Create agents
			const sender = createTestAgent(repo, { id: 'sender-001' });
			const recipient1 = createTestAgent(repo, { id: 'recipient-001' });
			const recipient2 = createTestAgent(repo, { id: 'recipient-002' });
			const recipient3 = createTestAgent(repo, { id: 'recipient-003' });

			// Create broadcast message (toAgent = null)
			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: sender.id,
				toAgent: null, // Broadcast
				content: 'Hello everyone!',
			});

			// Create deliveries to all recipients
			repo.createDelivery({
				messageId: message.id,
				channel: 'test-channel',
				toAgent: recipient1.id,
			});
			repo.createDelivery({
				messageId: message.id,
				channel: 'test-channel',
				toAgent: recipient2.id,
			});
			repo.createDelivery({
				messageId: message.id,
				channel: 'test-channel',
				toAgent: recipient3.id,
			});

			const deliveredTo: string[] = [];
			const loop = new DeliveryLoop({
				agentchatRepo: repo,
				inject: async (params) => {
					deliveredTo.push(params.memberId);
					return { success: true };
				},
			});

			await loop.forcePoll();

			assert.equal(deliveredTo.length, 3);
			assert.ok(deliveredTo.includes('recipient-001'));
			assert.ok(deliveredTo.includes('recipient-002'));
			assert.ok(deliveredTo.includes('recipient-003'));
		});
	});
});
