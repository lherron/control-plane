import assert from 'node:assert';
import { describe, it } from 'node:test';
import type { WorkItemRosterV1 } from '@lherron/shared';
import type {
	IAgentchatRepository,
	IProjectRosterRepository,
	UpsertAgentOptions,
} from '../repository-interfaces.js';
import { AgentchatBridge } from './bridge.js';
import type {
	AgentRow,
	ClaimRow,
	CreateClaimParams,
	CreateDeliveryParams,
	CreateMessageParams,
	DeliveryRow,
	DeliveryStatus,
	InboxEntry,
	InjectParams,
	InjectResult,
	ListDeliveriesOptions,
	ListDirectMessagesOptions,
	ListMessagesOptions,
	MessageRow,
} from './types.js';

/**
 * Minimal mock for agentchat repository.
 * Only implements methods needed by bridge tests.
 */
function createMockAgentchatRepo(): IAgentchatRepository {
	const agents = new Map<string, AgentRow>();
	const messages: MessageRow[] = [];
	const deliveries: DeliveryRow[] = [];
	let messageIdCounter = 1;
	let deliveryIdCounter = 1;

	return {
		// Agents
		upsertAgent(options: UpsertAgentOptions): AgentRow {
			const now = Date.now();
			const agent: AgentRow = {
				id: options.id,
				channel: options.channel,
				transport: options.transport,
				target: options.target,
				active: options.active ? 1 : 0,
				guardPrefix: options.guardPrefix ?? '# [agentchat] ',
				enterPolicy: options.enterPolicy ?? 'never',
				metadata: options.metadata as AgentRow['metadata'],
				createdAt: now,
				updatedAt: now,
			};
			agents.set(options.id, agent);
			return agent;
		},
		getAgent(agentId: string): AgentRow | undefined {
			return agents.get(agentId);
		},
		getAgentsByChannel(channel: string): AgentRow[] {
			return Array.from(agents.values()).filter((a) => a.channel === channel);
		},
		setAgentActive(_agentId: string, _active: boolean): void {},

		// Messages
		createMessage(params: CreateMessageParams): MessageRow {
			const msg: MessageRow = {
				id: messageIdCounter++,
				channel: params.channel,
				kind: params.kind,
				fromAgent: params.fromAgent,
				toAgent: params.toAgent ?? null,
				content: params.content,
				meta: params.meta,
				createdAt: Date.now(),
			};
			messages.push(msg);
			return msg;
		},
		getMessage(messageId: number): MessageRow | undefined {
			return messages.find((m) => m.id === messageId);
		},
		getMessages(_channel: string, _options?: ListMessagesOptions): MessageRow[] {
			return messages;
		},
		getDirectMessages(_agentId: string, _options?: ListDirectMessagesOptions): MessageRow[] {
			return [];
		},

		// Deliveries
		createDelivery(params: CreateDeliveryParams): DeliveryRow {
			const delivery: DeliveryRow = {
				id: deliveryIdCounter++,
				messageId: params.messageId,
				toAgent: params.toAgent,
				status: 'pending' as DeliveryStatus,
				attempts: 0,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			};
			deliveries.push(delivery);
			return delivery;
		},
		getPendingDeliveries(_options?: ListDeliveriesOptions): DeliveryRow[] {
			return deliveries.filter((d) => d.status === 'pending');
		},
		markDelivered(deliveryId: number): void {
			const d = deliveries.find((d) => d.id === deliveryId);
			if (d) d.status = 'delivered';
		},
		updateDeliveryStatus(deliveryId: number, status: DeliveryStatus, error?: string): void {
			const d = deliveries.find((d) => d.id === deliveryId);
			if (d) {
				d.status = status;
				d.lastError = error ?? null;
			}
		},
		resetFailedDeliveries(_channel: string): number {
			return 0;
		},

		// Claims
		createClaim(_params: CreateClaimParams): ClaimRow {
			return {} as ClaimRow;
		},
		getClaim(_channel: string, _path: string): ClaimRow | undefined {
			return undefined;
		},
		getClaims(_channel: string): ClaimRow[] {
			return [];
		},
		deleteClaim(_channel: string, _path: string): boolean {
			return true;
		},

		// Inbox
		injectToInbox(_params: InjectParams): InjectResult {
			return { created: true };
		},
		getUnconsumedInbox(_sessionId: string): InboxEntry[] {
			return [];
		},
		markInboxConsumed(_inboxIds: number[]): void {},
	};
}

/**
 * Minimal mock for project rosters repository.
 */
function createMockProjectRostersRepo(
	rosters: Map<string, WorkItemRosterV1>,
): IProjectRosterRepository {
	return {
		getRoster(projectId: string): WorkItemRosterV1 | null {
			return rosters.get(projectId) ?? null;
		},
		withRoster<T>(
			_projectId: string,
			_options: { createIfMissing?: boolean; now?: number },
			_updater: (
				roster: WorkItemRosterV1,
				created: boolean,
			) => { roster: WorkItemRosterV1; value: T },
		) {
			return null;
		},
		setCallbacks(_callbacks: unknown): void {},
	};
}

describe('agentchat/bridge', () => {
	describe('dm', () => {
		it('should store triggerTurn=true in message metadata by default', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			// Setup: create a recipient agent
			agentchatRepo.upsertAgent({
				id: 'recipient-1',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/recipient-1',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.dm(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'recipient-1',
				'Hello!',
			);

			assert.ok(result.message.meta, 'message should have meta');
			assert.strictEqual(
				(result.message.meta as { triggerTurn?: boolean }).triggerTurn,
				true,
				'DM should have triggerTurn=true by default',
			);
		});

		it('should store explicit triggerTurn=false in message metadata', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			agentchatRepo.upsertAgent({
				id: 'recipient-1',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/recipient-1',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.dm(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'recipient-1',
				'Hello!',
				{ triggerTurn: false },
			);

			assert.ok(result.message.meta, 'message should have meta');
			assert.strictEqual(
				(result.message.meta as { triggerTurn?: boolean }).triggerTurn,
				false,
				'DM should respect explicit triggerTurn=false',
			);
		});

		it('should preserve custom meta alongside triggerTurn', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			agentchatRepo.upsertAgent({
				id: 'recipient-1',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/recipient-1',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.dm(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'recipient-1',
				'Hello!',
				{ meta: { customField: 'value' }, triggerTurn: true },
			);

			const meta = result.message.meta as Record<string, unknown>;
			assert.strictEqual(meta.triggerTurn, true);
			assert.strictEqual(meta.customField, 'value');
		});
	});

	describe('broadcast', () => {
		it('should store triggerTurn=false in message metadata by default', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.broadcast(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'Hello everyone!',
			);

			assert.ok(result.message.meta, 'message should have meta');
			assert.strictEqual(
				(result.message.meta as { triggerTurn?: boolean }).triggerTurn,
				false,
				'Broadcast should have triggerTurn=false by default',
			);
		});

		it('should store explicit triggerTurn=true in message metadata', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.broadcast(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'Important announcement!',
				{ triggerTurn: true },
			);

			assert.ok(result.message.meta, 'message should have meta');
			assert.strictEqual(
				(result.message.meta as { triggerTurn?: boolean }).triggerTurn,
				true,
				'Broadcast should respect explicit triggerTurn=true',
			);
		});

		it('should preserve custom meta alongside triggerTurn', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.broadcast(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'Hello!',
				{ meta: { priority: 'high' }, triggerTurn: false },
			);

			const meta = result.message.meta as Record<string, unknown>;
			assert.strictEqual(meta.triggerTurn, false);
			assert.strictEqual(meta.priority, 'high');
		});
	});

	describe('discord mirror', () => {
		it('mirrorInbound creates broadcast with human:discord:{userId} identity and triggerTurn=false', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			agentchatRepo.upsertAgent({
				id: 'member-1',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/member-1',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});
			agentchatRepo.upsertAgent({
				id: 'member-2',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/member-2',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.mirrorInbound({
				projectId: 'test-project',
				content: 'hello from discord',
				source: { kind: 'discord', userId: '12345', channelId: 'discord-chan-1' },
			});

			assert.ok(result);
			assert.strictEqual(result.message.fromAgent, 'human:discord:12345');
			assert.strictEqual(result.message.toAgent, null);
			assert.strictEqual(result.deliveryCount, 2);

			const meta = result.message.meta as {
				triggerTurn?: boolean;
				source?: string;
				discordChannelId?: string;
			};
			assert.strictEqual(meta.triggerTurn, false);
			assert.strictEqual(meta.source, 'discord');
			assert.strictEqual(meta.discordChannelId, 'discord-chan-1');
		});

		it('mirrorInbound with no userId uses human:discord:unknown', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			agentchatRepo.upsertAgent({
				id: 'member-1',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/member-1',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.mirrorInbound({
				projectId: 'test-project',
				content: 'hello from unknown discord user',
				source: { kind: 'discord', channelId: 'discord-chan-1' },
			});

			assert.ok(result);
			assert.strictEqual(result.message.fromAgent, 'human:discord:unknown');
			const meta = result.message.meta as { triggerTurn?: boolean };
			assert.strictEqual(meta.triggerTurn, false);
		});

		it('mirrorOutbound creates broadcast with agentId identity and excludes sender deliveries', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			agentchatRepo.upsertAgent({
				id: 'member-1',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/member-1',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});
			agentchatRepo.upsertAgent({
				id: 'member-2',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/member-2',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.mirrorOutbound({
				projectId: 'test-project',
				content: 'agent output',
				runId: 'run-123',
				agentId: 'member-1',
			});

			assert.ok(result);
			assert.strictEqual(result.message.fromAgent, 'member-1');
			assert.strictEqual(result.deliveryCount, 1);

			const deliveries = agentchatRepo.getPendingDeliveries();
			assert.strictEqual(deliveries.length, 1);
			assert.strictEqual(deliveries[0].toAgent, 'member-2');
		});

		it('mirrorOutbound includes runId in metadata', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

			agentchatRepo.upsertAgent({
				id: 'member-1',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/member-1',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});
			agentchatRepo.upsertAgent({
				id: 'member-2',
				channel: 'test-project',
				transport: 'control-plane-session',
				target: 'test-project/member-2',
				active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});

			const bridge = new AgentchatBridge({
				agentchatRepo,
				projectRosters: rostersRepo,
			});

			const result = bridge.mirrorOutbound({
				projectId: 'test-project',
				content: 'agent output',
				runId: 'run-789',
				agentId: 'member-1',
			});

			assert.ok(result);
			const meta = result.message.meta as {
				triggerTurn?: boolean;
				source?: string;
				runId?: string;
			};
			assert.strictEqual(meta.triggerTurn, false);
			assert.strictEqual(meta.source, 'discord');
			assert.strictEqual(meta.runId, 'run-789');
		});
	});
});
