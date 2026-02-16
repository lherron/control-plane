/**
 * SQLite-backed agentchat repository implementation.
 *
 * Provides data access for the agentchat system, including:
 * - Agents: roster member representations
 * - Messages: broadcast and direct messages
 * - Deliveries: message delivery tracking
 * - Claims: advisory file/directory locking
 * - Session Inbox: pending message injection queue
 *
 * See specs/agentchat-cp-integration.md for full specification.
 */

import type { Database } from 'bun:sqlite';
import type {
	AgentMetadata,
	AgentRow,
	ClaimRow,
	ClaimScope,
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
	MessageKind,
	MessageRow,
} from '../../agentchat/types.js';
import type { IAgentchatRepository, UpsertAgentOptions } from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Database Row Types (internal representation)
// =============================================================================

interface AgentDbRow {
	id: string;
	channel: string;
	transport: string;
	target: string;
	active: number;
	guard_prefix: string | null;
	enter_policy: string | null;
	metadata: string | null;
	created_at: number;
	updated_at: number;
}

interface MessageDbRow {
	id: number;
	channel: string;
	kind: string;
	from_agent: string;
	to_agent: string | null;
	content: string;
	meta: string | null;
	created_at: number;
}

interface DeliveryDbRow {
	id: number;
	message_id: number;
	to_agent: string;
	status: string;
	attempts: number;
	last_error: string | null;
	delivered_at: number | null;
	created_at: number;
	updated_at: number;
}

interface ClaimDbRow {
	id: number;
	channel: string;
	agent_id: string;
	path: string;
	scope: string;
	note: string | null;
	expires_at: number | null;
	created_at: number;
	updated_at: number;
}

interface InboxDbRow {
	id: number;
	project_id: string;
	member_id: string;
	session_id: string;
	message_id: number;
	dedupe_key: string;
	consumed: number;
	created_at: number;
}

// =============================================================================
// Row Conversion Functions
// =============================================================================

function dbRowToAgent(row: AgentDbRow): AgentRow {
	return {
		id: row.id,
		channel: row.channel,
		transport: row.transport,
		target: row.target,
		active: row.active,
		guardPrefix: row.guard_prefix ?? '# [agentchat] ',
		enterPolicy: row.enter_policy ?? 'never',
		metadata: row.metadata ? (JSON.parse(row.metadata) as AgentMetadata) : undefined,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function dbRowToMessage(row: MessageDbRow): MessageRow {
	return {
		id: row.id,
		channel: row.channel,
		kind: row.kind as MessageKind,
		fromAgent: row.from_agent,
		toAgent: row.to_agent,
		content: row.content,
		meta: row.meta ? (JSON.parse(row.meta) as Record<string, unknown>) : null,
		createdAt: row.created_at,
	};
}

function dbRowToDelivery(row: DeliveryDbRow): DeliveryRow {
	return {
		id: row.id,
		messageId: row.message_id,
		toAgent: row.to_agent,
		status: row.status as DeliveryStatus,
		attempts: row.attempts,
		lastError: row.last_error,
		deliveredAt: row.delivered_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function dbRowToClaim(row: ClaimDbRow): ClaimRow {
	return {
		id: row.id,
		channel: row.channel,
		agentId: row.agent_id,
		path: row.path,
		scope: row.scope as ClaimScope,
		note: row.note,
		expiresAt: row.expires_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function dbRowToInbox(row: InboxDbRow): InboxEntry {
	return {
		id: row.id,
		projectId: row.project_id,
		memberId: row.member_id,
		sessionId: row.session_id,
		messageId: row.message_id,
		dedupeKey: row.dedupe_key,
		consumed: row.consumed,
		createdAt: row.created_at,
	};
}

// =============================================================================
// Repository Implementation
// =============================================================================

/**
 * SQLite-backed agentchat repository.
 *
 * All operations use prepared statements for safety and performance.
 * JSON columns are automatically serialized/deserialized.
 */
export class AgentchatRepositoryDb implements IAgentchatRepository {
	constructor(private readonly db: SqliteDatabase) {}

	// =========================================================================
	// Agents
	// =========================================================================

	upsertAgent(options: UpsertAgentOptions): AgentRow {
		const now = Date.now();
		const active = options.active !== false ? 1 : 0;
		const guardPrefix = options.guardPrefix ?? '# [agentchat] ';
		const enterPolicy = options.enterPolicy ?? 'never';
		const metadata = options.metadata ? JSON.stringify(options.metadata) : null;

		// Try insert, on conflict update
		this.db
			.prepare(
				`INSERT INTO agentchat_agents (id, channel, transport, target, active, guard_prefix, enter_policy, metadata, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET
					channel = excluded.channel,
					transport = excluded.transport,
					target = excluded.target,
					active = excluded.active,
					guard_prefix = excluded.guard_prefix,
					enter_policy = excluded.enter_policy,
					metadata = excluded.metadata,
					updated_at = excluded.updated_at`,
			)
			.run(
				options.id,
				options.channel,
				options.transport,
				options.target,
				active,
				guardPrefix,
				enterPolicy,
				metadata,
				now,
				now,
			);

		return this.getAgent(options.id)!;
	}

	getAgent(agentId: string): AgentRow | undefined {
		const row = this.db
			.prepare(
				`SELECT id, channel, transport, target, active, guard_prefix, enter_policy, metadata, created_at, updated_at
				FROM agentchat_agents
				WHERE id = ?`,
			)
			.get(agentId) as AgentDbRow | undefined;

		return row ? dbRowToAgent(row) : undefined;
	}

	getAgentsByChannel(channel: string): AgentRow[] {
		const rows = this.db
			.prepare(
				`SELECT id, channel, transport, target, active, guard_prefix, enter_policy, metadata, created_at, updated_at
				FROM agentchat_agents
				WHERE channel = ?
				ORDER BY created_at`,
			)
			.all(channel) as AgentDbRow[];

		return rows.map(dbRowToAgent);
	}

	setAgentActive(agentId: string, active: boolean): void {
		const now = Date.now();
		this.db
			.prepare('UPDATE agentchat_agents SET active = ?, updated_at = ? WHERE id = ?')
			.run(active ? 1 : 0, now, agentId);
	}

	// =========================================================================
	// Messages
	// =========================================================================

	createMessage(params: CreateMessageParams): MessageRow {
		const now = Date.now();
		const meta = params.meta ? JSON.stringify(params.meta) : null;

		const result = this.db
			.prepare(
				`INSERT INTO agentchat_messages (channel, kind, from_agent, to_agent, content, meta, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				params.channel,
				params.kind,
				params.fromAgent,
				params.toAgent ?? null,
				params.content,
				meta,
				now,
			);

		return {
			id: Number(result.lastInsertRowid),
			channel: params.channel,
			kind: params.kind,
			fromAgent: params.fromAgent,
			toAgent: params.toAgent ?? null,
			content: params.content,
			meta: params.meta ?? null,
			createdAt: now,
		};
	}

	getMessage(messageId: number): MessageRow | undefined {
		const row = this.db
			.prepare(
				`SELECT id, channel, kind, from_agent, to_agent, content, meta, created_at
				FROM agentchat_messages
				WHERE id = ?`,
			)
			.get(messageId) as MessageDbRow | undefined;

		return row ? dbRowToMessage(row) : undefined;
	}

	getMessages(channel: string, options?: ListMessagesOptions): MessageRow[] {
		const conditions: string[] = ['channel = ?'];
		const params: (string | number)[] = [channel];

		if (options?.after !== undefined) {
			conditions.push('id > ?');
			params.push(options.after);
		}

		if (options?.kind) {
			conditions.push('kind = ?');
			params.push(options.kind);
		}

		let sql = `SELECT id, channel, kind, from_agent, to_agent, content, meta, created_at
				   FROM agentchat_messages
				   WHERE ${conditions.join(' AND ')}
				   ORDER BY created_at`;

		if (options?.limit) {
			sql += ` LIMIT ${options.limit}`;
		}

		const rows = this.db.prepare(sql).all(...params) as MessageDbRow[];
		return rows.map(dbRowToMessage);
	}

	getDirectMessages(agentId: string, options?: ListDirectMessagesOptions): MessageRow[] {
		let sql = `SELECT id, channel, kind, from_agent, to_agent, content, meta, created_at
				   FROM agentchat_messages
				   WHERE (from_agent = ? OR to_agent = ?) AND kind = 'dm'
				   ORDER BY created_at DESC`;

		if (options?.limit) {
			sql += ` LIMIT ${options.limit}`;
		}

		const rows = this.db.prepare(sql).all(agentId, agentId) as MessageDbRow[];
		return rows.map(dbRowToMessage);
	}

	// =========================================================================
	// Deliveries
	// =========================================================================

	createDelivery(params: CreateDeliveryParams): DeliveryRow {
		const now = Date.now();

		const result = this.db
			.prepare(
				`INSERT INTO agentchat_deliveries (message_id, to_agent, status, attempts, created_at, updated_at)
				VALUES (?, ?, 'pending', 0, ?, ?)`,
			)
			.run(params.messageId, params.toAgent, now, now);

		return {
			id: Number(result.lastInsertRowid),
			messageId: params.messageId,
			toAgent: params.toAgent,
			status: 'pending',
			attempts: 0,
			lastError: null,
			deliveredAt: null,
			createdAt: now,
			updatedAt: now,
		};
	}

	getPendingDeliveries(options?: ListDeliveriesOptions): DeliveryRow[] {
		const conditions: string[] = [];
		const params: (string | number)[] = [];

		// Default to pending or failed status
		if (options?.status) {
			conditions.push('d.status = ?');
			params.push(options.status);
		} else {
			conditions.push("d.status IN ('pending', 'failed')");
		}

		if (options?.toAgent) {
			conditions.push('d.to_agent = ?');
			params.push(options.toAgent);
		}

		// Optionally filter by active agents only
		let joinClause = '';
		if (options?.activeOnly) {
			joinClause = 'INNER JOIN agentchat_agents a ON d.to_agent = a.id AND a.active = 1';
		}

		const sql = `SELECT d.id, d.message_id, d.to_agent, d.status, d.attempts, d.last_error, d.delivered_at, d.created_at, d.updated_at
					 FROM agentchat_deliveries d
					 ${joinClause}
					 WHERE ${conditions.join(' AND ')}
					 ORDER BY d.created_at`;

		const rows = this.db.prepare(sql).all(...params) as DeliveryDbRow[];
		return rows.map(dbRowToDelivery);
	}

	updateDeliveryStatus(deliveryId: number, status: string, error?: string): void {
		const now = Date.now();
		this.db
			.prepare(
				`UPDATE agentchat_deliveries
				SET status = ?, last_error = ?, attempts = attempts + 1, updated_at = ?
				WHERE id = ?`,
			)
			.run(status, error ?? null, now, deliveryId);
	}

	markDelivered(deliveryId: number): void {
		const now = Date.now();
		this.db
			.prepare(
				`UPDATE agentchat_deliveries
				SET status = 'delivered', delivered_at = ?, updated_at = ?
				WHERE id = ?`,
			)
			.run(now, now, deliveryId);
	}

	// =========================================================================
	// Claims
	// =========================================================================

	createClaim(params: CreateClaimParams): ClaimRow {
		const now = Date.now();

		// Use REPLACE to handle upsert for unique(channel, path)
		this.db
			.prepare(
				`INSERT INTO agentchat_claims (channel, agent_id, path, scope, note, expires_at, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(channel, path) DO UPDATE SET
					agent_id = excluded.agent_id,
					scope = excluded.scope,
					note = excluded.note,
					expires_at = excluded.expires_at,
					updated_at = excluded.updated_at`,
			)
			.run(
				params.channel,
				params.agentId,
				params.path,
				params.scope,
				params.note ?? null,
				params.expiresAt ?? null,
				now,
				now,
			);

		return this.getClaim(params.channel, params.path)!;
	}

	getClaim(channel: string, path: string): ClaimRow | undefined {
		const now = Date.now();
		const row = this.db
			.prepare(
				`SELECT id, channel, agent_id, path, scope, note, expires_at, created_at, updated_at
				FROM agentchat_claims
				WHERE channel = ? AND path = ? AND (expires_at IS NULL OR expires_at > ?)`,
			)
			.get(channel, path, now) as ClaimDbRow | undefined;

		return row ? dbRowToClaim(row) : undefined;
	}

	getClaims(channel: string): ClaimRow[] {
		const now = Date.now();
		const rows = this.db
			.prepare(
				`SELECT id, channel, agent_id, path, scope, note, expires_at, created_at, updated_at
				FROM agentchat_claims
				WHERE channel = ? AND (expires_at IS NULL OR expires_at > ?)
				ORDER BY path`,
			)
			.all(channel, now) as ClaimDbRow[];

		return rows.map(dbRowToClaim);
	}

	deleteClaim(channel: string, path: string): boolean {
		const result = this.db
			.prepare('DELETE FROM agentchat_claims WHERE channel = ? AND path = ?')
			.run(channel, path);
		return result.changes > 0;
	}

	// =========================================================================
	// Session Inbox
	// =========================================================================

	injectToInbox(params: InjectParams): InjectResult {
		const now = Date.now();

		try {
			this.db
				.prepare(
					`INSERT INTO agentchat_session_inbox (project_id, member_id, session_id, message_id, dedupe_key, consumed, created_at)
					VALUES (?, ?, ?, ?, ?, 0, ?)`,
				)
				.run(
					params.projectId,
					params.memberId,
					params.sessionId,
					params.messageId,
					params.dedupeKey,
					now,
				);

			return { created: true };
		} catch (err: unknown) {
			// Check for UNIQUE constraint violation (deduplication)
			if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
				return { created: false };
			}
			throw err;
		}
	}

	getUnconsumedInbox(sessionId: string): InboxEntry[] {
		const rows = this.db
			.prepare(
				`SELECT id, project_id, member_id, session_id, message_id, dedupe_key, consumed, created_at
				FROM agentchat_session_inbox
				WHERE session_id = ? AND consumed = 0
				ORDER BY created_at`,
			)
			.all(sessionId) as InboxDbRow[];

		return rows.map(dbRowToInbox);
	}

	markInboxConsumed(inboxIds: number[]): void {
		if (inboxIds.length === 0) return;

		const placeholders = inboxIds.map(() => '?').join(',');
		this.db
			.prepare(`UPDATE agentchat_session_inbox SET consumed = 1 WHERE id IN (${placeholders})`)
			.run(...inboxIds);
	}

	// =========================================================================
	// Retry Operations
	// =========================================================================

	resetFailedDeliveries(channel: string): number {
		const now = Date.now();

		// Reset failed deliveries for agents in the specified channel back to pending
		// This uses a subquery to find deliveries where the recipient agent is in the channel
		const result = this.db
			.prepare(
				`UPDATE agentchat_deliveries
				SET status = 'pending', last_error = NULL, updated_at = ?
				WHERE status = 'failed'
				AND to_agent IN (
					SELECT id FROM agentchat_agents WHERE channel = ?
				)`,
			)
			.run(now, channel);

		return result.changes;
	}
}
