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
	DeliveryWithMessage,
	InjectParams,
	InjectResult,
	ListDeliveriesOptions,
	ListDirectMessagesOptions,
	ListMessagesOptions,
	MessageRow,
	SessionInboxRow,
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

	return {
		// Agents
		upsertAgent(options: UpsertAgentOptions): AgentRow {
			const now = new Date().toISOString();
			const agent: AgentRow = {
				id: options.id,
				channel: options.channel,
				transport: options.transport,
				target: options.target,
				active: options.active ? 1 : 0,
				guard_prefix: options.guardPrefix ?? '# [agentchat] ',
				enter_policy: (options.enterPolicy ?? 'never') as AgentRow['enter_policy'],
				metadata: options.metadata ? JSON.stringify(options.metadata) : null,
				registered_at: now,
				updated_at: now,
				last_seen: now,
				deregistered_at: null,
				max_inject_chars: 0,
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
		setAgentActive(_channel: string, _agentId: string, _active: boolean): void {},

		// Messages
		createMessage(params: CreateMessageParams): MessageRow {
			const msg: MessageRow = {
				id: messageIdCounter++,
				channel: params.channel,
				kind: params.kind as MessageRow['kind'],
				from_agent: params.fromAgent,
				to_agent: params.toAgent ?? null,
				thread_id: null,
				content: params.content,
				meta: params.meta ? JSON.stringify(params.meta) : null,
				timestamp: new Date().toISOString(),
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
				message_id: params.messageId,
				channel: params.channel,
				to_agent: params.toAgent,
				status: 'pending' as DeliveryStatus,
				attempts: 0,
				last_error: null,
				delivered_at: null,
			};
			deliveries.push(delivery);
			return delivery;
		},
		getPendingDeliveries(_options?: ListDeliveriesOptions): DeliveryWithMessage[] {
			const pending = deliveries.filter((d) => d.status === 'pending');
			return pending.map((d) => {
				const message = messages.find((m) => m.id === d.message_id)!;
				return { ...d, message };
			});
		},
		markDelivered(messageId: number, channel: string, toAgent: string): void {
			const d = deliveries.find(
				(d) => d.message_id === messageId && d.channel === channel && d.to_agent === toAgent,
			);
			if (d) d.status = 'delivered';
		},
		updateDeliveryStatus(
			messageId: number,
			channel: string,
			toAgent: string,
			status: DeliveryStatus,
			error?: string,
		): void {
			const d = deliveries.find(
				(d) => d.message_id === messageId && d.channel === channel && d.to_agent === toAgent,
			);
			if (d) {
				d.status = status;
				d.last_error = error ?? null;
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
		getUnconsumedInbox(_sessionId: string): SessionInboxRow[] {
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
				channelResolver: (projectId) => projectId,
			});

			const result = bridge.dm(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'recipient-1',
				'Hello!',
			);

			assert.ok(result.message.meta, 'message should have meta');
			const meta = JSON.parse(result.message.meta as string) as { triggerTurn?: boolean };
			assert.strictEqual(
				meta.triggerTurn,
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
				channelResolver: (projectId) => projectId,
			});

			const result = bridge.dm(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'recipient-1',
				'Hello!',
				{ triggerTurn: false },
			);

			assert.ok(result.message.meta, 'message should have meta');
			const meta = JSON.parse(result.message.meta as string) as { triggerTurn?: boolean };
			assert.strictEqual(
				meta.triggerTurn,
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
				channelResolver: (projectId) => projectId,
			});

			const result = bridge.dm(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'recipient-1',
				'Hello!',
				{ meta: { customField: 'value' }, triggerTurn: true },
			);

			const meta = JSON.parse(result.message.meta as string) as Record<string, unknown>;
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
				channelResolver: (projectId) => projectId,
			});

			const result = bridge.broadcast(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'Hello everyone!',
			);

			assert.ok(result.message.meta, 'message should have meta');
			const meta = JSON.parse(result.message.meta as string) as { triggerTurn?: boolean };
			assert.strictEqual(
				meta.triggerTurn,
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
				channelResolver: (projectId) => projectId,
			});

			const result = bridge.broadcast(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'Important announcement!',
				{ triggerTurn: true },
			);

			assert.ok(result.message.meta, 'message should have meta');
			const meta = JSON.parse(result.message.meta as string) as { triggerTurn?: boolean };
			assert.strictEqual(
				meta.triggerTurn,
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
				channelResolver: (projectId) => projectId,
			});

			const result = bridge.broadcast(
				{ projectId: 'test-project', memberId: 'sender-1' },
				'Hello!',
				{ meta: { priority: 'high' }, triggerTurn: false },
			);

			const meta = JSON.parse(result.message.meta as string) as Record<string, unknown>;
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
					channel: 'main',
					transport: 'control-plane-session',
					target: 'test-project/member-1',
					active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});
				agentchatRepo.upsertAgent({
					id: 'member-2',
					channel: 'main',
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
				channelResolver: () => 'main',
			});

			const result = bridge.mirrorInbound({
				projectId: 'test-project',
				content: 'hello from discord',
				source: { kind: 'discord', userId: '12345', channelId: 'discord-chan-1' },
			});

			assert.ok(result);
			assert.strictEqual(result.message.from_agent, 'human:discord:12345');
			assert.strictEqual(result.message.to_agent, null);
			assert.strictEqual(result.deliveryCount, 2);

			const meta = JSON.parse(result.message.meta as string) as {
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
					channel: 'main',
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
				channelResolver: () => 'main',
			});

			const result = bridge.mirrorInbound({
				projectId: 'test-project',
				content: 'hello from unknown discord user',
				source: { kind: 'discord', channelId: 'discord-chan-1' },
			});

			assert.ok(result);
			assert.strictEqual(result.message.from_agent, 'human:discord:unknown');
			const meta = JSON.parse(result.message.meta as string) as { triggerTurn?: boolean };
			assert.strictEqual(meta.triggerTurn, false);
		});

		it('mirrorOutbound creates broadcast with agentId identity and excludes sender deliveries', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

				agentchatRepo.upsertAgent({
					id: 'member-1',
					channel: 'main',
					transport: 'control-plane-session',
					target: 'test-project/member-1',
					active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});
				agentchatRepo.upsertAgent({
					id: 'member-2',
					channel: 'main',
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
				channelResolver: () => 'main',
			});

			const result = bridge.mirrorOutbound({
				projectId: 'test-project',
				content: 'agent output',
				runId: 'run-123',
				agentId: 'member-1',
			});

			assert.ok(result);
			assert.strictEqual(result.message.from_agent, 'member-1');
			assert.strictEqual(result.deliveryCount, 1);

			const deliveries = agentchatRepo.getPendingDeliveries();
			assert.strictEqual(deliveries.length, 1);
			assert.strictEqual(deliveries[0].to_agent, 'member-2');
		});

		it('mirrorOutbound includes runId in metadata', () => {
			const agentchatRepo = createMockAgentchatRepo();
			const rostersRepo = createMockProjectRostersRepo(new Map());

				agentchatRepo.upsertAgent({
					id: 'member-1',
					channel: 'main',
					transport: 'control-plane-session',
					target: 'test-project/member-1',
					active: true,
				guardPrefix: '# [agentchat] ',
				enterPolicy: 'never',
				metadata: {},
			});
				agentchatRepo.upsertAgent({
					id: 'member-2',
					channel: 'main',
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
				channelResolver: () => 'main',
			});

			const result = bridge.mirrorOutbound({
				projectId: 'test-project',
				content: 'agent output',
				runId: 'run-789',
				agentId: 'member-1',
			});

			assert.ok(result);
			const meta = JSON.parse(result.message.meta as string) as {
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
