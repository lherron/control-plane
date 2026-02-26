/**
 * Agentchat type definitions for inter-agent communication.
 *
 * Row types (AgentRow, MessageRow, DeliveryRow, ClaimRow, SessionInboxRow)
 * are re-exported from @agentchat/database to ensure a single source of truth.
 * CP-specific types (bridge types, query options) are defined here.
 */

// =============================================================================
// Re-export row types from @agentchat/database
// =============================================================================

export type {
	AgentRow,
	MessageRow,
	DeliveryRow,
	ClaimRow,
	SessionInboxRow,
	MessageKind,
	DeliveryStatus,
	ClaimScope,
	DeliveryWithMessage,
} from '@lherron/agentchat/database';

// =============================================================================
// CP-Specific Agent Types
// =============================================================================

/**
 * Agent metadata stored in the metadata JSON column.
 * CP agents store structured metadata; agentchat stores it as a JSON string.
 */
export interface AgentMetadata {
	projectId: string;
	roleName?: string;
	persona?: string;
	sessionId?: string;
}

// =============================================================================
// Message Parameters
// =============================================================================

/**
 * Parameters for creating a new message (CP-specific shape).
 */
export interface CreateMessageParams {
	channel: string;
	kind: string;
	fromAgent: string;
	toAgent?: string | null;
	content: string;
	meta?: Record<string, unknown> | null;
}

// =============================================================================
// Delivery Parameters
// =============================================================================

/**
 * Parameters for creating a new delivery.
 */
export interface CreateDeliveryParams {
	messageId: number;
	channel: string;
	toAgent: string;
}

// =============================================================================
// Claim Parameters
// =============================================================================

/**
 * Claim scope as used by the CP bridge (maps 'directory' to agentchat 'dir').
 */
export type CpClaimScope = 'file' | 'directory';

/**
 * Parameters for creating a new claim.
 */
export interface CreateClaimParams {
	channel: string;
	agentId: string;
	path: string;
	scope: CpClaimScope;
	note?: string | null;
	expiresAt?: number | null;
}

// =============================================================================
// Session Inbox Parameters
// =============================================================================

/**
 * Parameters for injecting a message into a session inbox.
 */
export interface InjectParams {
	projectId: string;
	memberId: string;
	sessionId: string;
	messageId: number;
	dedupeKey: string;
}

/**
 * Result of an injection operation.
 */
export interface InjectResult {
	/** Whether a new entry was created (false if deduped) */
	created: boolean;
}

// =============================================================================
// Query Options
// =============================================================================

/**
 * Options for listing messages.
 */
export interface ListMessagesOptions {
	/** Maximum number of messages to return */
	limit?: number;
	/** Return messages after this ID */
	after?: number;
	/** Filter by message kind */
	kind?: string;
}

/**
 * Options for listing direct messages.
 */
export interface ListDirectMessagesOptions {
	/** Maximum number of messages to return */
	limit?: number;
}

/**
 * Options for listing deliveries.
 */
export interface ListDeliveriesOptions {
	/** Filter by recipient agent */
	toAgent?: string;
	/** Filter by delivery status */
	status?: string;
	/** Only return deliveries for active agents */
	activeOnly?: boolean;
}

// =============================================================================
// Bridge Types (CP-specific)
// =============================================================================

/**
 * Authenticated member context for agentchat operations.
 */
export interface MemberContext {
	memberId: string;
	projectId: string;
	roleName?: string;
	sessionId?: string;
	persona?: string;
}

/**
 * Options for broadcast messages.
 */
export interface BroadcastOpts {
	kind?: 'chat' | 'status';
	triggerTurn?: boolean;
	meta?: Record<string, unknown>;
}

/**
 * Options for direct messages.
 */
export interface DmOpts {
	triggerTurn?: boolean;
	meta?: Record<string, unknown>;
}

/**
 * Options for creating a claim.
 */
export interface ClaimOpts {
	ttl?: number;
	note?: string;
	force?: boolean;
}

/**
 * Options for releasing a claim.
 */
export interface ReleaseOpts {
	force?: boolean;
}

/**
 * Result of a broadcast or DM operation.
 */
export interface SendResult {
	message: import('@lherron/agentchat/database').MessageRow;
	deliveryCount: number;
}

/**
 * Result of a claim operation.
 */
export interface ClaimResult {
	success: boolean;
	claim?: import('@lherron/agentchat/database').ClaimRow;
	error?: string;
	existingHolder?: string;
}

/**
 * Result of a release operation.
 */
export interface ReleaseResult {
	success: boolean;
	error?: string;
}
