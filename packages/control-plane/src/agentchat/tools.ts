/**
 * Agentchat Tool Definitions
 *
 * This module defines the tool schemas and handlers for agentchat operations
 * that can be exposed to roster members during their runs.
 *
 * Tools:
 * - agentchat.broadcast: Send a message to all agents in the channel
 * - agentchat.dm: Send a direct message to a specific agent
 * - agentchat.claim: Create an advisory claim on a file/directory
 * - agentchat.release: Release an advisory claim
 *
 * CRITICAL SECURITY: All handlers derive fromAgent from MemberContext,
 * never from tool input. This prevents identity spoofing.
 *
 * See specs/agentchat-cp-integration.md section 10.1.
 */

import type { AgentchatBridge } from './bridge.js';
import type {
	ClaimResult,
	ClaimRow,
	CpClaimScope,
	MemberContext,
	MessageRow,
	ReleaseResult,
	SendResult,
} from './types.js';
import { validateMessageContent } from './validation.js';

// =============================================================================
// Tool Input Types
// =============================================================================

/**
 * Input for agentchat.broadcast tool.
 */
export interface BroadcastToolInput {
	/** Message content (required, non-empty, max 50KB) */
	content: string;
	/** Message kind (default: 'chat') */
	kind?: 'chat' | 'status';
	/** Whether to trigger recipient turns (default: false for broadcasts) */
	triggerTurn?: boolean;
	/** Optional metadata */
	meta?: Record<string, unknown>;
}

/**
 * Input for agentchat.dm tool.
 */
export interface DmToolInput {
	/** Recipient member ID (required) */
	toMemberId: string;
	/** Message content (required, non-empty, max 50KB) */
	content: string;
	/** Whether to trigger recipient turn (default: true for DMs) */
	triggerTurn?: boolean;
	/** Optional metadata */
	meta?: Record<string, unknown>;
}

/**
 * Input for agentchat.claim tool.
 */
export interface ClaimToolInput {
	/** Path to claim (relative, no traversal) */
	path: string;
	/** Scope of the claim */
	scope: 'file' | 'directory';
	/** TTL in seconds (optional) */
	ttl?: number;
	/** Optional note describing the claim purpose */
	note?: string;
	/** Force claim even if already claimed by another agent */
	force?: boolean;
}

/**
 * Input for agentchat.release tool.
 */
export interface ReleaseToolInput {
	/** Path to release */
	path: string;
	/** Force release even if claimed by another agent */
	force?: boolean;
}

// =============================================================================
// Tool Result Types
// =============================================================================

/**
 * Result of agentchat.broadcast tool.
 */
export interface BroadcastToolResult {
	success: true;
	messageId: number;
	deliveryCount: number;
}

/**
 * Result of agentchat.dm tool.
 */
export interface DmToolResult {
	success: true;
	messageId: number;
}

/**
 * Result of agentchat.claim tool.
 */
export interface ClaimToolResult {
	success: boolean;
	claim?: {
		path: string;
		scope: CpClaimScope;
		note?: string | null;
		expiresAt?: string | null;
	};
	error?: string;
	existingHolder?: string;
}

/**
 * Result of agentchat.release tool.
 */
export interface ReleaseToolResult {
	success: boolean;
	error?: string;
}

/**
 * Error result for tool validation failures.
 */
export interface ToolErrorResult {
	success: false;
	error: string;
}

// =============================================================================
// Tool Schemas (JSON Schema for LLM)
// =============================================================================

/**
 * JSON Schema for agentchat.broadcast tool input.
 */
export const BROADCAST_TOOL_SCHEMA = {
	type: 'object',
	properties: {
		content: {
			type: 'string',
			description: 'The message content to broadcast to all agents in the channel',
			minLength: 1,
			maxLength: 51200, // 50KB
		},
		kind: {
			type: 'string',
			enum: ['chat', 'status'],
			default: 'chat',
			description: 'The kind of message (chat for normal messages, status for status updates)',
		},
		triggerTurn: {
			type: 'boolean',
			default: false,
			description: 'Whether to trigger recipient turns (usually false for broadcasts)',
		},
		meta: {
			type: 'object',
			description: 'Optional metadata to include with the message',
			additionalProperties: true,
		},
	},
	required: ['content'],
	additionalProperties: false,
} as const;

/**
 * JSON Schema for agentchat.dm tool input.
 */
export const DM_TOOL_SCHEMA = {
	type: 'object',
	properties: {
		toMemberId: {
			type: 'string',
			description: 'The member ID of the recipient',
		},
		content: {
			type: 'string',
			description: 'The message content to send',
			minLength: 1,
			maxLength: 51200, // 50KB
		},
		triggerTurn: {
			type: 'boolean',
			default: true,
			description: 'Whether to trigger a turn for the recipient (usually true for DMs)',
		},
		meta: {
			type: 'object',
			description: 'Optional metadata to include with the message',
			additionalProperties: true,
		},
	},
	required: ['toMemberId', 'content'],
	additionalProperties: false,
} as const;

/**
 * JSON Schema for agentchat.claim tool input.
 */
export const CLAIM_TOOL_SCHEMA = {
	type: 'object',
	properties: {
		path: {
			type: 'string',
			description:
				'The relative path to claim (e.g., "src/utils.ts" or "src/components/"). Must be relative, no ".." traversal allowed.',
		},
		scope: {
			type: 'string',
			enum: ['file', 'directory'],
			description: 'Whether this is a file or directory claim',
		},
		ttl: {
			type: 'number',
			description: 'Time-to-live in seconds. The claim will automatically expire after this time.',
			minimum: 1,
		},
		note: {
			type: 'string',
			description: 'Optional note explaining why you are claiming this path',
		},
		force: {
			type: 'boolean',
			default: false,
			description: 'Force claim even if already claimed by another agent (use with caution)',
		},
	},
	required: ['path', 'scope'],
	additionalProperties: false,
} as const;

/**
 * JSON Schema for agentchat.release tool input.
 */
export const RELEASE_TOOL_SCHEMA = {
	type: 'object',
	properties: {
		path: {
			type: 'string',
			description: 'The path to release',
		},
		force: {
			type: 'boolean',
			default: false,
			description: 'Force release even if claimed by another agent (use with caution)',
		},
	},
	required: ['path'],
	additionalProperties: false,
} as const;

// =============================================================================
// Tool Definitions (for registration)
// =============================================================================

/**
 * Tool definition with name, description, and schema.
 */
export interface AgentchatToolDefinition {
	name: string;
	description: string;
	schema: Record<string, unknown>;
}

/**
 * All agentchat tool definitions.
 */
export const AGENTCHAT_TOOL_DEFINITIONS: AgentchatToolDefinition[] = [
	{
		name: 'agentchat.broadcast',
		description:
			'Send a broadcast message to all other agents in the project channel. Use for announcements, status updates, or general communication. Broadcasts do not trigger recipient turns by default.',
		schema: BROADCAST_TOOL_SCHEMA,
	},
	{
		name: 'agentchat.dm',
		description:
			'Send a direct message to a specific agent. Use for private communication or when you need a specific agent to respond. DMs trigger recipient turns by default.',
		schema: DM_TOOL_SCHEMA,
	},
	{
		name: 'agentchat.claim',
		description:
			'Create an advisory claim on a file or directory. Claims signal your intent to work on a path and help coordinate with other agents. Other agents can see your claims and avoid conflicting work.',
		schema: CLAIM_TOOL_SCHEMA,
	},
	{
		name: 'agentchat.release',
		description:
			'Release an advisory claim on a file or directory. Call this when you are done working on a path to allow other agents to claim it.',
		schema: RELEASE_TOOL_SCHEMA,
	},
];

// =============================================================================
// Tool Handler Dependencies
// =============================================================================

/**
 * Dependencies for agentchat tool handlers.
 */
export interface AgentchatToolHandlerDeps {
	/** The agentchat bridge for executing operations */
	bridge: AgentchatBridge;
}

// =============================================================================
// Tool Execution Context
// =============================================================================

/**
 * Context for tool execution, including authenticated member identity.
 *
 * CRITICAL: MemberContext MUST be derived from the authenticated run context,
 * never from tool input or request body.
 */
export interface ToolExecutionContext {
	/** Authenticated member context (derived from run, not from input) */
	memberContext: MemberContext;
}

// =============================================================================
// Tool Handlers
// =============================================================================

/**
 * Handler function type for agentchat tools.
 */
export type AgentchatToolHandler<TInput, TResult> = (
	input: TInput,
	ctx: ToolExecutionContext,
) => TResult | ToolErrorResult;

/**
 * Create agentchat tool handlers with injected dependencies.
 *
 * Usage:
 * ```typescript
 * const handlers = createAgentchatToolHandlers({ bridge });
 *
 * // Execute a tool with authenticated context
 * const result = handlers.broadcast(
 *   { content: 'Hello everyone!' },
 *   { memberContext: derivedFromRun }
 * );
 * ```
 */
export function createAgentchatToolHandlers(deps: AgentchatToolHandlerDeps): AgentchatToolHandlers {
	const { bridge } = deps;

	return {
		/**
		 * Handle agentchat.broadcast tool call.
		 */
		broadcast(
			input: BroadcastToolInput,
			ctx: ToolExecutionContext,
		): BroadcastToolResult | ToolErrorResult {
			// Validate content
			const contentError = validateMessageContent(input.content);
			if (contentError) {
				return { success: false, error: contentError };
			}

			// Execute via bridge - fromAgent derived from ctx.memberContext.memberId
			const result = bridge.broadcast(ctx.memberContext, input.content, {
				kind: input.kind ?? 'chat',
				triggerTurn: input.triggerTurn ?? false,
				meta: input.meta,
			});

			return {
				success: true,
				messageId: result.message.id,
				deliveryCount: result.deliveryCount,
			};
		},

		/**
		 * Handle agentchat.dm tool call.
		 */
		dm(input: DmToolInput, ctx: ToolExecutionContext): DmToolResult | ToolErrorResult {
			// Validate content
			const contentError = validateMessageContent(input.content);
			if (contentError) {
				return { success: false, error: contentError };
			}

			// Validate toMemberId
			if (!input.toMemberId || input.toMemberId.trim() === '') {
				return { success: false, error: 'toMemberId is required' };
			}

			try {
				// Execute via bridge - fromAgent derived from ctx.memberContext.memberId
				const result = bridge.dm(ctx.memberContext, input.toMemberId, input.content, {
					triggerTurn: input.triggerTurn ?? true,
					meta: input.meta,
				});

				return {
					success: true,
					messageId: result.message.id,
				};
			} catch (error) {
				// Handle recipient not found
				if (error instanceof Error && error.message.includes('not found')) {
					return { success: false, error: error.message };
				}
				throw error;
			}
		},

		/**
		 * Handle agentchat.claim tool call.
		 */
		claim(input: ClaimToolInput, ctx: ToolExecutionContext): ClaimToolResult {
			// Validate path
			if (!input.path || input.path.trim() === '') {
				return { success: false, error: 'path is required' };
			}

			// Validate scope
			if (input.scope !== 'file' && input.scope !== 'directory') {
				return { success: false, error: 'scope must be "file" or "directory"' };
			}

			// Execute via bridge
			const result = bridge.claim(ctx.memberContext, input.path, input.scope as CpClaimScope, {
				ttl: input.ttl,
				note: input.note,
				force: input.force ?? false,
			});

			if (!result.success) {
				return {
					success: false,
					error: result.error,
					existingHolder: result.existingHolder,
				};
			}

			return {
				success: true,
				claim: result.claim
					? {
							path: result.claim.path,
							scope: result.claim.scope === 'dir' ? 'directory' : result.claim.scope,
							note: result.claim.note,
							expiresAt: result.claim.expires_at,
						}
					: undefined,
			};
		},

		/**
		 * Handle agentchat.release tool call.
		 */
		release(input: ReleaseToolInput, ctx: ToolExecutionContext): ReleaseToolResult {
			// Validate path
			if (!input.path || input.path.trim() === '') {
				return { success: false, error: 'path is required' };
			}

			// Execute via bridge
			const result = bridge.release(ctx.memberContext, input.path, {
				force: input.force ?? false,
			});

			return {
				success: result.success,
				error: result.error,
			};
		},
	};
}

/**
 * Collection of all agentchat tool handlers.
 */
export interface AgentchatToolHandlers {
	broadcast: AgentchatToolHandler<BroadcastToolInput, BroadcastToolResult | ToolErrorResult>;
	dm: AgentchatToolHandler<DmToolInput, DmToolResult | ToolErrorResult>;
	claim: AgentchatToolHandler<ClaimToolInput, ClaimToolResult>;
	release: AgentchatToolHandler<ReleaseToolInput, ReleaseToolResult>;
}

// =============================================================================
// Tool Dispatch
// =============================================================================

/**
 * Result type for dispatchAgentchatTool.
 */
export type AgentchatToolDispatchResult =
	| BroadcastToolResult
	| DmToolResult
	| ClaimToolResult
	| ReleaseToolResult
	| ToolErrorResult;

/**
 * Dispatch a tool call to the appropriate handler.
 *
 * @param handlers - Tool handlers created via createAgentchatToolHandlers
 * @param toolName - Full tool name (e.g., "agentchat.broadcast")
 * @param input - Tool input object
 * @param ctx - Execution context with authenticated MemberContext
 * @returns Tool result
 */
export function dispatchAgentchatTool(
	handlers: AgentchatToolHandlers,
	toolName: string,
	input: unknown,
	ctx: ToolExecutionContext,
): AgentchatToolDispatchResult {
	switch (toolName) {
		case 'agentchat.broadcast':
			return handlers.broadcast(input as BroadcastToolInput, ctx);
		case 'agentchat.dm':
			return handlers.dm(input as DmToolInput, ctx);
		case 'agentchat.claim':
			return handlers.claim(input as ClaimToolInput, ctx);
		case 'agentchat.release':
			return handlers.release(input as ReleaseToolInput, ctx);
		default:
			return { success: false, error: `Unknown agentchat tool: ${toolName}` };
	}
}

/**
 * Check if a tool name is an agentchat tool.
 */
export function isAgentchatTool(toolName: string): boolean {
	return toolName.startsWith('agentchat.');
}

/**
 * Get the list of agentchat tool names.
 */
export function getAgentchatToolNames(): string[] {
	return AGENTCHAT_TOOL_DEFINITIONS.map((def) => def.name);
}
