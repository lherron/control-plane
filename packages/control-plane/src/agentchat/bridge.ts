/**
 * AgentchatBridge - Central integration component for agentchat.
 *
 * The bridge connects roster members to agentchat, enabling inter-agent
 * communication via broadcast/DM messages, with optional human participation.
 *
 * Key responsibilities:
 * - Sync roster members to agent rows
 * - Create messages (broadcast, DM) with delivery tracking
 * - Manage advisory claims on files/directories
 *
 * CRITICAL SECURITY: Sender identity (fromAgent) is always derived from
 * MemberContext, never from untrusted input. See spec section 5.2.
 *
 * See specs/agentchat-cp-integration.md for full specification.
 */

import type { WorkItemRosterMember, WorkItemRosterV1 } from '@lherron/shared';
import type { IAgentchatRepository, IProjectRosterRepository } from '../repository-interfaces.js';
import { buildAgentTarget } from './channel.js';
import type {
	AgentRow,
	BroadcastOpts,
	ClaimOpts,
	ClaimResult,
	ClaimRow,
	CpClaimScope,
	DmOpts,
	MemberContext,
	MessageRow,
	ReleaseOpts,
	ReleaseResult,
	SendResult,
} from './types.js';

// =============================================================================
// Constants
// =============================================================================

/** Default guard prefix for message formatting */
const DEFAULT_GUARD_PREFIX = '# [agentchat] ';

/** Default enter policy for roster members (never auto-enter) */
const DEFAULT_ENTER_POLICY = 'never';

/** Transport type for control-plane sessions */
const TRANSPORT_CP_SESSION = 'control-plane-session';

/** Resolves the agentchat channel for a project. */
type ChannelResolver = (projectId: string) => string;

// =============================================================================
// Bridge Dependencies
// =============================================================================

/**
 * Dependencies required by AgentchatBridge.
 */
export interface AgentchatBridgeDeps {
	/** Repository for agentchat data (agents, messages, deliveries, claims, inbox) */
	agentchatRepo: IAgentchatRepository;
	/** Repository for project rosters */
	projectRosters: IProjectRosterRepository;
	/** Channel resolver delegated from agentchat config resolution. */
	channelResolver: ChannelResolver;
}

// =============================================================================
// AgentchatBridge Class
// =============================================================================

/**
 * Central bridge for agentchat integration with control-plane rosters.
 *
 * Usage:
 * ```typescript
 * const bridge = new AgentchatBridge({
 *   agentchatRepo,
 *   projectRosters,
 *   channelResolver: () => 'main',
 * });
 *
 * // Sync roster to agents (call on roster changes)
 * bridge.syncRosterToAgents(projectId);
 *
 * // Send messages (MemberContext derived from authenticated run)
 * bridge.broadcast(ctx, 'Hello everyone!');
 * bridge.dm(ctx, 'member-123', 'Private message');
 *
 * // Manage claims
 * bridge.claim(ctx, 'src/utils.ts', 'file', { note: 'Refactoring' });
 * bridge.release(ctx, 'src/utils.ts');
 * ```
 */
export class AgentchatBridge {
	private readonly agentchatRepo: IAgentchatRepository;
	private readonly projectRosters: IProjectRosterRepository;
	private readonly channelResolver: ChannelResolver;

	constructor(deps: AgentchatBridgeDeps) {
		this.agentchatRepo = deps.agentchatRepo;
		this.projectRosters = deps.projectRosters;
		this.channelResolver = deps.channelResolver;
	}

	// =========================================================================
	// Roster-to-Agent Synchronization
	// =========================================================================

	/**
	 * Synchronize roster members to agent rows for a project.
	 *
	 * This should be called:
	 * - On startup for all active projects
	 * - On roster member upsert/state change
	 *
	 * Agent mapping (spec section 5.1):
	 * - AgentRow.id = memberId
	 * - AgentRow.channel = resolveChannel(projectId)
	 * - AgentRow.transport = "control-plane-session"
	 * - AgentRow.target = "{projectId}/{memberId}"
	 * - AgentRow.active = 1 iff member.state === 'active'
	 * - Metadata: { projectId, roleName, persona, sessionId }
	 *
	 * @param projectId - The project to sync
	 * @returns Number of agents upserted
	 */
	syncRosterToAgents(projectId: string): number {
		const roster = this.projectRosters.getRoster(projectId);
		if (!roster) {
			// No roster for this project - nothing to sync
			return 0;
		}

		return this.syncRoster(projectId, roster);
	}

	/**
	 * Internal sync implementation.
	 * @internal
	 */
	private syncRoster(projectId: string, roster: WorkItemRosterV1): number {
		const channel = this.resolveChannel(projectId);
		let count = 0;

		for (const member of roster.members) {
			this.syncMemberToAgent(projectId, channel, member);
			count++;
		}

		return count;
	}

	/**
	 * Sync a single roster member to an agent row.
	 * @internal
	 */
	private syncMemberToAgent(
		projectId: string,
		channel: string,
		member: WorkItemRosterMember,
	): AgentRow {
		const metadata: Record<string, unknown> = {
			projectId,
			roleName: member.roleName,
			persona: member.persona,
			sessionId: member.session.activeSessionId ?? undefined,
		};

		return this.agentchatRepo.upsertAgent({
			id: member.memberId,
			channel,
			transport: TRANSPORT_CP_SESSION,
			target: buildAgentTarget(projectId, member.memberId),
			active: member.state === 'active',
			guardPrefix: DEFAULT_GUARD_PREFIX,
			enterPolicy: DEFAULT_ENTER_POLICY,
			metadata,
		});
	}

	// =========================================================================
	// Message Operations
	// =========================================================================

	/**
	 * Send a broadcast message to all agents in the project channel.
	 *
	 * CRITICAL: fromAgent is ALWAYS derived from ctx.memberId, never from
	 * external input. This prevents identity spoofing.
	 *
	 * @param ctx - Authenticated member context (derived from run, not request body)
	 * @param content - Message content
	 * @param opts - Optional broadcast options
	 * @returns The created message and delivery count
	 */
	broadcast(ctx: MemberContext, content: string, opts?: BroadcastOpts): SendResult {
		const channel = this.resolveChannel(ctx.projectId);
		const kind = opts?.kind ?? 'chat';

		// Build metadata with triggerTurn flag (default: false for broadcasts)
		const triggerTurn = opts?.triggerTurn ?? false;
		const meta = {
			...(opts?.meta ?? {}),
			triggerTurn,
		};

		// Create message - fromAgent MUST be ctx.memberId (spec section 5.2)
		const message = this.agentchatRepo.createMessage({
			channel,
			kind,
			fromAgent: ctx.memberId,
			toAgent: null, // Broadcast = no specific recipient
			content,
			meta,
		});

		// Create delivery records for all active agents in the channel (except sender)
		const agents = this.agentchatRepo.getAgentsByChannel(channel);
		let deliveryCount = 0;

		for (const agent of agents) {
			// Skip sender (don't deliver to self)
			if (agent.id === ctx.memberId) {
				continue;
			}
			// Skip inactive agents
			if (!agent.active) {
				continue;
			}

			this.agentchatRepo.createDelivery({
				messageId: message.id,
				channel,
				toAgent: agent.id,
			});
			deliveryCount++;
		}

		return { message, deliveryCount };
	}

	/**
	 * Send a direct message to a specific agent.
	 *
	 * CRITICAL: fromAgent is ALWAYS derived from ctx.memberId, never from
	 * external input. This prevents identity spoofing.
	 *
	 * @param ctx - Authenticated member context
	 * @param toMemberId - Recipient member ID
	 * @param content - Message content
	 * @param opts - Optional DM options
	 * @returns The created message and delivery count (always 1 for DM)
	 * @throws Error if recipient agent not found
	 */
	dm(ctx: MemberContext, toMemberId: string, content: string, opts?: DmOpts): SendResult {
		const channel = this.resolveChannel(ctx.projectId);

		// Verify recipient exists
		const recipient = this.agentchatRepo.getAgent(toMemberId);
		if (!recipient) {
			throw new Error(`Recipient agent not found: ${toMemberId}`);
		}

		// Build metadata with triggerTurn flag (default: true for DMs)
		const triggerTurn = opts?.triggerTurn ?? true;
		const meta = {
			...(opts?.meta ?? {}),
			triggerTurn,
		};

		// Create message - fromAgent MUST be ctx.memberId (spec section 5.2)
		const message = this.agentchatRepo.createMessage({
			channel,
			kind: 'dm',
			fromAgent: ctx.memberId,
			toAgent: toMemberId,
			content,
			meta,
		});

		// Create single delivery record
		this.agentchatRepo.createDelivery({
			messageId: message.id,
			channel,
			toAgent: toMemberId,
		});

		return { message, deliveryCount: 1 };
	}

	// =========================================================================
	// Claim Operations
	// =========================================================================

	/**
	 * Create an advisory claim on a file or directory.
	 *
	 * Claims are advisory - they don't prevent access, but signal intent
	 * to other agents. Broadcasts a 'claim' message to the channel.
	 *
	 * @param ctx - Authenticated member context
	 * @param path - Path to claim (relative, no traversal)
	 * @param scope - 'file' or 'directory'
	 * @param opts - Optional claim options
	 * @returns Claim result
	 */
	claim(ctx: MemberContext, path: string, scope: CpClaimScope, opts?: ClaimOpts): ClaimResult {
		const channel = this.resolveChannel(ctx.projectId);

		// Validate path (no traversal, no absolute paths)
		const pathError = this.validateClaimPath(path);
		if (pathError) {
			return { success: false, error: pathError };
		}

		// Check for existing claim
		const existingClaim = this.agentchatRepo.getClaim(channel, path);
		if (existingClaim && existingClaim.agent_id !== ctx.memberId) {
			if (!opts?.force) {
				return {
					success: false,
					error: 'Path already claimed by another agent',
					existingHolder: existingClaim.agent_id,
				};
			}
			// Force mode: proceed to overwrite
		}

		// Calculate expiration if TTL provided
		const expiresAt = opts?.ttl ? Date.now() + opts.ttl * 1000 : null;

		// Create/update claim
		const claim = this.agentchatRepo.createClaim({
			channel,
			agentId: ctx.memberId,
			path,
			scope,
			note: opts?.note ?? null,
			expiresAt,
		});

		// Broadcast claim message (non-triggering)
		this.broadcastClaimMessage(ctx, claim, 'claim');

		return { success: true, claim };
	}

	/**
	 * Release an advisory claim on a file or directory.
	 *
	 * @param ctx - Authenticated member context
	 * @param path - Path to release
	 * @param opts - Optional release options
	 * @returns Release result
	 */
	release(ctx: MemberContext, path: string, opts?: ReleaseOpts): ReleaseResult {
		const channel = this.resolveChannel(ctx.projectId);

		// Check for existing claim
		const existingClaim = this.agentchatRepo.getClaim(channel, path);
		if (!existingClaim) {
			return { success: false, error: 'No claim exists on this path' };
		}

		// Verify ownership (unless force mode)
		if (existingClaim.agent_id !== ctx.memberId && !opts?.force) {
			return { success: false, error: 'Cannot release claim owned by another agent' };
		}

		// Delete claim
		const deleted = this.agentchatRepo.deleteClaim(channel, path);
		if (!deleted) {
			return { success: false, error: 'Failed to delete claim' };
		}

		// Broadcast release message (non-triggering)
		this.broadcastClaimMessage(ctx, existingClaim, 'release');

		return { success: true };
	}

	/**
	 * Get all active claims for a project.
	 *
	 * @param projectId - Project ID
	 * @returns Array of active claims
	 */
	getClaims(projectId: string): ClaimRow[] {
		const channel = this.resolveChannel(projectId);
		return this.agentchatRepo.getClaims(channel);
	}

	// =========================================================================
	// Discord Mirror Operations
	// =========================================================================

	/**
	 * Mirror an inbound Discord user message to agentchat as a broadcast.
	 *
	 * Creates a message from a virtual human identity (e.g., "human:discord:12345")
	 * so other agents in the channel can see the Discord conversation.
	 * Uses triggerTurn=false — this is informational, not a request.
	 *
	 * @param opts - Mirror options
	 * @returns The created message and delivery count, or undefined if no channel
	 */
	mirrorInbound(opts: {
		projectId: string;
		content: string;
		source: { kind: 'discord'; userId?: string; channelId?: string };
	}): SendResult | undefined {
		const channel = this.resolveChannel(opts.projectId);
		const fromAgent = opts.source.userId
			? `human:discord:${opts.source.userId}`
			: 'human:discord:unknown';

		// Ensure virtual agent exists (FK constraint on agentchat_messages.from_agent)
		this.agentchatRepo.upsertAgent({
			id: fromAgent,
			channel,
			transport: 'noop',
			target: `discord/${fromAgent}`,
			active: false,
			guardPrefix: DEFAULT_GUARD_PREFIX,
			enterPolicy: DEFAULT_ENTER_POLICY,
			metadata: { projectId: opts.projectId, persona: 'discord-user' },
		});

		const message = this.agentchatRepo.createMessage({
			channel,
			kind: 'chat',
			fromAgent,
			toAgent: null,
			content: opts.content,
			meta: {
				triggerTurn: false,
				source: 'discord',
				discordChannelId: opts.source.channelId,
			},
		});

		// Create delivery records for all active agents in the channel
		const agents = this.agentchatRepo.getAgentsByChannel(channel);
		let deliveryCount = 0;
		for (const agent of agents) {
			if (agent.active) {
				this.agentchatRepo.createDelivery({
					messageId: message.id,
					channel,
					toAgent: agent.id,
				});
				deliveryCount++;
			}
		}

		return { message, deliveryCount };
	}

	/**
	 * Mirror an agent's run output back to agentchat as a broadcast.
	 *
	 * Uses the binding's agentId (roster memberId) as the sender identity.
	 * Uses triggerTurn=false — this is informational, not a request.
	 *
	 * @param opts - Mirror options
	 * @returns The created message and delivery count, or undefined if no agentId
	 */
	mirrorOutbound(opts: {
		projectId: string;
		content: string;
		runId: string;
		agentId: string;
		sessionId?: string;
	}): SendResult | undefined {
		const channel = this.resolveChannel(opts.projectId);

		// Resolve agentId: if it looks like a role name (not a UUID), look up the memberId
		let resolvedAgentId = opts.agentId;
		if (!opts.agentId.includes('-')) {
			// Likely a role name — resolve via roster
			const roster = this.projectRosters.getRoster(opts.projectId);
			const member = roster?.members.find((m) => m.roleName === opts.agentId);
			if (member) {
				resolvedAgentId = member.memberId;
			}
		}

		const message = this.agentchatRepo.createMessage({
			channel,
			kind: 'chat',
			fromAgent: resolvedAgentId,
			toAgent: null,
			content: opts.content,
			meta: {
				triggerTurn: false,
				source: 'discord',
				runId: opts.runId,
				sessionId: opts.sessionId,
			},
		});

		// Create delivery records for all active agents (except sender)
		const agents = this.agentchatRepo.getAgentsByChannel(channel);
		let deliveryCount = 0;
		for (const agent of agents) {
			if (agent.id !== resolvedAgentId && agent.active) {
				this.agentchatRepo.createDelivery({
					messageId: message.id,
					channel,
					toAgent: agent.id,
				});
				deliveryCount++;
			}
		}

		return { message, deliveryCount };
	}

	// =========================================================================
	// Utility Methods
	// =========================================================================

	/**
	 * Get agent by member ID.
	 */
	getAgent(memberId: string): AgentRow | undefined {
		return this.agentchatRepo.getAgent(memberId);
	}

	/**
	 * Get all agents in a project channel.
	 */
	getAgentsForProject(projectId: string): AgentRow[] {
		const channel = this.resolveChannel(projectId);
		return this.agentchatRepo.getAgentsByChannel(channel);
	}

	/**
	 * Get messages for a project channel.
	 */
	getMessages(projectId: string, opts?: { limit?: number; after?: number }): MessageRow[] {
		const channel = this.resolveChannel(projectId);
		return this.agentchatRepo.getMessages(channel, opts);
	}

	/**
	 * Reset failed deliveries for a project, allowing them to be retried.
	 *
	 * @param projectId - Project ID
	 * @returns Number of deliveries reset to pending
	 */
	retryFailedDeliveries(projectId: string): number {
		const channel = this.resolveChannel(projectId);
		return this.agentchatRepo.resetFailedDeliveries(channel);
	}

	/**
	 * Resolve the effective agentchat channel for a project.
	 */
	resolveChannel(projectId: string): string {
		return this.channelResolver(projectId);
	}

	// =========================================================================
	// Internal Helpers
	// =========================================================================

	/**
	 * Validate a claim path.
	 * @returns Error message if invalid, undefined if valid
	 */
	private validateClaimPath(path: string): string | undefined {
		if (!path || path.trim() === '') {
			return 'Path cannot be empty';
		}

		// No absolute paths
		if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) {
			return 'Absolute paths are not allowed';
		}

		// No path traversal
		if (path.includes('..')) {
			return 'Path traversal (..) is not allowed';
		}

		return undefined;
	}

	/**
	 * Broadcast a claim/release message.
	 * These are non-triggering by design.
	 */
	private broadcastClaimMessage(
		ctx: MemberContext,
		claim: ClaimRow,
		kind: 'claim' | 'release',
	): void {
		const channel = this.resolveChannel(ctx.projectId);
		const content =
			kind === 'claim'
				? `Claimed ${claim.scope} "${claim.path}"${claim.note ? `: ${claim.note}` : ''}`
				: `Released ${claim.scope} "${claim.path}"`;

		// Create message - these are broadcasts, not triggering
		const message = this.agentchatRepo.createMessage({
			channel,
			kind,
			fromAgent: ctx.memberId,
			toAgent: null,
			content,
			meta: {
				path: claim.path,
				scope: claim.scope,
				note: claim.note,
			},
		});

		// Create delivery records for all active agents (except sender)
		const agents = this.agentchatRepo.getAgentsByChannel(channel);
		for (const agent of agents) {
			if (agent.id !== ctx.memberId && agent.active) {
				this.agentchatRepo.createDelivery({
					messageId: message.id,
					channel,
					toAgent: agent.id,
				});
			}
		}
	}
}
