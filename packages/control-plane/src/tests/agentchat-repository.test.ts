/**
 * Tests for agentchat repository storage.
 *
 * Why: The agentchat system enables roster members to communicate via
 * broadcast/DM messages. This tests the database layer for agents, messages,
 * deliveries, claims, and session inbox functionality.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { AgentchatRepositoryDb } from '../db/repositories/agentchat-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;

before(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-agentchat-test-'));
});

after(() => {
	sqliteState?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

function cleanupDb() {
	sqliteState?.close();
	sqliteState = null;
	const dbPath = path.join(stateDir, 'control-plane.db');
	if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
	if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
	if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);
}

function setupDb(): AgentchatRepositoryDb {
	cleanupDb();
	sqliteState = SqliteState.open({ stateDir });
	return new AgentchatRepositoryDb(sqliteState.db);
}

describe('AgentchatRepositoryDb', () => {
	// =========================================================================
	// Agents
	// =========================================================================

	describe('agents', () => {
		test('upserts a new agent', () => {
			const repo = setupDb();

			const agent = repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/agent-001',
				active: true,
				metadata: { projectId: 'test-project', roleName: 'coordinator' },
			});

			assert.equal(agent.id, 'agent-001');
			assert.equal(agent.channel, 'test-project');
			assert.equal(agent.transport, 'control-plane-session');
			assert.equal(agent.target, 'test-project/agent-001');
			assert.equal(agent.active, 1);
			assert.equal(agent.guardPrefix, '# [agentchat] ');
			assert.equal(agent.enterPolicy, 'never');
			assert.deepEqual(agent.metadata, { projectId: 'test-project', roleName: 'coordinator' });
			assert.ok(agent.createdAt > 0);
			assert.ok(agent.updatedAt > 0);
		});

		test('updates an existing agent', () => {
			const repo = setupDb();

			// Create initial agent
			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/agent-001',
				active: true,
			});

			// Update the agent
			const updated = repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/agent-001',
				active: false,
				metadata: { projectId: 'test-project', roleName: 'updated-role' },
			});

			assert.equal(updated.active, 0);
			assert.deepEqual(updated.metadata, { projectId: 'test-project', roleName: 'updated-role' });
		});

		test('gets agent by ID', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-002',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/agent-002',
			});

			const agent = repo.getAgent('agent-002');
			assert.ok(agent);
			assert.equal(agent.id, 'agent-002');
		});

		test('returns undefined for non-existent agent', () => {
			const repo = setupDb();
			const agent = repo.getAgent('non-existent');
			assert.equal(agent, undefined);
		});

		test('lists agents by channel', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-a',
				channel: 'project-1',
				transport: 'control-plane-session',
				target: 'project-1/agent-a',
			});
			repo.upsertAgent({
				id: 'agent-b',
				channel: 'project-1',
				transport: 'control-plane-session',
				target: 'project-1/agent-b',
			});
			repo.upsertAgent({
				id: 'agent-c',
				channel: 'project-2',
				transport: 'control-plane-session',
				target: 'project-2/agent-c',
			});

			const project1Agents = repo.getAgentsByChannel('project-1');
			assert.equal(project1Agents.length, 2);
			assert.ok(project1Agents.some((a) => a.id === 'agent-a'));
			assert.ok(project1Agents.some((a) => a.id === 'agent-b'));

			const project2Agents = repo.getAgentsByChannel('project-2');
			assert.equal(project2Agents.length, 1);
			assert.equal(project2Agents[0].id, 'agent-c');
		});

		test('sets agent active status', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/agent-001',
				active: true,
			});

			repo.setAgentActive('agent-001', false);
			let agent = repo.getAgent('agent-001');
			assert.equal(agent?.active, 0);

			repo.setAgentActive('agent-001', true);
			agent = repo.getAgent('agent-001');
			assert.equal(agent?.active, 1);
		});
	});

	// =========================================================================
	// Messages
	// =========================================================================

	describe('messages', () => {
		test('creates a broadcast message', () => {
			const repo = setupDb();

			// Create an agent first (for foreign key)
			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Hello everyone!',
				meta: { source: 'roster' },
			});

			assert.ok(message.id > 0);
			assert.equal(message.channel, 'test-channel');
			assert.equal(message.kind, 'chat');
			assert.equal(message.fromAgent, 'sender-001');
			assert.equal(message.toAgent, null);
			assert.equal(message.content, 'Hello everyone!');
			assert.deepEqual(message.meta, { source: 'roster' });
			assert.ok(message.createdAt > 0);
		});

		test('creates a direct message', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});
			repo.upsertAgent({
				id: 'recipient-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/recipient-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'recipient-001',
				content: 'Hello directly!',
			});

			assert.equal(message.kind, 'dm');
			assert.equal(message.toAgent, 'recipient-001');
		});

		test('gets message by ID', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			const created = repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Test message',
			});

			const fetched = repo.getMessage(created.id);
			assert.ok(fetched);
			assert.equal(fetched.id, created.id);
			assert.equal(fetched.content, 'Test message');
		});

		test('lists messages in channel', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Message 1',
			});
			repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Message 2',
			});
			repo.createMessage({
				channel: 'other-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Other channel',
			});

			const messages = repo.getMessages('test-channel');
			assert.equal(messages.length, 2);
		});

		test('lists messages with limit and after options', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			const msg1 = repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Message 1',
			});
			repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Message 2',
			});
			repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Message 3',
			});

			// Get messages after first one
			const afterFirst = repo.getMessages('test-channel', { after: msg1.id });
			assert.equal(afterFirst.length, 2);

			// Get with limit
			const limited = repo.getMessages('test-channel', { limit: 2 });
			assert.equal(limited.length, 2);
		});

		test('lists messages filtered by kind', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Chat 1',
			});
			repo.createMessage({
				channel: 'test-channel',
				kind: 'status',
				fromAgent: 'sender-001',
				content: 'Status 1',
			});
			repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'sender-001',
				content: 'Chat 2',
			});

			const chatMessages = repo.getMessages('test-channel', { kind: 'chat' });
			assert.equal(chatMessages.length, 2);

			const statusMessages = repo.getMessages('test-channel', { kind: 'status' });
			assert.equal(statusMessages.length, 1);
		});

		test('lists direct messages for agent', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-a',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-a',
			});
			repo.upsertAgent({
				id: 'agent-b',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-b',
			});
			repo.upsertAgent({
				id: 'agent-c',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-c',
			});

			// DM from A to B
			repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'agent-a',
				toAgent: 'agent-b',
				content: 'A to B',
			});
			// DM from B to A
			repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'agent-b',
				toAgent: 'agent-a',
				content: 'B to A',
			});
			// DM from C to B
			repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'agent-c',
				toAgent: 'agent-b',
				content: 'C to B',
			});
			// Broadcast from A (not a DM)
			repo.createMessage({
				channel: 'test-channel',
				kind: 'chat',
				fromAgent: 'agent-a',
				content: 'Broadcast',
			});

			const agentADms = repo.getDirectMessages('agent-a');
			assert.equal(agentADms.length, 2); // A to B and B to A

			const agentBDms = repo.getDirectMessages('agent-b');
			assert.equal(agentBDms.length, 3); // A to B, B to A, C to B
		});
	});

	// =========================================================================
	// Deliveries
	// =========================================================================

	describe('deliveries', () => {
		test('creates a delivery record', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});
			repo.upsertAgent({
				id: 'recipient-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/recipient-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'recipient-001',
				content: 'Test DM',
			});

			const delivery = repo.createDelivery({
				messageId: message.id,
				toAgent: 'recipient-001',
			});

			assert.ok(delivery.id > 0);
			assert.equal(delivery.messageId, message.id);
			assert.equal(delivery.toAgent, 'recipient-001');
			assert.equal(delivery.status, 'pending');
			assert.equal(delivery.attempts, 0);
			assert.equal(delivery.lastError, null);
			assert.equal(delivery.deliveredAt, null);
		});

		test('gets pending deliveries', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});
			repo.upsertAgent({
				id: 'recipient-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/recipient-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'recipient-001',
				content: 'Test DM',
			});

			repo.createDelivery({ messageId: message.id, toAgent: 'recipient-001' });

			const pending = repo.getPendingDeliveries();
			assert.equal(pending.length, 1);
			assert.equal(pending[0].status, 'pending');
		});

		test('gets pending deliveries filtered by agent', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});
			repo.upsertAgent({
				id: 'recipient-a',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/recipient-a',
			});
			repo.upsertAgent({
				id: 'recipient-b',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/recipient-b',
			});

			const msg1 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'recipient-a',
				content: 'To A',
			});
			const msg2 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'recipient-b',
				content: 'To B',
			});

			repo.createDelivery({ messageId: msg1.id, toAgent: 'recipient-a' });
			repo.createDelivery({ messageId: msg2.id, toAgent: 'recipient-b' });

			const forA = repo.getPendingDeliveries({ toAgent: 'recipient-a' });
			assert.equal(forA.length, 1);
			assert.equal(forA[0].toAgent, 'recipient-a');
		});

		test('updates delivery status', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});
			repo.upsertAgent({
				id: 'recipient-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/recipient-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'recipient-001',
				content: 'Test DM',
			});

			const delivery = repo.createDelivery({ messageId: message.id, toAgent: 'recipient-001' });

			repo.updateDeliveryStatus(delivery.id, 'failed', 'Session not found');

			const pending = repo.getPendingDeliveries({ status: 'failed' });
			assert.equal(pending.length, 1);
			assert.equal(pending[0].status, 'failed');
			assert.equal(pending[0].lastError, 'Session not found');
			assert.equal(pending[0].attempts, 1);
		});

		test('marks delivery as delivered', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});
			repo.upsertAgent({
				id: 'recipient-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/recipient-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'recipient-001',
				content: 'Test DM',
			});

			const delivery = repo.createDelivery({ messageId: message.id, toAgent: 'recipient-001' });

			repo.markDelivered(delivery.id);

			// Should not appear in pending deliveries anymore
			const pending = repo.getPendingDeliveries();
			assert.equal(pending.length, 0);
		});

		test('filters pending deliveries for active agents only', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});
			repo.upsertAgent({
				id: 'active-agent',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/active-agent',
				active: true,
			});
			repo.upsertAgent({
				id: 'inactive-agent',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/inactive-agent',
				active: false,
			});

			const msg1 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'active-agent',
				content: 'To active',
			});
			const msg2 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				toAgent: 'inactive-agent',
				content: 'To inactive',
			});

			repo.createDelivery({ messageId: msg1.id, toAgent: 'active-agent' });
			repo.createDelivery({ messageId: msg2.id, toAgent: 'inactive-agent' });

			const activeOnly = repo.getPendingDeliveries({ activeOnly: true });
			assert.equal(activeOnly.length, 1);
			assert.equal(activeOnly[0].toAgent, 'active-agent');
		});
	});

	// =========================================================================
	// Claims
	// =========================================================================

	describe('claims', () => {
		test('creates a claim', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});

			const claim = repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/main.ts',
				scope: 'file',
				note: 'Working on main module',
			});

			assert.ok(claim.id > 0);
			assert.equal(claim.channel, 'test-channel');
			assert.equal(claim.agentId, 'agent-001');
			assert.equal(claim.path, 'src/main.ts');
			assert.equal(claim.scope, 'file');
			assert.equal(claim.note, 'Working on main module');
			assert.equal(claim.expiresAt, null);
		});

		test('creates a claim with expiration', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});

			const expiresAt = Date.now() + 60000; // 1 minute
			const claim = repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/temp.ts',
				scope: 'file',
				expiresAt,
			});

			assert.equal(claim.expiresAt, expiresAt);
		});

		test('gets claim by channel and path', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});

			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/main.ts',
				scope: 'file',
			});

			const claim = repo.getClaim('test-channel', 'src/main.ts');
			assert.ok(claim);
			assert.equal(claim.path, 'src/main.ts');
		});

		test('returns undefined for non-existent claim', () => {
			const repo = setupDb();
			const claim = repo.getClaim('test-channel', 'non-existent.ts');
			assert.equal(claim, undefined);
		});

		test('returns undefined for expired claim', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});

			// Create with past expiration
			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/expired.ts',
				scope: 'file',
				expiresAt: Date.now() - 1000, // 1 second ago
			});

			const claim = repo.getClaim('test-channel', 'src/expired.ts');
			assert.equal(claim, undefined);
		});

		test('lists claims in channel', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});
			repo.upsertAgent({
				id: 'agent-002',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-002',
			});

			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/a.ts',
				scope: 'file',
			});
			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-002',
				path: 'src/b.ts',
				scope: 'file',
			});
			repo.createClaim({
				channel: 'other-channel',
				agentId: 'agent-001',
				path: 'src/c.ts',
				scope: 'file',
			});

			const claims = repo.getClaims('test-channel');
			assert.equal(claims.length, 2);
		});

		test('excludes expired claims from listing', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});

			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/valid.ts',
				scope: 'file',
			});
			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/expired.ts',
				scope: 'file',
				expiresAt: Date.now() - 1000,
			});

			const claims = repo.getClaims('test-channel');
			assert.equal(claims.length, 1);
			assert.equal(claims[0].path, 'src/valid.ts');
		});

		test('updates claim (upsert on same path)', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});
			repo.upsertAgent({
				id: 'agent-002',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-002',
			});

			// Original claim
			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/contested.ts',
				scope: 'file',
				note: 'Agent 1 working',
			});

			// Force override by agent 2
			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-002',
				path: 'src/contested.ts',
				scope: 'file',
				note: 'Agent 2 took over',
			});

			const claim = repo.getClaim('test-channel', 'src/contested.ts');
			assert.ok(claim);
			assert.equal(claim.agentId, 'agent-002');
			assert.equal(claim.note, 'Agent 2 took over');
		});

		test('deletes a claim', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'agent-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/agent-001',
			});

			repo.createClaim({
				channel: 'test-channel',
				agentId: 'agent-001',
				path: 'src/deletable.ts',
				scope: 'file',
			});

			const deleted = repo.deleteClaim('test-channel', 'src/deletable.ts');
			assert.equal(deleted, true);

			const claim = repo.getClaim('test-channel', 'src/deletable.ts');
			assert.equal(claim, undefined);
		});

		test('returns false when deleting non-existent claim', () => {
			const repo = setupDb();
			const deleted = repo.deleteClaim('test-channel', 'non-existent.ts');
			assert.equal(deleted, false);
		});
	});

	// =========================================================================
	// Session Inbox
	// =========================================================================

	describe('session inbox', () => {
		test('injects message to inbox', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				content: 'Test DM',
			});

			const result = repo.injectToInbox({
				projectId: 'test-project',
				memberId: 'member-001',
				sessionId: 'session-001',
				messageId: message.id,
				dedupeKey: `test-channel:${message.id}:member-001`,
			});

			assert.equal(result.created, true);
		});

		test('deduplicates inbox injection', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			const message = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				content: 'Test DM',
			});

			const dedupeKey = `test-channel:${message.id}:member-001`;

			// First injection
			const first = repo.injectToInbox({
				projectId: 'test-project',
				memberId: 'member-001',
				sessionId: 'session-001',
				messageId: message.id,
				dedupeKey,
			});

			// Second injection with same dedupeKey
			const second = repo.injectToInbox({
				projectId: 'test-project',
				memberId: 'member-001',
				sessionId: 'session-001',
				messageId: message.id,
				dedupeKey,
			});

			assert.equal(first.created, true);
			assert.equal(second.created, false);
		});

		test('gets unconsumed inbox entries', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			const msg1 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				content: 'Message 1',
			});
			const msg2 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				content: 'Message 2',
			});

			repo.injectToInbox({
				projectId: 'test-project',
				memberId: 'member-001',
				sessionId: 'session-001',
				messageId: msg1.id,
				dedupeKey: `key-${msg1.id}`,
			});
			repo.injectToInbox({
				projectId: 'test-project',
				memberId: 'member-001',
				sessionId: 'session-001',
				messageId: msg2.id,
				dedupeKey: `key-${msg2.id}`,
			});

			const entries = repo.getUnconsumedInbox('session-001');
			assert.equal(entries.length, 2);
			assert.equal(entries[0].consumed, 0);
		});

		test('marks inbox entries as consumed', () => {
			const repo = setupDb();

			repo.upsertAgent({
				id: 'sender-001',
				channel: 'test-channel',
				transport: 'control-plane-session',
				target: 'test/sender-001',
			});

			const msg1 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				content: 'Message 1',
			});
			const msg2 = repo.createMessage({
				channel: 'test-channel',
				kind: 'dm',
				fromAgent: 'sender-001',
				content: 'Message 2',
			});

			repo.injectToInbox({
				projectId: 'test-project',
				memberId: 'member-001',
				sessionId: 'session-001',
				messageId: msg1.id,
				dedupeKey: `key-${msg1.id}`,
			});
			repo.injectToInbox({
				projectId: 'test-project',
				memberId: 'member-001',
				sessionId: 'session-001',
				messageId: msg2.id,
				dedupeKey: `key-${msg2.id}`,
			});

			let entries = repo.getUnconsumedInbox('session-001');
			assert.equal(entries.length, 2);

			// Mark first one as consumed
			repo.markInboxConsumed([entries[0].id]);

			entries = repo.getUnconsumedInbox('session-001');
			assert.equal(entries.length, 1);
			assert.equal(entries[0].messageId, msg2.id);
		});

		test('handles empty array in markInboxConsumed', () => {
			const repo = setupDb();
			// Should not throw
			repo.markInboxConsumed([]);
		});
	});
});
