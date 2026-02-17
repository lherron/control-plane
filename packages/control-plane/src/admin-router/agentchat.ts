/**
 * Admin routes for agentchat operations.
 *
 * Provides HTTP endpoints for:
 * - Sending broadcast/DM messages (admin-originated)
 * - Listing messages, agents, claims
 * - Manual sync and retry triggers
 * - Internal tool execution for roster members (section 10.1)
 *
 * Per spec section 10.2, admin endpoints:
 * - Require admin authentication
 * - Can specify fromAgent with audit trail
 * - Are separate from internal roster tool surface
 *
 * The internal tool execution endpoint (section 10.1) allows roster members
 * to execute agentchat tools during their runs, with identity derived from
 * the authenticated session context.
 *
 * See specs/agentchat-cp-integration.md sections 10.1 and 10.2.
 */

import type { Router } from 'express';
import { z } from 'zod';
import type { AgentchatBridge } from '../agentchat/bridge.js';
import {
	AGENTCHAT_TOOL_DEFINITIONS,
	createAgentchatToolHandlers,
	dispatchAgentchatTool,
	getAgentchatToolNames,
	isAgentchatTool,
} from '../agentchat/tools.js';
import type { MemberContext, MessageKind } from '../agentchat/types.js';
import { validateClaimPath, validateMessageContent, validateTtl } from '../agentchat/validation.js';
import type { IAgentchatRepository } from '../repository-interfaces.js';
import { type AdminRouterDeps, handleValidationError, log } from './shared.js';

// =============================================================================
// Request Schemas
// =============================================================================

/**
 * Schema for POST /agentchat/messages
 *
 * Supports both UUID-based addressing (fromAgent/toAgent) and
 * persona-based addressing (fromPersona/toPersona) for convenience.
 * Persona is resolved to agent ID within the project scope.
 */
const SendMessageSchema = z.object({
	content: z.string().min(1, 'content is required'),
	kind: z.enum(['chat', 'dm', 'status']).optional().default('chat'),
	toAgent: z.string().optional(), // Required for DM, optional for broadcast
	fromAgent: z.string().optional(), // Admin can specify sender (audited)
	toPersona: z.string().optional(), // Alternative to toAgent - resolved by persona
	fromPersona: z.string().optional(), // Alternative to fromAgent - resolved by persona
	triggerTurn: z.boolean().optional(),
	meta: z.record(z.unknown()).optional(),
});

/**
 * Schema for POST /agentchat/claims
 */
const CreateClaimSchema = z.object({
	path: z.string().min(1, 'path is required'),
	scope: z.enum(['file', 'directory']),
	agentId: z.string().min(1, 'agentId is required'), // Who owns the claim
	ttl: z.number().int().positive().optional(),
	note: z.string().optional(),
	force: z.boolean().optional(),
});

/**
 * Schema for DELETE /agentchat/claims
 */
const DeleteClaimSchema = z.object({
	path: z.string().min(1, 'path is required'),
	agentId: z.string().optional(), // For ownership verification
	force: z.boolean().optional(),
});

/**
 * Schema for POST /agentchat/sync
 */
const SyncSchema = z.object({
	retryPending: z.boolean().optional(),
});

/**
 * Schema for POST /agentchat/tools/execute
 *
 * Internal tool execution endpoint for roster members.
 * The memberId is derived from the sessionId (not from request body).
 */
const ExecuteToolSchema = z.object({
	sessionId: z.string().min(1, 'sessionId is required'),
	toolName: z.string().min(1, 'toolName is required'),
	input: z.record(z.unknown()).optional().default({}),
});

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Find roster member by sessionId.
 *
 * This is the critical security function that derives member identity from
 * the authenticated session context, per spec section 5.2.
 *
 * @returns Member context if found, undefined otherwise
 */
function findMemberBySession(
	deps: AdminRouterDeps,
	projectId: string,
	sessionId: string,
): MemberContext | undefined {
	const { projectRosters } = deps;
	if (!projectRosters) {
		return undefined;
	}

	const roster = projectRosters.getRoster(projectId);
	if (!roster) {
		return undefined;
	}

	// Find member whose active session matches the provided sessionId
	const member = roster.members.find(
		(m) => m.session.activeSessionId === sessionId && m.state === 'active',
	);

	if (!member) {
		return undefined;
	}

	return {
		projectId,
		memberId: member.memberId,
	};
}

/**
 * Resolve a persona name to an agent ID within a project.
 *
 * @param agentchatRepo - Agentchat repository
 * @param projectId - Project ID (used to derive channel)
 * @param persona - Persona name to resolve
 * @returns Agent ID if found, undefined otherwise
 */
function resolvePersonaToAgentId(
	agentchatRepo: IAgentchatRepository,
	channel: string,
	persona: string,
): string | undefined {
	const agents = agentchatRepo.getAgentsByChannel(channel);

	// Find agent by persona in metadata (agentchat stores metadata as JSON string)
	const agent = agents.find((a) => {
		if (!a.metadata) return false;
		const metadata: { persona?: string } =
			typeof a.metadata === 'string' ? JSON.parse(a.metadata) : a.metadata;
		return metadata.persona === persona;
	});

	return agent?.id;
}

function resolveProjectChannel(deps: AdminRouterDeps, projectId: string): string {
	if (!deps.agentchatBridge) {
		throw new Error('Agentchat bridge not available');
	}
	return deps.agentchatBridge.resolveChannel(projectId);
}

// =============================================================================
// Route Registration
// =============================================================================

/**
 * Register admin routes for agentchat.
 *
 * Routes:
 *   POST   /projects/:projectId/agentchat/messages      - Send broadcast or DM
 *   GET    /projects/:projectId/agentchat/messages      - List messages
 *   GET    /projects/:projectId/agentchat/agents        - List agents
 *   GET    /projects/:projectId/agentchat/claims        - List claims
 *   POST   /projects/:projectId/agentchat/claims        - Create claim
 *   DELETE /projects/:projectId/agentchat/claims/:path  - Release claim
 *   POST   /projects/:projectId/agentchat/sync          - Manual sync/retry
 */
export function registerAdminAgentchatRoutes(router: Router, deps: AdminRouterDeps): void {
	// =========================================================================
	// POST /projects/:projectId/agentchat/messages
	// Send a broadcast or direct message
	// =========================================================================
	router.post('/projects/:projectId/agentchat/messages', (req, res) => {
		const { agentchatBridge, agentchatRepo } = deps;
		if (!agentchatBridge || !agentchatRepo) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = SendMessageSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { content, kind, toAgent, fromAgent, toPersona, fromPersona, triggerTurn, meta } =
			parseResult.data;

		// Validate content
		const contentError = validateMessageContent(content);
		if (contentError) {
			return res.status(400).json({ error: contentError });
		}

		// Resolve sender - persona takes precedence if both provided
		let senderId: string;
		if (fromPersona) {
			const resolved = resolvePersonaToAgentId(
				agentchatRepo,
				resolveProjectChannel(deps, projectId),
				fromPersona,
			);
			if (!resolved) {
				return res.status(400).json({ error: `Unknown persona: ${fromPersona}` });
			}
			senderId = resolved;
		} else {
			senderId = fromAgent ?? 'admin';
		}

		// Resolve recipient for DMs - persona takes precedence if both provided
		let recipientId: string | undefined;
		if (toPersona) {
			const resolved = resolvePersonaToAgentId(
				agentchatRepo,
				resolveProjectChannel(deps, projectId),
				toPersona,
			);
			if (!resolved) {
				return res.status(400).json({ error: `Unknown persona: ${toPersona}` });
			}
			recipientId = resolved;
		} else {
			recipientId = toAgent;
		}

		// Log admin action for audit trail
		log.info('admin.agentchat.message.send', {
			message: `Admin sending ${kind} message`,
			trace: { projectId },
			data: {
				kind,
				fromAgent: senderId,
				toAgent,
				contentLength: content.length,
				adminSpecifiedSender: Boolean(fromAgent),
			},
		});

		// Build member context for the sender
		const ctx: MemberContext = {
			projectId,
			memberId: senderId,
		};

		try {
			if (kind === 'dm') {
				// Direct message requires recipient (toAgent or toPersona)
				if (!recipientId) {
					return res.status(400).json({ error: 'toAgent or toPersona is required for DM' });
				}

				const result = agentchatBridge.dm(ctx, recipientId, content, {
					triggerTurn: triggerTurn ?? true,
					meta,
				});

				return res.status(201).json({
					messageId: result.message.id,
					kind: 'dm',
					fromAgent: senderId,
					toAgent: recipientId,
					deliveryCount: result.deliveryCount,
				});
			}
			// Broadcast message
			const result = agentchatBridge.broadcast(ctx, content, {
				kind: kind as 'chat' | 'status',
				triggerTurn: triggerTurn ?? false,
				meta,
			});

			return res.status(201).json({
				messageId: result.message.id,
				kind,
				fromAgent: senderId,
				deliveryCount: result.deliveryCount,
			});
		} catch (error) {
			log.error('admin.agentchat.message.send.error', {
				message: 'Failed to send agentchat message',
				trace: { projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to send message',
			});
		}
	});

	// =========================================================================
	// GET /projects/:projectId/agentchat/messages
	// List messages for a project channel
	// =========================================================================
	router.get('/projects/:projectId/agentchat/messages', (req, res) => {
		const { agentchatRepo, agentchatBridge } = deps;
		if (!agentchatRepo || !agentchatBridge) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const { limit, after, kind } = req.query as {
			limit?: string;
			after?: string;
			kind?: string;
		};

		const channel = resolveProjectChannel(deps, projectId);
		const messages = agentchatRepo.getMessages(channel, {
			limit: limit ? Number.parseInt(limit, 10) : undefined,
			after: after ? Number.parseInt(after, 10) : undefined,
		});

		// Filter by kind if specified
		const filteredMessages = kind ? messages.filter((msg) => msg.kind === kind) : messages;

		return res.json({
			messages: filteredMessages,
			channel,
			count: filteredMessages.length,
		});
	});

	// =========================================================================
	// GET /projects/:projectId/agentchat/agents
	// List agents for a project channel
	// =========================================================================
	router.get('/projects/:projectId/agentchat/agents', (req, res) => {
		const { agentchatRepo, agentchatBridge } = deps;
		if (!agentchatRepo || !agentchatBridge) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const channel = resolveProjectChannel(deps, projectId);
		const agents = agentchatRepo.getAgentsByChannel(channel);

		return res.json({
			agents,
			channel,
			count: agents.length,
			activeCount: agents.filter((a) => a.active).length,
		});
	});

	// =========================================================================
	// GET /projects/:projectId/agentchat/claims
	// List active claims for a project
	// =========================================================================
	router.get('/projects/:projectId/agentchat/claims', (req, res) => {
		const { agentchatRepo, agentchatBridge } = deps;
		if (!agentchatRepo || !agentchatBridge) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const channel = resolveProjectChannel(deps, projectId);
		const claims = agentchatRepo.getClaims(channel);

		// Filter expired claims (agentchat stores expires_at as ISO8601 string)
		const now = Date.now();
		const activeClaims = claims.filter(
			(claim) => !claim.expires_at || new Date(claim.expires_at).getTime() > now,
		);

		return res.json({
			claims: activeClaims,
			channel,
			count: activeClaims.length,
		});
	});

	// =========================================================================
	// POST /projects/:projectId/agentchat/claims
	// Create a new claim
	// =========================================================================
	router.post('/projects/:projectId/agentchat/claims', (req, res) => {
		const { agentchatBridge } = deps;
		if (!agentchatBridge) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = CreateClaimSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { path, scope, agentId, ttl, note, force } = parseResult.data;

		// Validate path
		const pathError = validateClaimPath(path);
		if (pathError) {
			return res.status(400).json({ error: pathError });
		}

		// Validate TTL if provided
		if (ttl !== undefined) {
			const ttlError = validateTtl(ttl);
			if (ttlError) {
				return res.status(400).json({ error: ttlError });
			}
		}

		// Log admin action
		log.info('admin.agentchat.claim.create', {
			message: 'Admin creating claim',
			trace: { projectId },
			data: { path, scope, agentId, ttl, force },
		});

		const ctx: MemberContext = {
			projectId,
			memberId: agentId,
		};

		const result = agentchatBridge.claim(ctx, path, scope, {
			ttl,
			note,
			force,
		});

		if (!result.success) {
			return res.status(409).json({
				error: result.error,
				existingHolder: result.existingHolder,
			});
		}

		return res.status(201).json({
			claim: result.claim,
			created: true,
		});
	});

	// =========================================================================
	// DELETE /projects/:projectId/agentchat/claims
	// Release a claim (path in query parameter)
	// =========================================================================
	router.delete('/projects/:projectId/agentchat/claims', (req, res) => {
		const { agentchatBridge, agentchatRepo } = deps;
		if (!agentchatBridge || !agentchatRepo) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const { path, agentId, force } = req.query as {
			path?: string;
			agentId?: string;
			force?: string;
		};

		if (!path) {
			return res.status(400).json({ error: 'path query parameter is required' });
		}

		const channel = resolveProjectChannel(deps, projectId);
		const existingClaim = agentchatRepo.getClaim(channel, path);
		if (!existingClaim) {
			return res.status(404).json({ error: 'Claim not found' });
		}

		// Log admin action
		log.info('admin.agentchat.claim.release', {
			message: 'Admin releasing claim',
			trace: { projectId },
			data: { path, agentId, force: force === 'true' },
		});

		// Use the claim owner's context, or force release
		const ctx: MemberContext = {
			projectId,
			memberId: agentId ?? existingClaim.agent_id,
		};

		const result = agentchatBridge.release(ctx, path, {
			force: force === 'true',
		});

		if (!result.success) {
			return res.status(400).json({ error: result.error });
		}

		return res.status(200).json({
			released: true,
			path,
		});
	});

	// =========================================================================
	// POST /projects/:projectId/agentchat/sync
	// Manual sync and retry trigger
	// =========================================================================
	router.post('/projects/:projectId/agentchat/sync', (req, res) => {
		const { agentchatBridge } = deps;
		if (!agentchatBridge) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = SyncSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		log.info('admin.agentchat.sync', {
			message: 'Admin triggering agentchat sync',
			trace: { projectId },
			data: { retryPending: parseResult.data.retryPending },
		});

		try {
			// Sync roster to agents
			const syncedCount = agentchatBridge.syncRosterToAgents(projectId);

			// Optionally retry failed deliveries
			let retriedCount = 0;
			if (parseResult.data.retryPending) {
				retriedCount = agentchatBridge.retryFailedDeliveries(projectId);
				log.info('admin.agentchat.sync.retry', {
					message: 'Reset failed deliveries for retry',
					trace: { projectId },
					data: { retriedCount },
				});
			}

			return res.json({
				synced: syncedCount,
				retried: retriedCount,
				projectId,
			});
		} catch (error) {
			log.error('admin.agentchat.sync.error', {
				message: 'Failed to sync agentchat',
				trace: { projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(500).json({
				error: error instanceof Error ? error.message : 'Sync failed',
			});
		}
	});

	// =========================================================================
	// GET /projects/:projectId/agentchat/tools
	// List available agentchat tool definitions
	// =========================================================================
	router.get('/projects/:projectId/agentchat/tools', (req, res) => {
		const { agentchatBridge } = deps;
		if (!agentchatBridge) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		return res.json({
			tools: AGENTCHAT_TOOL_DEFINITIONS,
			count: AGENTCHAT_TOOL_DEFINITIONS.length,
		});
	});

	// =========================================================================
	// POST /projects/:projectId/agentchat/tools/execute
	// Execute an agentchat tool with member context derived from session
	//
	// This is the internal tool execution endpoint per spec section 10.1.
	// The key security property: memberId is NEVER taken from the request body.
	// Instead, it is derived from the sessionId by looking up the roster member
	// whose activeSessionId matches.
	//
	// This endpoint is intended to be called by the harness when an agent
	// invokes an agentchat.* tool during their run.
	// =========================================================================
	router.post('/projects/:projectId/agentchat/tools/execute', (req, res) => {
		const { agentchatBridge, projectRosters } = deps;
		if (!agentchatBridge) {
			return res.status(503).json({ error: 'Agentchat not available' });
		}
		if (!projectRosters) {
			return res.status(503).json({ error: 'Project roster storage not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = ExecuteToolSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { sessionId, toolName, input } = parseResult.data;

		// Validate tool name
		if (!isAgentchatTool(toolName)) {
			return res.status(400).json({
				error: `Invalid tool name: ${toolName}. Must start with 'agentchat.'`,
				validTools: getAgentchatToolNames(),
			});
		}

		// CRITICAL SECURITY: Derive member context from session, not from request body
		const memberContext = findMemberBySession(deps, projectId, sessionId);
		if (!memberContext) {
			log.warn('admin.agentchat.tools.execute.unauthorized', {
				message: 'Session not associated with active roster member',
				trace: { projectId },
				data: { sessionId, toolName },
			});
			return res.status(403).json({
				error: 'Session not associated with an active roster member',
				details: 'The session must belong to an active roster member to execute agentchat tools',
			});
		}

		log.info('admin.agentchat.tools.execute', {
			message: `Executing agentchat tool: ${toolName}`,
			trace: { projectId },
			data: {
				toolName,
				memberId: memberContext.memberId,
				sessionId,
			},
		});

		try {
			// Create tool handlers and dispatch
			const handlers = createAgentchatToolHandlers({ bridge: agentchatBridge });
			const result = dispatchAgentchatTool(handlers, toolName, input, {
				memberContext,
			});

			// Return result with metadata
			return res.status(200).json({
				toolName,
				memberId: memberContext.memberId,
				projectId,
				result,
			});
		} catch (error) {
			log.error('admin.agentchat.tools.execute.error', {
				message: 'Failed to execute agentchat tool',
				trace: { projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { toolName, memberId: memberContext.memberId, sessionId },
			});
			return res.status(500).json({
				error: error instanceof Error ? error.message : 'Tool execution failed',
				toolName,
			});
		}
	});
}
