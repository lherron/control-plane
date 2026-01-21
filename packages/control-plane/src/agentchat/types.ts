/**
 * Agentchat type definitions for inter-agent communication.
 *
 * These types define the data structures used by the agentchat system
 * for messaging, delivery tracking, claims, and session inbox management.
 *
 * See specs/agentchat-cp-integration.md for full specification.
 */

// =============================================================================
// Agent Types
// =============================================================================

/**
 * Agent metadata stored in the metadata JSON column.
 */
export interface AgentMetadata {
	projectId: string;
	roleName?: string;
	persona?: string;
	sessionId?: string;
}

/**
 * Agent row representing a roster member in agentchat.
 */
export interface AgentRow {
	/** Agent ID (same as memberId from roster) */
	id: string;
	/** Channel name (canonicalized projectId) */
	channel: string;
	/** Transport type (always "control-plane-session" for roster members) */
	transport: string;
	/** Target identifier (e.g., "{projectId}/{memberId}") */
	target: string;
	/** Whether the agent is active (1) or inactive (0) */
	active: number;
	/** Guard prefix for message formatting */
	guardPrefix: string;
	/** Enter policy ("never" for roster members) */
	enterPolicy: string;
	/** JSON metadata */
	metadata?: AgentMetadata;
	/** Creation timestamp (epoch ms) */
	createdAt: number;
	/** Last update timestamp (epoch ms) */
	updatedAt: number;
}

// =============================================================================
// Message Types
// =============================================================================

/**
 * Message kind discriminator.
 */
export type MessageKind = 'chat' | 'dm' | 'status' | 'claim' | 'release' | 'system';

/**
 * Message row stored in the database.
 */
export interface MessageRow {
	/** Auto-incremented message ID */
	id: number;
	/** Channel the message belongs to */
	channel: string;
	/** Message kind */
	kind: MessageKind;
	/** Sender agent ID */
	fromAgent: string;
	/** Recipient agent ID (null for broadcast) */
	toAgent: string | null;
	/** Message content */
	content: string;
	/** JSON metadata */
	meta?: Record<string, unknown> | null;
	/** Creation timestamp (epoch ms) */
	createdAt: number;
}

/**
 * Parameters for creating a new message.
 */
export interface CreateMessageParams {
	channel: string;
	kind: MessageKind;
	fromAgent: string;
	toAgent?: string | null;
	content: string;
	meta?: Record<string, unknown> | null;
}

// =============================================================================
// Delivery Types
// =============================================================================

/**
 * Delivery status discriminator.
 */
export type DeliveryStatus = 'pending' | 'delivered' | 'failed';

/**
 * Delivery row tracking message delivery to a recipient.
 */
export interface DeliveryRow {
	/** Auto-incremented delivery ID */
	id: number;
	/** Reference to message being delivered */
	messageId: number;
	/** Recipient agent ID */
	toAgent: string;
	/** Delivery status */
	status: DeliveryStatus;
	/** Number of delivery attempts */
	attempts: number;
	/** Last error message if failed */
	lastError?: string | null;
	/** Timestamp when delivered (epoch ms) */
	deliveredAt?: number | null;
	/** Creation timestamp (epoch ms) */
	createdAt: number;
	/** Last update timestamp (epoch ms) */
	updatedAt: number;
}

/**
 * Parameters for creating a new delivery.
 */
export interface CreateDeliveryParams {
	messageId: number;
	toAgent: string;
}

// =============================================================================
// Claim Types
// =============================================================================

/**
 * Claim scope discriminator.
 */
export type ClaimScope = 'file' | 'directory';

/**
 * Claim row for advisory file/directory locking.
 */
export interface ClaimRow {
	/** Auto-incremented claim ID */
	id: number;
	/** Channel the claim belongs to */
	channel: string;
	/** Agent holding the claim */
	agentId: string;
	/** Path being claimed */
	path: string;
	/** Scope of the claim */
	scope: ClaimScope;
	/** Optional note describing the claim purpose */
	note?: string | null;
	/** Expiration timestamp (epoch ms), null for no expiration */
	expiresAt?: number | null;
	/** Creation timestamp (epoch ms) */
	createdAt: number;
	/** Last update timestamp (epoch ms) */
	updatedAt: number;
}

/**
 * Parameters for creating a new claim.
 */
export interface CreateClaimParams {
	channel: string;
	agentId: string;
	path: string;
	scope: ClaimScope;
	note?: string | null;
	expiresAt?: number | null;
}

// =============================================================================
// Session Inbox Types
// =============================================================================

/**
 * Session inbox entry for pending message injection.
 */
export interface InboxEntry {
	/** Auto-incremented inbox entry ID */
	id: number;
	/** Project ID */
	projectId: string;
	/** Member ID (recipient) */
	memberId: string;
	/** Session ID */
	sessionId: string;
	/** Reference to the agentchat message */
	messageId: number;
	/** Deduplication key */
	dedupeKey: string;
	/** Whether the message has been consumed */
	consumed: number;
	/** Creation timestamp (epoch ms) */
	createdAt: number;
}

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
	kind?: MessageKind;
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
	status?: DeliveryStatus;
	/** Only return deliveries for active agents */
	activeOnly?: boolean;
}

// =============================================================================
// Bridge Types
// =============================================================================

/**
 * Authenticated member context for agentchat operations.
 *
 * Carries the identity of the roster member performing the operation.
 * CRITICAL: Must be derived from authenticated run context, never from
 * untrusted input (e.g., request body fields).
 *
 * See specs/agentchat-cp-integration.md section 5.2.
 */
export interface MemberContext {
	/** Roster member ID (UUID) - the authoritative sender identity */
	memberId: string;
	/** Project ID this member belongs to */
	projectId: string;
	/** Role name within the project (e.g., "oracle", "coordinator") */
	roleName?: string;
	/** Active session ID for this member */
	sessionId?: string;
	/** Member's persona/display name */
	persona?: string;
}

/**
 * Options for broadcast messages.
 */
export interface BroadcastOpts {
	/** Message kind (default: 'chat') */
	kind?: 'chat' | 'status';
	/** Whether to trigger recipient turns (default: false for broadcasts) */
	triggerTurn?: boolean;
	/** Optional metadata */
	meta?: Record<string, unknown>;
}

/**
 * Options for direct messages.
 */
export interface DmOpts {
	/** Whether to trigger recipient turn (default: true for DMs) */
	triggerTurn?: boolean;
	/** Optional metadata */
	meta?: Record<string, unknown>;
}

/**
 * Options for creating a claim.
 */
export interface ClaimOpts {
	/** TTL in seconds (optional) */
	ttl?: number;
	/** Optional note describing the claim purpose */
	note?: string;
	/** Force claim even if already claimed by another agent */
	force?: boolean;
}

/**
 * Options for releasing a claim.
 */
export interface ReleaseOpts {
	/** Force release even if claimed by another agent */
	force?: boolean;
}

/**
 * Result of a broadcast or DM operation.
 */
export interface SendResult {
	/** The created message */
	message: MessageRow;
	/** Number of delivery records created */
	deliveryCount: number;
}

/**
 * Result of a claim operation.
 */
export interface ClaimResult {
	/** Whether the claim was successful */
	success: boolean;
	/** The claim row (if successful) */
	claim?: ClaimRow;
	/** Error message (if unsuccessful) */
	error?: string;
	/** The existing claim holder (if blocked by another claim) */
	existingHolder?: string;
}

/**
 * Result of a release operation.
 */
export interface ReleaseResult {
	/** Whether the release was successful */
	success: boolean;
	/** Error message (if unsuccessful) */
	error?: string;
}
