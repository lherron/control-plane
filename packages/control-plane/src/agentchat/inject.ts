/**
 * Session Injection API for agentchat message delivery.
 *
 * The inject function is called by DeliveryLoop to inject agentchat messages
 * into recipient sessions. It implements:
 * - Session lookup (get member's active session)
 * - Idempotent injection via dedupeKey
 * - Turn triggering with coalescing and rate limiting
 *
 * See specs/agentchat-cp-integration.md section 7.2 for full specification.
 */

import type { IAgentchatRepository, ISessionRepository } from '../repository-interfaces.js';
import type { InjectAttemptResult } from './delivery-loop.js';
import type { TurnTrigger } from './trigger.js';
import type { AgentMetadata, AgentRow, DeliveryRow, MessageRow } from './types.js';

// =============================================================================
// Constants
// =============================================================================

/** Maximum content length before truncation (spec: maxInjectChars) */
const DEFAULT_MAX_INJECT_CHARS = 8000;

/** Truncation marker format */
const TRUNCATION_MARKER = (originalLength: number, messageId: number) =>
	`\n\n[Content truncated: original ${originalLength} chars, showing first ${DEFAULT_MAX_INJECT_CHARS}. Full message: messageId=${messageId}]`;

// =============================================================================
// Types
// =============================================================================

/**
 * Parameters for creating an inject function.
 */
export interface CreateInjectFunctionDeps {
	/** Repository for agentchat data */
	agentchatRepo: IAgentchatRepository;
	/** Repository for session data (to verify session exists) */
	sessionRepo: ISessionRepository;
	/** Turn trigger for enqueueing runs */
	turnTrigger?: TurnTrigger;
	/** Maximum content chars for injection (default: 8000) */
	maxInjectChars?: number;
	/** Optional logger */
	logger?: {
		debug: (msg: string, ...args: unknown[]) => void;
		info: (msg: string, ...args: unknown[]) => void;
		warn: (msg: string, ...args: unknown[]) => void;
		error: (msg: string, ...args: unknown[]) => void;
	};
}

/**
 * Parameters passed to the inject function by DeliveryLoop.
 */
export interface InjectParams {
	projectId: string;
	memberId: string;
	message: MessageRow;
	agent: AgentRow;
	delivery: DeliveryRow;
}

// =============================================================================
// Inject Function Factory
// =============================================================================

/**
 * Create an inject function for use by DeliveryLoop.
 *
 * The inject function handles:
 * 1. Session lookup - verifies recipient has an active session
 * 2. Idempotent injection - uses dedupeKey to prevent duplicates
 * 3. Turn triggering - optionally enqueues a run for the recipient
 *
 * @param deps - Dependencies for injection
 * @returns Inject function for DeliveryLoop
 */
export function createInjectFunction(
	deps: CreateInjectFunctionDeps,
): (params: InjectParams) => Promise<InjectAttemptResult> {
	const { agentchatRepo, sessionRepo, turnTrigger, logger } = deps;
	const maxInjectChars = deps.maxInjectChars ?? DEFAULT_MAX_INJECT_CHARS;

	return async (params: InjectParams): Promise<InjectAttemptResult> => {
		const { projectId, memberId, message, agent, delivery } = params;

		// =========================================================================
		// Step 1: Get session ID from agent metadata
		// =========================================================================
		const metadata = agent.metadata as AgentMetadata | undefined;
		const sessionId = metadata?.sessionId;

		if (!sessionId) {
			logger?.warn(
				`[Inject] No session ID in agent metadata for member ${memberId}, returning session_missing`,
			);
			return {
				success: false,
				error: 'No session ID in agent metadata',
				errorCode: 'session_missing',
				shouldRetry: true, // Retry later when session becomes available
			};
		}

		// =========================================================================
		// Step 2: Verify session exists and is active
		// =========================================================================
		const session = sessionRepo.getSession(sessionId);

		if (!session) {
			logger?.warn(`[Inject] Session ${sessionId} not found for member ${memberId}`);
			return {
				success: false,
				error: `Session not found: ${sessionId}`,
				errorCode: 'session_missing',
				shouldRetry: true, // Retry later when session becomes available
			};
		}

		if (session.status !== 'active') {
			logger?.warn(
				`[Inject] Session ${sessionId} is ${session.status}, not active for member ${memberId}`,
			);
			return {
				success: false,
				error: `Session is ${session.status}, not active`,
				errorCode: 'session_missing',
				shouldRetry: true, // Retry later when session becomes active
			};
		}

		// =========================================================================
		// Step 3: Build deduplication key
		// =========================================================================
		// Format: ${channel}:${messageId}:${memberId}
		const dedupeKey = `${message.channel}:${message.id}:${memberId}`;

		// =========================================================================
		// Step 4: Inject message into session inbox (idempotent)
		// =========================================================================
		try {
			const injectResult = agentchatRepo.injectToInbox({
				projectId,
				memberId,
				sessionId,
				messageId: message.id,
				dedupeKey,
			});

			if (!injectResult.created) {
				// Already injected (deduped) - this is success, just don't trigger another turn
				logger?.debug(
					`[Inject] Message ${message.id} already injected for member ${memberId} (deduped)`,
				);
				return { success: true };
			}

			logger?.info(
				`[Inject] Injected message ${message.id} to session ${sessionId} for member ${memberId}`,
			);
		} catch (error) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			logger?.error(`[Inject] Failed to inject message ${message.id}: ${errorMsg}`);
			return {
				success: false,
				error: `Injection failed: ${errorMsg}`,
				errorCode: 'transport_error',
				shouldRetry: true,
			};
		}

		// =========================================================================
		// Step 5: Determine if we should trigger a turn
		// =========================================================================
		const shouldTrigger = determineTriggerPolicy(message);

		if (shouldTrigger && turnTrigger) {
			try {
				const triggerResult = await turnTrigger.triggerTurn({
					projectId,
					memberId,
					sessionId,
					message,
				});

				if (triggerResult.triggered) {
					logger?.debug(
						`[Inject] Triggered turn for member ${memberId}, runId: ${triggerResult.runId}`,
					);
				} else if (triggerResult.coalesced) {
					logger?.debug(
						`[Inject] Turn coalesced for member ${memberId} (existing run in progress)`,
					);
				} else if (triggerResult.rateLimited) {
					logger?.debug(`[Inject] Turn rate-limited for member ${memberId}`);
				}
			} catch (error) {
				// Trigger failure should not fail the injection
				const errorMsg = error instanceof Error ? error.message : String(error);
				logger?.warn(`[Inject] Failed to trigger turn for member ${memberId}: ${errorMsg}`);
			}
		}

		return { success: true };
	};
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Determine whether a message should trigger a turn.
 *
 * Default policy (spec section 8.1):
 * - DMs: triggerTurn = true
 * - Broadcasts: triggerTurn = false
 * - Claims/Releases: triggerTurn = false
 *
 * Explicit override via message meta.triggerTurn takes precedence.
 *
 * @param message - The message to check
 * @returns Whether a turn should be triggered
 */
function determineTriggerPolicy(message: MessageRow): boolean {
	// Check for explicit override in message metadata
	const meta = message.meta as { triggerTurn?: boolean } | null | undefined;
	if (meta && typeof meta.triggerTurn === 'boolean') {
		return meta.triggerTurn;
	}

	// Default policy based on message kind
	switch (message.kind) {
		case 'dm':
			return true; // DMs trigger by default
		default:
			return false; // Other kinds don't trigger by default
	}
}

/**
 * Truncate content if it exceeds the maximum length.
 *
 * @param content - The content to potentially truncate
 * @param messageId - Message ID for the truncation marker
 * @param maxChars - Maximum character length
 * @returns Truncated content with marker, or original content
 */
export function truncateContent(content: string, messageId: number, maxChars: number): string {
	if (content.length <= maxChars) {
		return content;
	}

	const marker = TRUNCATION_MARKER(content.length, messageId);
	const truncatedLength = maxChars - marker.length;

	if (truncatedLength <= 0) {
		// If even marker doesn't fit, just return marker
		return marker.trim();
	}

	return content.slice(0, truncatedLength) + marker;
}
