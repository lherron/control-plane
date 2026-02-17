/**
 * Session Injection API for agentchat message delivery.
 *
 * The inject function is called by DeliveryLoop to inject agentchat messages
 * into recipient sessions. It implements:
 * - Session lookup (get member's active session)
 * - On-demand session creation if no active session exists
 * - Idempotent injection via dedupeKey
 * - Turn triggering with coalescing and rate limiting
 *
 * See specs/agentchat-cp-integration.md section 7.2 for full specification.
 */

import type { ProjectConfig, WorkItemRosterMember } from '@lherron/shared';
import { ensureProjectRosterMemberSession } from '../project-roster.js';
import type {
	IAgentchatRepository,
	IProjectRosterRepository,
	ISessionRepository,
} from '../repository-interfaces.js';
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
	// =========================================================================
	// Session creation dependencies (for on-demand session creation)
	// =========================================================================
	/** Project roster repository (to get/update roster members) */
	projectRosters?: IProjectRosterRepository;
	/** Get project config (needed for session backend kind) */
	getProject?: (projectId: string) => ProjectConfig | undefined;
	/** Callback to sync agent metadata after session creation */
	syncAgentMetadata?: (projectId: string, memberId: string, sessionId: string) => void;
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
	const {
		agentchatRepo,
		sessionRepo,
		turnTrigger,
		logger,
		projectRosters,
		getProject,
		syncAgentMetadata,
	} = deps;
	const maxInjectChars = deps.maxInjectChars ?? DEFAULT_MAX_INJECT_CHARS;

	return async (params: InjectParams): Promise<InjectAttemptResult> => {
		const { projectId, memberId, message, agent, delivery } = params;

		// =========================================================================
		// Step 1: Get session ID from agent metadata, or create session on demand
		// =========================================================================
		const metadata: AgentMetadata | undefined =
			typeof agent.metadata === 'string'
				? JSON.parse(agent.metadata)
				: (agent.metadata ?? undefined);
		let sessionId = metadata?.sessionId;

		// If no session exists, try to create one on demand
		if (!sessionId) {
			const createResult = tryCreateSession({
				projectId,
				memberId,
				projectRosters,
				getProject,
				sessionRepo,
				syncAgentMetadata,
				logger,
			});

			if (createResult.error) {
				return createResult.error;
			}
			if (!createResult.sessionId) {
				return {
					success: false,
					error: 'Session creation returned no sessionId',
					errorCode: 'session_missing',
					shouldRetry: true,
				};
			}
			sessionId = createResult.sessionId;
		}

		// =========================================================================
		// Step 2: Verify session exists and is active
		// =========================================================================
		let session = sessionRepo.getSession(sessionId);

		if (!session) {
			logger?.warn(`[Inject] Session ${sessionId} not found for member ${memberId}`);
			return {
				success: false,
				error: `Session not found: ${sessionId}`,
				errorCode: 'session_missing',
				shouldRetry: true, // Retry later when session becomes available
			};
		}

		// If session is not active, try to create a new one
		if (session.status !== 'active') {
			logger?.info(
				`[Inject] Session ${sessionId} is ${session.status}, attempting to create new session`,
			);

			const createResult = tryCreateSession({
				projectId,
				memberId,
				projectRosters,
				getProject,
				sessionRepo,
				syncAgentMetadata,
				logger,
				forceNew: true, // Force creating a new session
			});

			if (createResult.error) {
				return createResult.error;
			}
			if (!createResult.sessionId) {
				return {
					success: false,
					error: 'Session creation returned no sessionId',
					errorCode: 'session_missing',
					shouldRetry: true,
				};
			}

			sessionId = createResult.sessionId;
			session = sessionRepo.getSession(sessionId);

			if (!session || session.status !== 'active') {
				logger?.warn(`[Inject] Failed to create active session for member ${memberId}`);
				return {
					success: false,
					error: 'Failed to create active session',
					errorCode: 'session_missing',
					shouldRetry: true,
				};
			}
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
 * Result of session creation attempt.
 */
interface TryCreateSessionResult {
	sessionId?: string;
	error?: InjectAttemptResult;
}

/**
 * Try to create a session for a roster member on demand.
 *
 * This is called when:
 * 1. No sessionId exists in agent metadata
 * 2. The existing session is not active
 *
 * @returns sessionId if created, or error result
 */
function tryCreateSession(options: {
	projectId: string;
	memberId: string;
	projectRosters?: IProjectRosterRepository;
	getProject?: (projectId: string) => ProjectConfig | undefined;
	sessionRepo: ISessionRepository;
	syncAgentMetadata?: (projectId: string, memberId: string, sessionId: string) => void;
	logger?: CreateInjectFunctionDeps['logger'];
	forceNew?: boolean;
}): TryCreateSessionResult {
	const {
		projectId,
		memberId,
		projectRosters,
		getProject,
		sessionRepo,
		syncAgentMetadata,
		logger,
		forceNew,
	} = options;

	// Check if we have the required dependencies for session creation
	if (!projectRosters || !getProject) {
		logger?.warn(
			`[Inject] No session for member ${memberId} and session creation deps not available`,
		);
		return {
			error: {
				success: false,
				error: 'No session ID in agent metadata and session creation not available',
				errorCode: 'session_missing',
				shouldRetry: true,
			},
		};
	}

	// Get project config
	const project = getProject(projectId);
	if (!project) {
		logger?.warn(`[Inject] Project ${projectId} not found for session creation`);
		return {
			error: {
				success: false,
				error: `Project not found: ${projectId}`,
				errorCode: 'session_missing',
				shouldRetry: true,
			},
		};
	}

	// Get roster and find member
	const roster = projectRosters.getRoster(projectId);
	if (!roster) {
		logger?.warn(`[Inject] No roster found for project ${projectId}`);
		return {
			error: {
				success: false,
				error: `No roster for project: ${projectId}`,
				errorCode: 'session_missing',
				shouldRetry: true,
			},
		};
	}

	const member = roster.members.find((m) => m.memberId === memberId);
	if (!member) {
		logger?.warn(`[Inject] Member ${memberId} not found in roster for project ${projectId}`);
		return {
			error: {
				success: false,
				error: `Member not found in roster: ${memberId}`,
				errorCode: 'session_missing',
				shouldRetry: false, // Don't retry if member doesn't exist
			},
		};
	}

	// Build agent target for session creation
	const agentTarget = `${member.persona ?? member.roleName}`;

	try {
		// Use ensureProjectRosterMemberSession to create or resume session
		const {
			session,
			member: updatedMember,
			changed,
		} = ensureProjectRosterMemberSession({
			sessionRepo,
			project,
			member,
			model: member.model,
			backendKind: member.backendKind,
			harness: member.harness,
			agentTarget,
			policy: forceNew ? 'new' : 'resume-or-new',
		});

		// If roster member was updated, persist it using withRoster
		if (changed) {
			const updateResult = projectRosters.withRoster(
				projectId,
				{ createIfMissing: false, now: Date.now() },
				(roster) => {
					// Replace the member in the roster
					const updatedMembers = roster.members.map((m) =>
						m.memberId === updatedMember.memberId ? updatedMember : m,
					);
					return {
						roster: { ...roster, members: updatedMembers },
						value: true,
					};
				},
			);

			if (updateResult) {
				logger?.info(
					`[Inject] Created session ${session.sessionId} for member ${memberId} (${member.persona})`,
				);

				// Sync agent metadata with new session ID
				if (syncAgentMetadata) {
					syncAgentMetadata(projectId, memberId, session.sessionId);
				}
			}
		}

		return { sessionId: session.sessionId };
	} catch (error) {
		const errorMsg = error instanceof Error ? error.message : String(error);
		logger?.error(`[Inject] Failed to create session for member ${memberId}: ${errorMsg}`);
		return {
			error: {
				success: false,
				error: `Session creation failed: ${errorMsg}`,
				errorCode: 'transport_error',
				shouldRetry: true,
			},
		};
	}
}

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
	const meta: { triggerTurn?: boolean } | null | undefined =
		typeof message.meta === 'string' ? JSON.parse(message.meta) : message.meta;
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
