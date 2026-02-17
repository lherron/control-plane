/**
 * Turn Triggering mechanism for agentchat message delivery.
 *
 * Implements turn triggering semantics per spec section 8:
 * - Coalescing: At most one pending "agentchat.inbox" run per member
 * - Rate limiting: maxAgentchatTurnsPerMinute per member
 *
 * See specs/agentchat-cp-integration.md section 8 for full specification.
 */

import { randomUUID } from 'node:crypto';
import type { NormalizedInput, Run, RunId } from '@lherron/shared';
import type { MessageRow } from './types.js';

// =============================================================================
// Constants
// =============================================================================

/** Default rate limit: max agentchat turns per minute per member */
const DEFAULT_MAX_TURNS_PER_MINUTE = 10;

/** Run kind for agentchat inbox processing */
const AGENTCHAT_INBOX_RUN_KIND = 'agentchat.inbox';

/** Gateway ID for agentchat-triggered runs */
const AGENTCHAT_GATEWAY_ID = 'agentchat';

// =============================================================================
// Types
// =============================================================================

/**
 * Result of a trigger attempt.
 */
export interface TriggerResult {
	/** Whether a new run was triggered */
	triggered: boolean;
	/** Run ID if triggered */
	runId?: RunId;
	/** Whether the trigger was coalesced (existing run in progress) */
	coalesced?: boolean;
	/** Whether the trigger was rate-limited */
	rateLimited?: boolean;
}

/**
 * Parameters for triggering a turn.
 */
export interface TriggerTurnParams {
	projectId: string;
	memberId: string;
	sessionId: string;
	message: MessageRow;
}

/**
 * Interface for a run manager (subset of RunManager needed for triggering).
 */
export interface TriggerRunManager {
	/** Get active run for a session */
	getActiveRunForSession(projectId: string, sessionId?: string): Run | undefined;
	/** Enqueue a new run */
	enqueue(input: NormalizedInput): Run;
}

/**
 * Dependencies for TurnTrigger.
 */
export interface TurnTriggerDeps {
	/** Run manager for enqueueing runs */
	runManager: TriggerRunManager;
	/** Max turns per minute per member (default: 10) */
	maxTurnsPerMinute?: number;
	/** Optional logger */
	logger?: {
		debug: (msg: string, ...args: unknown[]) => void;
		info: (msg: string, ...args: unknown[]) => void;
		warn: (msg: string, ...args: unknown[]) => void;
		error: (msg: string, ...args: unknown[]) => void;
	};
}

/**
 * Tracking entry for rate limiting.
 */
interface RateLimitEntry {
	/** Timestamps of recent turns (within the last minute) */
	timestamps: number[];
}

/**
 * Tracking entry for coalescing.
 */
interface CoalesceEntry {
	/** Run ID of pending run */
	runId: RunId;
	/** When the run was queued */
	queuedAt: number;
}

// =============================================================================
// TurnTrigger Class
// =============================================================================

/**
 * Turn trigger for agentchat inbox processing.
 *
 * Implements coalescing and rate limiting per spec section 8.
 *
 * Usage:
 * ```typescript
 * const trigger = new TurnTrigger({ runManager });
 *
 * const result = await trigger.triggerTurn({
 *   projectId: 'project-123',
 *   memberId: 'member-abc',
 *   sessionId: 'session-xyz',
 *   message,
 * });
 *
 * if (result.triggered) {
 *   console.log('New run queued:', result.runId);
 * } else if (result.coalesced) {
 *   console.log('Coalesced with existing run');
 * }
 * ```
 */
export class TurnTrigger {
	private readonly runManager: TriggerRunManager;
	private readonly maxTurnsPerMinute: number;
	private readonly logger?: TurnTriggerDeps['logger'];

	// Track pending runs per member for coalescing
	// Key: `${projectId}:${memberId}`
	private readonly pendingRuns = new Map<string, CoalesceEntry>();

	// Track turn timestamps per member for rate limiting
	// Key: `${projectId}:${memberId}`
	private readonly rateLimits = new Map<string, RateLimitEntry>();

	constructor(deps: TurnTriggerDeps) {
		this.runManager = deps.runManager;
		this.maxTurnsPerMinute = deps.maxTurnsPerMinute ?? DEFAULT_MAX_TURNS_PER_MINUTE;
		this.logger = deps.logger;
	}

	/**
	 * Attempt to trigger a turn for a member.
	 *
	 * Applies coalescing (max one pending run per member) and rate limiting.
	 *
	 * @param params - Trigger parameters
	 * @returns Trigger result
	 */
	async triggerTurn(params: TriggerTurnParams): Promise<TriggerResult> {
		const { projectId, memberId, sessionId, message } = params;
		const memberKey = `${projectId}:${memberId}`;

		// =========================================================================
		// Step 1: Check coalescing (is there already an active agentchat.inbox run?)
		// =========================================================================
		// First check if there's an active agentchat.inbox run for this session
		const activeRun = this.runManager.getActiveRunForSession(projectId, sessionId);
		if (activeRun && activeRun.kind === AGENTCHAT_INBOX_RUN_KIND) {
			// An agentchat.inbox run is already in progress - coalesce
			// Update tracking to point to this run
			this.pendingRuns.set(memberKey, { runId: activeRun.runId, queuedAt: Date.now() });
			this.logger?.debug(
				`[TurnTrigger] Coalescing trigger for member ${memberId} (active agentchat.inbox run ${activeRun.runId})`,
			);
			return { triggered: false, coalesced: true };
		}

		// Check our internal tracking for pending runs
		const existingPending = this.pendingRuns.get(memberKey);
		if (existingPending) {
			// Check if the existing tracked run is still the active run
			if (activeRun && activeRun.runId === existingPending.runId) {
				this.logger?.debug(
					`[TurnTrigger] Coalescing trigger for member ${memberId} (tracked run ${existingPending.runId} still active)`,
				);
				return { triggered: false, coalesced: true };
			}

			// Old pending entry is stale, remove it
			this.pendingRuns.delete(memberKey);
		}

		// =========================================================================
		// Step 2: Check rate limiting
		// =========================================================================
		if (this.isRateLimited(memberKey)) {
			this.logger?.debug(
				`[TurnTrigger] Rate-limited trigger for member ${memberId} (exceeded ${this.maxTurnsPerMinute} turns/minute)`,
			);
			return { triggered: false, rateLimited: true };
		}

		// =========================================================================
		// Step 3: Enqueue new run
		// =========================================================================
		const run = this.enqueueAgentchatInboxRun(projectId, memberId, sessionId, message);

		// Track the pending run for coalescing
		this.pendingRuns.set(memberKey, { runId: run.runId, queuedAt: Date.now() });

		// Record turn for rate limiting
		this.recordTurn(memberKey);

		this.logger?.info(`[TurnTrigger] Triggered turn for member ${memberId}, runId: ${run.runId}`);

		return { triggered: true, runId: run.runId };
	}

	/**
	 * Clear pending run tracking for a member.
	 * Should be called when a run completes.
	 *
	 * @param projectId - Project ID
	 * @param memberId - Member ID
	 */
	clearPendingRun(projectId: string, memberId: string): void {
		const memberKey = `${projectId}:${memberId}`;
		this.pendingRuns.delete(memberKey);
	}

	/**
	 * Check if a member is rate-limited.
	 *
	 * @param memberKey - Combined project:member key
	 * @returns Whether the member is rate-limited
	 */
	private isRateLimited(memberKey: string): boolean {
		const entry = this.rateLimits.get(memberKey);
		if (!entry) return false;

		const now = Date.now();
		const oneMinuteAgo = now - 60_000;

		// Filter to only timestamps within the last minute
		const recentTimestamps = entry.timestamps.filter((t) => t > oneMinuteAgo);

		// Update the entry with filtered timestamps
		if (recentTimestamps.length > 0) {
			entry.timestamps = recentTimestamps;
		} else {
			this.rateLimits.delete(memberKey);
			return false;
		}

		return recentTimestamps.length >= this.maxTurnsPerMinute;
	}

	/**
	 * Record a turn for rate limiting.
	 *
	 * @param memberKey - Combined project:member key
	 */
	private recordTurn(memberKey: string): void {
		const now = Date.now();
		let entry = this.rateLimits.get(memberKey);

		if (!entry) {
			entry = { timestamps: [] };
			this.rateLimits.set(memberKey, entry);
		}

		entry.timestamps.push(now);

		// Cleanup old timestamps
		const oneMinuteAgo = now - 60_000;
		entry.timestamps = entry.timestamps.filter((t) => t > oneMinuteAgo);
	}

	/**
	 * Enqueue an agentchat.inbox run for a member.
	 *
	 * @param projectId - Project ID
	 * @param memberId - Member ID
	 * @param sessionId - Session ID
	 * @param message - The triggering message
	 * @returns The enqueued run
	 */
	private enqueueAgentchatInboxRun(
		projectId: string,
		memberId: string,
		sessionId: string,
		message: MessageRow,
	): Run {
		const now = Date.now();

		// Build the normalized input for the run
		// Note: Using 'terminal' as conversation kind since agentchat is internal
		// mode: 'detached' skips the gateway connectivity check since agentchat runs
		// don't need a connected gateway
		const input: NormalizedInput = {
			gatewayId: AGENTCHAT_GATEWAY_ID,
			conversation: { kind: 'terminal' },
			projectId,
			ui: { gatewayId: AGENTCHAT_GATEWAY_ID, kind: 'stream', id: 'main' },
			content: '[agentchat.inbox] Process pending inbox messages',
			metadata: {
				sessionId,
				kind: AGENTCHAT_INBOX_RUN_KIND,
				agentId: memberId,
				mode: 'detached', // Skip gateway connectivity check
				// Include trigger context (converted to strings for metadata type)
				triggerMessageId: String(message.id),
				triggerFromAgent: message.from_agent,
			},
			receivedAt: now,
			inputKind: 'message',
		};

		return this.runManager.enqueue(input);
	}

	/**
	 * Get statistics about current trigger state.
	 */
	getStats(): {
		pendingRunsCount: number;
		rateLimitedMembers: number;
	} {
		const now = Date.now();
		const oneMinuteAgo = now - 60_000;

		let rateLimitedCount = 0;
		for (const [, entry] of this.rateLimits) {
			const recentCount = entry.timestamps.filter((t) => t > oneMinuteAgo).length;
			if (recentCount >= this.maxTurnsPerMinute) {
				rateLimitedCount++;
			}
		}

		return {
			pendingRunsCount: this.pendingRuns.size,
			rateLimitedMembers: rateLimitedCount,
		};
	}
}
