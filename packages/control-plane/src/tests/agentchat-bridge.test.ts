/**
 * Tests for AgentchatBridge.
 *
 * Why: The AgentchatBridge is the central integration component that connects
 * roster members to agentchat, enabling inter-agent communication. Tests verify:
 * - Roster-to-agent synchronization
 * - Message operations (broadcast, DM)
 * - Claim management
 * - Security: sender identity is always derived from MemberContext
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { type Database, openDatabase } from '@lherron/agentchat/database';
import type { WorkItemRosterMember, WorkItemRosterV1 } from '@lherron/shared';
import { AgentchatDatabaseAdapter } from '../agentchat/agentchat-database-adapter.js';
import { AgentchatBridge } from '../agentchat/bridge.js';
import { canonicalProjectChannel } from '../agentchat/channel.js';
import type { MemberContext } from '../agentchat/types.js';
import type {
	IProjectRosterRepository,
	ProjectRosterUpdateResult,
} from '../repository-interfaces.js';

let stateDir: string;
let agentchatDb: Database | null = null;

before(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-agentchat-bridge-test-'));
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
	const chatDbPath = path.join(stateDir, '.agentchat', 'chat.db');
	if (fs.existsSync(chatDbPath)) fs.rmSync(chatDbPath);
	if (fs.existsSync(`${chatDbPath}-wal`)) fs.rmSync(`${chatDbPath}-wal`);
	if (fs.existsSync(`${chatDbPath}-shm`)) fs.rmSync(`${chatDbPath}-shm`);
}

/**
 * Create a mock roster member.
 */
function createMockMember(overrides: Partial<WorkItemRosterMember> = {}): WorkItemRosterMember {
	return {
		memberId: overrides.memberId ?? `member-${Date.now()}`,
		roleName: overrides.roleName ?? 'implementer',
		persona: overrides.persona ?? 'Test Agent',
		agentTarget: overrides.agentTarget ?? 'test-target',
		state: overrides.state ?? 'active',
		session: overrides.session ?? { activeSessionId: null },
		createdAt: Date.now(),
		createdBy: { kind: 'system', name: 'test' },
	};
}

/**
 * Create a mock roster.
 */
function createMockRoster(members: WorkItemRosterMember[]): WorkItemRosterV1 {
	return {
		v: 1,
		rev: 1,
		coordinatorMemberId: members.length > 0 ? members[0].memberId : null,
		members,
		createdAt: Date.now(),
		updatedAt: Date.now(),
	};
}

/**
 * Create a mock project rosters repository.
 */
function createMockProjectRostersRepo(
	rosters: Map<string, WorkItemRosterV1>,
): IProjectRosterRepository {
	return {
		getRoster(projectId: string): WorkItemRosterV1 | null {
			return rosters.get(projectId) ?? null;
		},
		withRoster<T>(
			projectId: string,
			_options: { createIfMissing?: boolean; now?: number },
			updater: (
				roster: WorkItemRosterV1,
				created: boolean,
			) => { roster: WorkItemRosterV1; value: T },
		): ProjectRosterUpdateResult<T> | null {
			const roster = rosters.get(projectId);
			if (!roster) return null;
			const result = updater(roster, false);
			rosters.set(projectId, result.roster);
			return { roster: result.roster, created: false, value: result.value };
		},
	};
}

function setupBridge(
	rosters: Map<string, WorkItemRosterV1> = new Map(),
	channelResolver?: (projectId: string) => string,
): {
	bridge: AgentchatBridge;
	agentchatRepo: AgentchatDatabaseAdapter;
} {
	cleanupDb();
	agentchatDb = openDatabase(stateDir);
	const agentchatRepo = new AgentchatDatabaseAdapter(agentchatDb.raw);
	const projectRosters = createMockProjectRostersRepo(rosters);
	const bridge = new AgentchatBridge({
		agentchatRepo,
		projectRosters,
		channelResolver: channelResolver ?? canonicalProjectChannel,
	});
	return { bridge, agentchatRepo };
}

describe('AgentchatBridge', () => {
	// =========================================================================
	// Roster-to-Agent Synchronization
	// =========================================================================

	describe('syncRosterToAgents', () => {
		test('syncs roster members to agent rows', () => {
			const member1 = createMockMember({
				memberId: 'member-001',
				roleName: 'coordinator',
				persona: 'Coordinator',
			});
			const member2 = createMockMember({
				memberId: 'member-002',
				roleName: 'implementer',
				persona: 'Implementer',
			});
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);

			const count = bridge.syncRosterToAgents('test-project');
			assert.equal(count, 2);

			// Verify agents were created
			const agent1 = agentchatRepo.getAgent('member-001');
			assert.ok(agent1);
			assert.equal(agent1.id, 'member-001');
			assert.equal(agent1.channel, 'test-project');
			assert.equal(agent1.transport, 'control-plane-session');
			assert.equal(agent1.target, 'test-project/member-001');
			assert.equal(agent1.active, 1);
			assert.equal(agent1.guard_prefix, '# [agentchat] ');
			assert.equal(agent1.enter_policy, 'never');
			// Verify metadata fields (sessionId not included when null/undefined)
			assert.ok(agent1.metadata);
			const meta1 = JSON.parse(agent1.metadata);
			assert.equal(meta1.projectId, 'test-project');
			assert.equal(meta1.roleName, 'coordinator');
			assert.equal(meta1.persona, 'Coordinator');

			const agent2 = agentchatRepo.getAgent('member-002');
			assert.ok(agent2);
			assert.equal(agent2.id, 'member-002');
		});

		test('sets agent inactive when member state is not active', () => {
			const pausedMember = createMockMember({ memberId: 'member-paused', state: 'paused' });
			const retiredMember = createMockMember({ memberId: 'member-retired', state: 'retired' });
			const roster = createMockRoster([pausedMember, retiredMember]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);

			bridge.syncRosterToAgents('test-project');

			const pausedAgent = agentchatRepo.getAgent('member-paused');
			assert.ok(pausedAgent);
			assert.equal(pausedAgent.active, 0);

			const retiredAgent = agentchatRepo.getAgent('member-retired');
			assert.ok(retiredAgent);
			assert.equal(retiredAgent.active, 0);
		});

		test('returns 0 when project has no roster', () => {
			const { bridge } = setupBridge(new Map());

			const count = bridge.syncRosterToAgents('non-existent-project');
			assert.equal(count, 0);
		});

		test('syncs session ID from roster member', () => {
			const memberWithSession = createMockMember({
				memberId: 'member-session',
				session: { activeSessionId: 'session-123' },
			});
			const roster = createMockRoster([memberWithSession]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);

			bridge.syncRosterToAgents('test-project');

			const agent = agentchatRepo.getAgent('member-session');
			assert.ok(agent);
			assert.ok(agent.metadata);
			const agentMeta = JSON.parse(agent.metadata);
			assert.equal(agentMeta.sessionId, 'session-123');
		});

		test('canonicalizes project ID for channel', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			// Project ID with special characters
			const rosters = new Map([['my/project:name@123', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);

			bridge.syncRosterToAgents('my/project:name@123');

			const agent = agentchatRepo.getAgent('member-001');
			assert.ok(agent);
			// Special characters replaced with underscores
			assert.equal(agent.channel, 'my_project_name_123');
		});

		test('uses injected channel resolver when provided', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['my/project:name@123', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters, () => 'main');

			bridge.syncRosterToAgents('my/project:name@123');

			const agent = agentchatRepo.getAgent('member-001');
			assert.ok(agent);
			assert.equal(agent.channel, 'main');
		});
	});

	// =========================================================================
	// Broadcast Messages
	// =========================================================================

	describe('broadcast', () => {
		test('creates broadcast message with correct sender identity', () => {
			const member1 = createMockMember({ memberId: 'sender-001' });
			const member2 = createMockMember({ memberId: 'recipient-001' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'sender-001',
				projectId: 'test-project',
				roleName: 'coordinator',
			};

			const result = bridge.broadcast(ctx, 'Hello everyone!');

			// Verify message
			assert.ok(result.message);
			assert.equal(result.message.from_agent, 'sender-001'); // Derived from ctx.memberId
			assert.equal(result.message.to_agent, null); // Broadcast
			assert.equal(result.message.kind, 'chat');
			assert.equal(result.message.content, 'Hello everyone!');
			assert.equal(result.message.channel, 'test-project');

			// Verify delivery count (1 recipient, sender excluded)
			assert.equal(result.deliveryCount, 1);
		});

		test('creates deliveries for all active agents except sender', () => {
			const sender = createMockMember({ memberId: 'sender-001' });
			const recipient1 = createMockMember({ memberId: 'recipient-001' });
			const recipient2 = createMockMember({ memberId: 'recipient-002' });
			const inactiveRecipient = createMockMember({ memberId: 'inactive-001', state: 'paused' });
			const roster = createMockRoster([sender, recipient1, recipient2, inactiveRecipient]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'sender-001',
				projectId: 'test-project',
			};

			const result = bridge.broadcast(ctx, 'Broadcast message');

			// Should create deliveries for 2 active recipients (not sender, not inactive)
			assert.equal(result.deliveryCount, 2);

			// Verify deliveries
			const deliveries = agentchatRepo.getPendingDeliveries();
			assert.equal(deliveries.length, 2);
			assert.ok(deliveries.some((d) => d.to_agent === 'recipient-001'));
			assert.ok(deliveries.some((d) => d.to_agent === 'recipient-002'));
			assert.ok(!deliveries.some((d) => d.to_agent === 'sender-001'));
			assert.ok(!deliveries.some((d) => d.to_agent === 'inactive-001'));
		});

		test('supports status message kind', () => {
			const member1 = createMockMember({ memberId: 'sender-001' });
			const member2 = createMockMember({ memberId: 'recipient-001' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'sender-001',
				projectId: 'test-project',
			};

			const result = bridge.broadcast(ctx, 'Working on feature X', { kind: 'status' });
			assert.equal(result.message.kind, 'status');
		});

		test('includes metadata in message', () => {
			const member1 = createMockMember({ memberId: 'sender-001' });
			const roster = createMockRoster([member1]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'sender-001',
				projectId: 'test-project',
			};

			const result = bridge.broadcast(ctx, 'Message with meta', {
				meta: { source: 'test', priority: 1 },
			});

			// meta is stored as a JSON string in @agentchat/database
			assert.ok(result.message.meta);
			const parsedMeta = JSON.parse(result.message.meta);
			assert.equal(parsedMeta.source, 'test');
			assert.equal(parsedMeta.priority, 1);
		});
	});

	// =========================================================================
	// Direct Messages
	// =========================================================================

	describe('dm', () => {
		test('creates DM with correct sender and recipient', () => {
			const sender = createMockMember({ memberId: 'sender-001' });
			const recipient = createMockMember({ memberId: 'recipient-001' });
			const roster = createMockRoster([sender, recipient]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'sender-001',
				projectId: 'test-project',
			};

			const result = bridge.dm(ctx, 'recipient-001', 'Private message');

			assert.ok(result.message);
			assert.equal(result.message.from_agent, 'sender-001'); // Derived from ctx
			assert.equal(result.message.to_agent, 'recipient-001');
			assert.equal(result.message.kind, 'dm');
			assert.equal(result.message.content, 'Private message');
			assert.equal(result.deliveryCount, 1);

			// Verify delivery
			const deliveries = agentchatRepo.getPendingDeliveries();
			assert.equal(deliveries.length, 1);
			assert.equal(deliveries[0].to_agent, 'recipient-001');
		});

		test('throws error for non-existent recipient', () => {
			const sender = createMockMember({ memberId: 'sender-001' });
			const roster = createMockRoster([sender]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'sender-001',
				projectId: 'test-project',
			};

			assert.throws(() => {
				bridge.dm(ctx, 'non-existent', 'Message');
			}, /Recipient agent not found/);
		});

		test('includes metadata in DM', () => {
			const sender = createMockMember({ memberId: 'sender-001' });
			const recipient = createMockMember({ memberId: 'recipient-001' });
			const roster = createMockRoster([sender, recipient]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'sender-001',
				projectId: 'test-project',
			};

			const result = bridge.dm(ctx, 'recipient-001', 'Message', {
				meta: { urgent: true },
			});

			// meta is stored as a JSON string in @agentchat/database
			assert.ok(result.message.meta);
			const parsedDmMeta = JSON.parse(result.message.meta);
			assert.equal(parsedDmMeta.urgent, true);
		});
	});

	// =========================================================================
	// Claims
	// =========================================================================

	describe('claim', () => {
		test('creates a claim successfully', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'member-001',
				projectId: 'test-project',
			};

			const result = bridge.claim(ctx, 'src/utils.ts', 'file', { note: 'Refactoring' });

			assert.equal(result.success, true);
			assert.ok(result.claim);
			assert.equal(result.claim.agent_id, 'member-001');
			assert.equal(result.claim.path, 'src/utils.ts');
			assert.equal(result.claim.scope, 'file');
			assert.equal(result.claim.note, 'Refactoring');

			// Verify claim in repo
			const claim = agentchatRepo.getClaim('test-project', 'src/utils.ts');
			assert.ok(claim);
			assert.equal(claim.agent_id, 'member-001');
		});

		test('creates claim with TTL', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = {
				memberId: 'member-001',
				projectId: 'test-project',
			};

			const now = Date.now();
			const result = bridge.claim(ctx, 'src/temp.ts', 'file', { ttl: 60 }); // 60 seconds

			assert.equal(result.success, true);
			assert.ok(result.claim);
			// expires_at is now an ISO8601 string; parse to milliseconds for comparison
			assert.ok(result.claim.expires_at);
			const expiresAtMs = new Date(result.claim.expires_at).getTime();
			assert.ok(expiresAtMs >= now + 59000);
			assert.ok(expiresAtMs <= now + 61000);
		});

		test('blocks claim on already-claimed path without force', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx1: MemberContext = { memberId: 'member-001', projectId: 'test-project' };
			const ctx2: MemberContext = { memberId: 'member-002', projectId: 'test-project' };

			// First claim succeeds
			const result1 = bridge.claim(ctx1, 'src/contested.ts', 'file');
			assert.equal(result1.success, true);

			// Second claim from different member is blocked
			const result2 = bridge.claim(ctx2, 'src/contested.ts', 'file');
			assert.equal(result2.success, false);
			assert.equal(result2.error, 'Path already claimed by another agent');
			assert.equal(result2.existingHolder, 'member-001');
		});

		test('force overwrites existing claim', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx1: MemberContext = { memberId: 'member-001', projectId: 'test-project' };
			const ctx2: MemberContext = { memberId: 'member-002', projectId: 'test-project' };

			// First claim
			bridge.claim(ctx1, 'src/contested.ts', 'file');

			// Second claim with force
			const result = bridge.claim(ctx2, 'src/contested.ts', 'file', { force: true });
			assert.equal(result.success, true);

			// Verify claim is now held by member-002
			const claim = agentchatRepo.getClaim('test-project', 'src/contested.ts');
			assert.ok(claim);
			assert.equal(claim.agent_id, 'member-002');
		});

		test('rejects absolute paths', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };

			const result = bridge.claim(ctx, '/etc/passwd', 'file');
			assert.equal(result.success, false);
			assert.equal(result.error, 'Absolute paths are not allowed');
		});

		test('rejects path traversal', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };

			const result = bridge.claim(ctx, '../secrets/key.pem', 'file');
			assert.equal(result.success, false);
			assert.equal(result.error, 'Path traversal (..) is not allowed');
		});

		test('rejects empty path', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };

			const result = bridge.claim(ctx, '', 'file');
			assert.equal(result.success, false);
			assert.equal(result.error, 'Path cannot be empty');
		});

		test('broadcasts claim message to channel', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };

			bridge.claim(ctx, 'src/main.ts', 'file', { note: 'Working on it' });

			// Verify claim message was created
			const messages = agentchatRepo.getMessages('test-project', { kind: 'claim' });
			assert.equal(messages.length, 1);
			assert.equal(messages[0].from_agent, 'member-001');
			assert.ok(messages[0].content.includes('Claimed file "src/main.ts"'));
			assert.ok(messages[0].content.includes('Working on it'));
		});
	});

	describe('release', () => {
		test('releases a claim successfully', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };

			// Create claim first
			bridge.claim(ctx, 'src/utils.ts', 'file');

			// Release it
			const result = bridge.release(ctx, 'src/utils.ts');
			assert.equal(result.success, true);

			// Verify claim is gone
			const claim = agentchatRepo.getClaim('test-project', 'src/utils.ts');
			assert.equal(claim, undefined);
		});

		test('fails to release non-existent claim', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };

			const result = bridge.release(ctx, 'src/nonexistent.ts');
			assert.equal(result.success, false);
			assert.equal(result.error, 'No claim exists on this path');
		});

		test('blocks release of claim owned by another agent', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx1: MemberContext = { memberId: 'member-001', projectId: 'test-project' };
			const ctx2: MemberContext = { memberId: 'member-002', projectId: 'test-project' };

			// Member 1 creates claim
			bridge.claim(ctx1, 'src/locked.ts', 'file');

			// Member 2 tries to release it
			const result = bridge.release(ctx2, 'src/locked.ts');
			assert.equal(result.success, false);
			assert.equal(result.error, 'Cannot release claim owned by another agent');
		});

		test('force releases claim owned by another agent', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx1: MemberContext = { memberId: 'member-001', projectId: 'test-project' };
			const ctx2: MemberContext = { memberId: 'member-002', projectId: 'test-project' };

			// Member 1 creates claim
			bridge.claim(ctx1, 'src/locked.ts', 'file');

			// Member 2 force releases it
			const result = bridge.release(ctx2, 'src/locked.ts', { force: true });
			assert.equal(result.success, true);

			// Verify claim is gone
			const claim = agentchatRepo.getClaim('test-project', 'src/locked.ts');
			assert.equal(claim, undefined);
		});

		test('broadcasts release message to channel', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge, agentchatRepo } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };

			bridge.claim(ctx, 'src/main.ts', 'file');
			bridge.release(ctx, 'src/main.ts');

			// Verify release message was created
			const messages = agentchatRepo.getMessages('test-project', { kind: 'release' });
			assert.equal(messages.length, 1);
			assert.equal(messages[0].from_agent, 'member-001');
			assert.ok(messages[0].content.includes('Released file "src/main.ts"'));
		});
	});

	// =========================================================================
	// Utility Methods
	// =========================================================================

	describe('utility methods', () => {
		test('getAgent returns agent by member ID', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const agent = bridge.getAgent('member-001');
			assert.ok(agent);
			assert.equal(agent.id, 'member-001');
		});

		test('getAgentsForProject returns all agents in project', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const agents = bridge.getAgentsForProject('test-project');
			assert.equal(agents.length, 2);
		});

		test('getMessages returns messages for project', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };
			bridge.broadcast(ctx, 'Message 1');
			bridge.broadcast(ctx, 'Message 2');

			const messages = bridge.getMessages('test-project');
			assert.equal(messages.length, 2);
		});

		test('getClaims returns all claims for project', () => {
			const member = createMockMember({ memberId: 'member-001' });
			const roster = createMockRoster([member]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			const ctx: MemberContext = { memberId: 'member-001', projectId: 'test-project' };
			bridge.claim(ctx, 'src/a.ts', 'file');
			bridge.claim(ctx, 'src/b.ts', 'file');

			const claims = bridge.getClaims('test-project');
			assert.equal(claims.length, 2);
		});
	});

	// =========================================================================
	// Security: Sender Identity
	// =========================================================================

	describe('sender identity security', () => {
		test('fromAgent is always derived from MemberContext, not input', () => {
			const member1 = createMockMember({ memberId: 'member-001' });
			const member2 = createMockMember({ memberId: 'member-002' });
			const roster = createMockRoster([member1, member2]);
			const rosters = new Map([['test-project', roster]]);

			const { bridge } = setupBridge(rosters);
			bridge.syncRosterToAgents('test-project');

			// Even if we try to put a different fromAgent in options or content,
			// the actual fromAgent should be ctx.memberId
			const ctx: MemberContext = {
				memberId: 'member-001', // This is the real authenticated sender
				projectId: 'test-project',
			};

			// Broadcast - from_agent comes from ctx
			const broadcastResult = bridge.broadcast(ctx, 'I am member-002!', {
				// No way to override from_agent
				meta: { claimed_sender: 'member-002' }, // This is just metadata, not identity
			});
			assert.equal(broadcastResult.message.from_agent, 'member-001');

			// DM - from_agent comes from ctx
			const dmResult = bridge.dm(ctx, 'member-002', 'Private from member-002');
			assert.equal(dmResult.message.from_agent, 'member-001');

			// Claim - agent_id comes from ctx
			const claimResult = bridge.claim(ctx, 'src/test.ts', 'file');
			assert.equal(claimResult.claim?.agent_id, 'member-001');
		});
	});
});
