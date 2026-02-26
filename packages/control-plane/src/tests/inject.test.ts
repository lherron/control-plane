/**
 * Tests for Session Injection API.
 *
 * Why: The inject function is the core of agentchat message delivery.
 * Tests verify:
 * - Session lookup (session ID from agent metadata)
 * - Session validation (exists and is active)
 * - Idempotent injection via dedupeKey
 * - Turn triggering based on message kind
 * - Error handling for various failure cases
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { openDatabase } from '@lherron/agentchat/database';
import type { SessionRecord } from '@lherron/shared';
import { AgentchatDatabaseAdapter } from '../agentchat/agentchat-database-adapter.js';
import { type CreateInjectFunctionDeps, createInjectFunction } from '../agentchat/inject.js';
import type { TriggerResult, TurnTrigger } from '../agentchat/trigger.js';
import type { AgentRow, DeliveryRow, MessageRow } from '../agentchat/types.js';
import type { ISessionRepository } from '../repository-interfaces.js';

let stateDir: string;
let agentchatDb: ReturnType<typeof openDatabase> | null = null;

before(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-inject-test-'));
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
 * Create a mock session repository.
 */
function createMockSessionRepo(
	sessions: Map<string, SessionRecord> = new Map(),
): ISessionRepository {
	return {
		load: async () => {},
		setCallbacks: () => {},
		listSessions: () => [...sessions.values()],
		listSessionsForProject: () => [],
		listActiveSessionsForProject: () => [],
		getSession: (sessionId: string) => sessions.get(sessionId),
		findByBackendSessionId: () => undefined,
		findByContinuationKey: () => undefined,
		listSessionsForWorkItem: () => [],
		getSessionByWorkItemRoleName: () => undefined,
		getLatestSessionForWorkItemRole: () => undefined,
		bindSessionToWorkItem: () => {
			throw new Error('Not implemented');
		},
		createSession: () => {
			throw new Error('Not implemented');
		},
		updateSession: () => {
			throw new Error('Not implemented');
		},
		updateBackendRef: () => {
			throw new Error('Not implemented');
		},
		updateContinuationKey: () => {
			throw new Error('Not implemented');
		},
		clearContinuationKey: () => {
			throw new Error('Not implemented');
		},
		updateActiveHarnessProcess: () => {
			throw new Error('Not implemented');
		},
		updateActiveTmuxPane: () => {
			throw new Error('Not implemented');
		},
		updateActiveGhosttySurface: () => {
			throw new Error('Not implemented');
		},
		clearActiveBindings: () => {
			throw new Error('Not implemented');
		},
		touchSession: () => {},
		archiveSession: () => undefined,
		deleteSession: () => false,
		resolveSession: () => {
			throw new Error('Not implemented');
		},
		createAndRebind: () => {
			throw new Error('Not implemented');
		},
	};
}

/**
 * Create a mock turn trigger.
 */
function createMockTurnTrigger(
	onTrigger?: (params: { projectId: string; memberId: string; sessionId: string }) => void,
): TurnTrigger {
	return {
		triggerTurn: async (params: { projectId: string; memberId: string; sessionId: string }) => {
			onTrigger?.(params);
			return { triggered: true, runId: 'mock-run-id' };
		},
		clearPendingRun: () => {},
		getStats: () => ({ pendingRunsCount: 0, rateLimitedMembers: 0 }),
	} as unknown as TurnTrigger;
}

/**
 * Create a test agent.
 */
function createTestAgent(
	repo: AgentchatDatabaseAdapter,
	overrides: {
		id?: string;
		channel?: string;
		active?: boolean;
		metadata?: Record<string, unknown>;
	} = {},
): AgentRow {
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
		metadata: overrides.metadata ?? {
			projectId: 'test-project',
			sessionId: 'session-123',
		},
	});
}

/**
 * Create a test message.
 */
function createTestMessage(
	repo: AgentchatDatabaseAdapter,
	fromAgent: string,
	toAgent: string,
	overrides: {
		channel?: string;
		kind?: 'dm' | 'chat' | 'status';
		meta?: Record<string, unknown>;
	} = {},
): MessageRow {
	return repo.createMessage({
		channel: overrides.channel ?? 'test-channel',
		kind: overrides.kind ?? 'dm',
		fromAgent,
		toAgent,
		content: 'Test message content',
		meta: overrides.meta ?? null,
	});
}

/**
 * Create a test delivery.
 */
function createTestDelivery(
	repo: AgentchatDatabaseAdapter,
	messageId: number,
	toAgent: string,
	channel = 'test-channel',
): DeliveryRow {
	return repo.createDelivery({
		messageId,
		channel,
		toAgent,
	});
}

/**
 * Create a mock active session record.
 */
function createMockSession(
	sessionId: string,
	status: 'active' | 'archived' = 'active',
): SessionRecord {
	return {
		sessionId,
		projectId: 'test-project',
		backendKind: 'mock',
		status,
		createdAt: Date.now(),
		lastActivityAt: Date.now(),
		harness: { provider: 'unknown' },
	};
}

describe('Inject Function', () => {
	// =========================================================================
	// Session Lookup Tests
	// =========================================================================

	describe('Session Lookup', () => {
		test('returns session_missing when no sessionId in agent metadata', async () => {
			const repo = setupRepo();

			// Agent without sessionId in metadata
			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project' }, // No sessionId
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id);
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessionRepo = createMockSessionRepo();
			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, false);
			assert.equal(result.errorCode, 'session_missing');
			assert.equal(result.shouldRetry, true);
		});

		test('returns session_missing when session not found', async () => {
			const repo = setupRepo();

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId: 'nonexistent-session' },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id);
			const delivery = createTestDelivery(repo, message.id, agent.id);

			// Session repo with no sessions
			const sessionRepo = createMockSessionRepo();
			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, false);
			assert.equal(result.errorCode, 'session_missing');
			assert.equal(result.shouldRetry, true);
		});

		test('returns session_missing when session is archived', async () => {
			const repo = setupRepo();
			const sessionId = 'archived-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id);
			const delivery = createTestDelivery(repo, message.id, agent.id);

			// Session exists but is archived
			const sessions = new Map([[sessionId, createMockSession(sessionId, 'archived')]]);
			const sessionRepo = createMockSessionRepo(sessions);
			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, false);
			assert.equal(result.errorCode, 'session_missing');
			assert.equal(result.shouldRetry, true);
		});
	});

	// =========================================================================
	// Successful Injection Tests
	// =========================================================================

	describe('Successful Injection', () => {
		test('injects message when session is active', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id);
			const delivery = createTestDelivery(repo, message.id, agent.id);

			// Active session
			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);
			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, true);

			// Verify inbox entry was created
			const inbox = repo.getUnconsumedInbox(sessionId);
			assert.equal(inbox.length, 1);
			assert.equal(inbox[0].message_id, message.id);
			assert.equal(inbox[0].session_id, sessionId);
		});

		test('returns success but does not duplicate on second injection', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id);
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);
			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo });

			// First injection
			const result1 = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});
			assert.equal(result1.success, true);

			// Second injection (should be deduped)
			const result2 = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});
			assert.equal(result2.success, true);

			// Should still only have one inbox entry
			const inbox = repo.getUnconsumedInbox(sessionId);
			assert.equal(inbox.length, 1);
		});
	});

	// =========================================================================
	// Turn Triggering Tests
	// =========================================================================

	describe('Turn Triggering', () => {
		test('triggers turn for DM messages by default', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id, { kind: 'dm' });
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);

			let triggerCalled = false;
			let triggeredProjectId: string | null = null;
			let triggeredMemberId: string | null = null;
			let triggeredSessionId: string | null = null;

			const turnTrigger = createMockTurnTrigger((params) => {
				triggerCalled = true;
				triggeredProjectId = params.projectId;
				triggeredMemberId = params.memberId;
				triggeredSessionId = params.sessionId;
			});

			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo, turnTrigger });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, true);
			assert.equal(triggerCalled, true);
			assert.equal(triggeredProjectId, 'test-project');
			assert.equal(triggeredMemberId, agent.id);
			assert.equal(triggeredSessionId, sessionId);
		});

		test('does not trigger turn for broadcast messages by default', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id, { kind: 'chat' });
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);

			let triggerCalled = false;
			const turnTrigger = createMockTurnTrigger(() => {
				triggerCalled = true;
			});

			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo, turnTrigger });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, true);
			assert.equal(triggerCalled, false);
		});

		test('respects explicit triggerTurn=true in message meta for broadcast', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			// Broadcast with explicit triggerTurn=true
			const message = createTestMessage(repo, fromAgent.id, agent.id, {
				kind: 'chat',
				meta: { triggerTurn: true },
			});
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);

			let triggerCalled = false;
			const turnTrigger = createMockTurnTrigger(() => {
				triggerCalled = true;
			});

			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo, turnTrigger });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, true);
			assert.equal(triggerCalled, true);
		});

		test('respects explicit triggerTurn=false in message meta for DM', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			// DM with explicit triggerTurn=false
			const message = createTestMessage(repo, fromAgent.id, agent.id, {
				kind: 'dm',
				meta: { triggerTurn: false },
			});
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);

			let triggerCalled = false;
			const turnTrigger = createMockTurnTrigger(() => {
				triggerCalled = true;
			});

			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo, turnTrigger });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, true);
			assert.equal(triggerCalled, false);
		});

		test('injection succeeds even if turn trigger fails', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id, { kind: 'dm' });
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);

			// Failing turn trigger
			const turnTrigger = {
				triggerTurn: async () => {
					throw new Error('Trigger failed');
				},
				clearPendingRun: () => {},
				getStats: () => ({ pendingRunsCount: 0, rateLimitedMembers: 0 }),
			} as unknown as TurnTrigger;

			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo, turnTrigger });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			// Injection should succeed even though trigger failed
			assert.equal(result.success, true);

			// Inbox entry should still be created
			const inbox = repo.getUnconsumedInbox(sessionId);
			assert.equal(inbox.length, 1);
		});
	});

	// =========================================================================
	// Works Without Turn Trigger
	// =========================================================================

	describe('Without Turn Trigger', () => {
		test('injection works without turn trigger dependency', async () => {
			const repo = setupRepo();
			const sessionId = 'active-session-123';

			const agent = createTestAgent(repo, {
				metadata: { projectId: 'test-project', sessionId },
			});

			const fromAgent = createTestAgent(repo, { id: 'sender-agent' });
			const message = createTestMessage(repo, fromAgent.id, agent.id, { kind: 'dm' });
			const delivery = createTestDelivery(repo, message.id, agent.id);

			const sessions = new Map([[sessionId, createMockSession(sessionId, 'active')]]);
			const sessionRepo = createMockSessionRepo(sessions);

			// No turn trigger provided
			const inject = createInjectFunction({ agentchatRepo: repo, sessionRepo });

			const result = await inject({
				projectId: 'test-project',
				memberId: agent.id,
				message,
				agent,
				delivery,
			});

			assert.equal(result.success, true);

			// Inbox entry should be created
			const inbox = repo.getUnconsumedInbox(sessionId);
			assert.equal(inbox.length, 1);
		});
	});
});
