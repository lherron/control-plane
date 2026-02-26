/**
 * AgentchatDatabaseAdapter — bridges CP's IAgentchatRepository to @agentchat/database.
 *
 * This adapter delegates all agentchat storage operations to the shared
 * @agentchat/database package, writing to `.agentchat/chat.db` so that
 * animata and other agentchat consumers can see CP messages.
 */

import type { Database as BunDatabase } from 'bun:sqlite';
import {
	type AgentRow,
	type ClaimRow,
	type CreateMessageOptions,
	type DeliveryRow,
	type DeliveryWithMessage,
	type MessageRow,
	type SessionInboxRow,
	createDeliveries,
	createMessage,
	getAgentById,
	getAllAgents,
	getClaimByPath,
	getClaims as getClaimsDb,
	getDirectMessages as getDirectMessagesDb,
	getMessage as getMessageDb,
	getMessagesAfterId,
	getMessages as getMessagesDb,
	getPendingDeliveries as getPendingDeliveriesDb,
	getUnconsumedInbox as getUnconsumedInboxDb,
	injectToInbox as injectToInboxDb,
	markDeliveryDelivered,
	markDeliveryFailed,
	markInboxConsumed as markInboxConsumedDb,
	registerAgent,
	resetFailedDeliveries as resetFailedDeliveriesDb,
} from '@lherron/agentchat/database';
import type { IAgentchatRepository, UpsertAgentOptions } from '../repository-interfaces.js';
import type {
	CreateClaimParams,
	CreateDeliveryParams,
	CreateMessageParams,
	InjectParams,
	InjectResult,
	ListDeliveriesOptions,
	ListDirectMessagesOptions,
	ListMessagesOptions,
} from './types.js';

export class AgentchatDatabaseAdapter implements IAgentchatRepository {
	constructor(private readonly db: BunDatabase) {}

	// =========================================================================
	// Agents
	// =========================================================================

	upsertAgent(options: UpsertAgentOptions): AgentRow {
		const agent = registerAgent(
			this.db,
			{
				channel: options.channel,
				id: options.id,
				transport: options.transport,
				target: options.target,
				guard_prefix: options.guardPrefix,
				enter_policy: (options.enterPolicy as 'never' | 'dm-only') ?? 'never',
				metadata: options.metadata ? JSON.stringify(options.metadata) : null,
			},
			{ force: true },
		);
		// registerAgent always sets active=1; handle explicit active=false
		if (options.active === false) {
			this.setAgentActive(options.channel, options.id, false);
			return { ...agent, active: 0 };
		}
		return agent;
	}

	getAgent(agentId: string): AgentRow | undefined {
		return getAgentById(this.db, agentId) ?? undefined;
	}

	getAgentsByChannel(channel: string): AgentRow[] {
		return getAllAgents(this.db, channel);
	}

	setAgentActive(channel: string, agentId: string, active: boolean): void {
		// Direct SQL since agentchat uses register/deregister model, not a toggle
		this.db
			.prepare('UPDATE agents SET active = ?, updated_at = ? WHERE channel = ? AND id = ?')
			.run(active ? 1 : 0, new Date().toISOString(), channel, agentId);
	}

	// =========================================================================
	// Messages
	// =========================================================================

	createMessage(params: CreateMessageParams): MessageRow {
		return createMessage(this.db, {
			channel: params.channel,
			fromAgent: params.fromAgent,
			content: params.content,
			kind: params.kind,
			toAgent: params.toAgent,
			meta: params.meta ?? undefined,
		} as CreateMessageOptions);
	}

	getMessage(messageId: number): MessageRow | undefined {
		return getMessageDb(this.db, messageId) ?? undefined;
	}

	getMessages(channel: string, options?: ListMessagesOptions): MessageRow[] {
		if (options?.after != null) {
			return getMessagesAfterId(this.db, channel, options.after, options.limit);
		}
		return getMessagesDb(this.db, channel, {
			last: options?.limit,
			kind: options?.kind as MessageRow['kind'],
		});
	}

	getDirectMessages(agentId: string, options?: ListDirectMessagesOptions): MessageRow[] {
		// getDirectMessages requires channel — scan all channels for this agent
		const agent = getAgentById(this.db, agentId);
		if (!agent) return [];
		return getDirectMessagesDb(this.db, agent.channel, agentId, {
			last: options?.limit,
		});
	}

	// =========================================================================
	// Deliveries
	// =========================================================================

	createDelivery(params: CreateDeliveryParams): DeliveryRow {
		createDeliveries(this.db, params.messageId, params.channel, [params.toAgent]);
		// Return the delivery row we just created
		const row = this.db
			.prepare<DeliveryRow, [number, string]>(
				'SELECT * FROM deliveries WHERE message_id = ? AND to_agent = ?',
			)
			.get(params.messageId, params.toAgent);
		return row!;
	}

	getPendingDeliveries(options?: ListDeliveriesOptions): DeliveryWithMessage[] {
		// agentchat getPendingDeliveries is per-channel, but CP needs cross-channel.
		// Include 'delivering' status to catch stale rows that need retry.
		const channels = this.db
			.prepare<{ channel: string }, []>(
				"SELECT DISTINCT channel FROM deliveries WHERE status IN ('pending', 'failed', 'delivering')",
			)
			.all()
			.map((r) => r.channel);

		const results: DeliveryWithMessage[] = [];
		for (const ch of channels) {
			const pending = getPendingDeliveriesDb(this.db, ch, {
				agentId: options?.toAgent,
				all: true, // Include 'failed' deliveries for retry logic
			});
			results.push(...pending);
		}

		// If activeOnly, filter to agents active in their specific channel
		if (options?.activeOnly) {
			const activeKeys = new Set<string>();
			for (const ch of channels) {
				for (const agent of getAllAgents(this.db, ch)) {
					if (agent.active) activeKeys.add(`${ch}\0${agent.id}`);
				}
			}
			return results.filter((d) => activeKeys.has(`${d.channel}\0${d.to_agent}`));
		}

		return results;
	}

	updateDeliveryStatus(
		messageId: number,
		channel: string,
		toAgent: string,
		status: string,
		error?: string,
	): void {
		if (status === 'failed') {
			markDeliveryFailed(this.db, messageId, channel, toAgent, error ?? 'Unknown error');
		} else if (status === 'delivered') {
			markDeliveryDelivered(this.db, messageId, channel, toAgent);
		} else {
			// For other statuses, direct SQL
			this.db
				.prepare(
					'UPDATE deliveries SET status = ?, last_error = ? WHERE message_id = ? AND channel = ? AND to_agent = ?',
				)
				.run(status, error ?? null, messageId, channel, toAgent);
		}
	}

	markDelivered(messageId: number, channel: string, toAgent: string): void {
		markDeliveryDelivered(this.db, messageId, channel, toAgent);
	}

	// =========================================================================
	// Claims
	// =========================================================================

	createClaim(params: CreateClaimParams): ClaimRow {
		// agentchat's createClaim also broadcasts a claim message, but bridge
		// already handles broadcasting separately. Use direct SQL to avoid
		// double-broadcasting.
		const now = new Date().toISOString();
		const expiresAt = params.expiresAt ? new Date(params.expiresAt).toISOString() : null;
		const scope = params.scope === 'directory' ? 'dir' : params.scope;

		this.db
			.prepare(
				`INSERT INTO claims (channel, path, scope, agent_id, claimed_at, expires_at, note)
				 VALUES (?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(channel, path) DO UPDATE SET
				   scope = excluded.scope,
				   agent_id = excluded.agent_id,
				   claimed_at = excluded.claimed_at,
				   expires_at = excluded.expires_at,
				   note = excluded.note`,
			)
			.run(params.channel, params.path, scope, params.agentId, now, expiresAt, params.note ?? null);

		return getClaimByPath(this.db, params.channel, params.path)!;
	}

	getClaim(channel: string, path: string): ClaimRow | undefined {
		return getClaimByPath(this.db, channel, path) ?? undefined;
	}

	getClaims(channel: string): ClaimRow[] {
		return getClaimsDb(this.db, channel);
	}

	deleteClaim(channel: string, path: string): boolean {
		const result = this.db
			.prepare('DELETE FROM claims WHERE channel = ? AND path = ?')
			.run(channel, path);
		return result.changes > 0;
	}

	// =========================================================================
	// Session Inbox
	// =========================================================================

	injectToInbox(params: InjectParams): InjectResult {
		return injectToInboxDb(this.db, {
			memberId: params.memberId,
			sessionId: params.sessionId,
			messageId: params.messageId,
			dedupeKey: params.dedupeKey,
		});
	}

	getUnconsumedInbox(sessionId: string): SessionInboxRow[] {
		return getUnconsumedInboxDb(this.db, sessionId);
	}

	markInboxConsumed(inboxIds: number[]): void {
		markInboxConsumedDb(this.db, inboxIds);
	}

	// =========================================================================
	// Utility
	// =========================================================================

	resetFailedDeliveries(channel: string): number {
		return resetFailedDeliveriesDb(this.db, channel);
	}
}
