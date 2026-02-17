/**
 * Tests for agentchat tools.
 *
 * Why: The agentchat tools provide the interface for roster members to
 * communicate via broadcast/DM and manage file claims. Tests verify:
 * - Tool schema definitions
 * - Tool handler execution
 * - Content validation
 * - MemberContext is properly passed to bridge operations
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AgentchatBridge } from './bridge.js';
import {
	AGENTCHAT_TOOL_DEFINITIONS,
	BROADCAST_TOOL_SCHEMA,
	type BroadcastToolInput,
	CLAIM_TOOL_SCHEMA,
	type ClaimToolInput,
	DM_TOOL_SCHEMA,
	type DmToolInput,
	RELEASE_TOOL_SCHEMA,
	type ReleaseToolInput,
	type ToolExecutionContext,
	createAgentchatToolHandlers,
	dispatchAgentchatTool,
	getAgentchatToolNames,
	isAgentchatTool,
} from './tools.js';
import type { ClaimResult, MemberContext, ReleaseResult, SendResult } from './types.js';

/**
 * Create a mock AgentchatBridge for testing.
 */
function createMockBridge(): AgentchatBridge & {
	lastBroadcast?: { ctx: MemberContext; content: string; opts: unknown };
	lastDm?: { ctx: MemberContext; to: string; content: string; opts: unknown };
	lastClaim?: { ctx: MemberContext; path: string; scope: string; opts: unknown };
	lastRelease?: { ctx: MemberContext; path: string; opts: unknown };
} {
	let messageIdCounter = 1;
	let claimIdCounter = 1;

	const mock = {
		lastBroadcast: undefined as { ctx: MemberContext; content: string; opts: unknown } | undefined,
		lastDm: undefined as
			| { ctx: MemberContext; to: string; content: string; opts: unknown }
			| undefined,
		lastClaim: undefined as
			| { ctx: MemberContext; path: string; scope: string; opts: unknown }
			| undefined,
		lastRelease: undefined as { ctx: MemberContext; path: string; opts: unknown } | undefined,

		broadcast(ctx: MemberContext, content: string, opts?: unknown): SendResult {
			mock.lastBroadcast = { ctx, content, opts };
			return {
				message: {
					id: messageIdCounter++,
					channel: ctx.projectId,
					kind: 'chat',
					from_agent: ctx.memberId,
					to_agent: null,
					thread_id: null,
					content,
					meta: null,
					timestamp: new Date().toISOString(),
				},
				deliveryCount: 3,
			};
		},

		dm(ctx: MemberContext, toMemberId: string, content: string, opts?: unknown): SendResult {
			mock.lastDm = { ctx, to: toMemberId, content, opts };

			// Simulate recipient not found
			if (toMemberId === 'non-existent') {
				throw new Error('Recipient agent not found: non-existent');
			}

			return {
				message: {
					id: messageIdCounter++,
					channel: ctx.projectId,
					kind: 'dm',
					from_agent: ctx.memberId,
					to_agent: toMemberId,
					thread_id: null,
					content,
					meta: null,
					timestamp: new Date().toISOString(),
				},
				deliveryCount: 1,
			};
		},

		claim(ctx: MemberContext, path: string, scope: string, opts?: unknown): ClaimResult {
			mock.lastClaim = { ctx, path, scope, opts };
			claimIdCounter++;

			// Simulate path already claimed
			if (path === 'already-claimed.ts') {
				return {
					success: false,
					error: 'Path already claimed by another agent',
					existingHolder: 'other-member',
				};
			}

			return {
				success: true,
				claim: {
					channel: ctx.projectId,
					agent_id: ctx.memberId,
					path,
					scope: (scope === 'directory' ? 'dir' : scope) as 'file' | 'dir',
					note: (opts as { note?: string })?.note ?? null,
					expires_at: null,
					claimed_at: new Date().toISOString(),
				},
			};
		},

		release(ctx: MemberContext, path: string, opts?: unknown): ReleaseResult {
			mock.lastRelease = { ctx, path, opts };

			// Simulate no claim exists
			if (path === 'not-claimed.ts') {
				return {
					success: false,
					error: 'No claim exists on this path',
				};
			}

			return { success: true };
		},
	};

	return mock as unknown as AgentchatBridge & typeof mock;
}

/**
 * Create a test execution context.
 */
function createTestContext(overrides: Partial<MemberContext> = {}): ToolExecutionContext {
	return {
		memberContext: {
			memberId: 'test-member-001',
			projectId: 'test-project',
			roleName: 'implementer',
			...overrides,
		},
	};
}

describe('agentchat/tools', () => {
	// =========================================================================
	// Tool Definitions
	// =========================================================================

	describe('AGENTCHAT_TOOL_DEFINITIONS', () => {
		test('contains all four tools', () => {
			assert.equal(AGENTCHAT_TOOL_DEFINITIONS.length, 4);

			const names = AGENTCHAT_TOOL_DEFINITIONS.map((d) => d.name);
			assert.ok(names.includes('agentchat.broadcast'));
			assert.ok(names.includes('agentchat.dm'));
			assert.ok(names.includes('agentchat.claim'));
			assert.ok(names.includes('agentchat.release'));
		});

		test('each definition has name, description, and schema', () => {
			for (const def of AGENTCHAT_TOOL_DEFINITIONS) {
				assert.ok(def.name, 'name is required');
				assert.ok(def.description, 'description is required');
				assert.ok(def.schema, 'schema is required');
				assert.ok(typeof def.description === 'string');
				assert.ok(def.description.length > 10, 'description should be meaningful');
			}
		});
	});

	describe('Tool Schemas', () => {
		test('BROADCAST_TOOL_SCHEMA has correct structure', () => {
			assert.equal(BROADCAST_TOOL_SCHEMA.type, 'object');
			assert.ok(BROADCAST_TOOL_SCHEMA.properties.content);
			assert.ok(BROADCAST_TOOL_SCHEMA.properties.kind);
			assert.ok(BROADCAST_TOOL_SCHEMA.properties.triggerTurn);
			assert.ok(BROADCAST_TOOL_SCHEMA.properties.meta);
			assert.deepEqual(BROADCAST_TOOL_SCHEMA.required, ['content']);
		});

		test('DM_TOOL_SCHEMA has correct structure', () => {
			assert.equal(DM_TOOL_SCHEMA.type, 'object');
			assert.ok(DM_TOOL_SCHEMA.properties.toMemberId);
			assert.ok(DM_TOOL_SCHEMA.properties.content);
			assert.ok(DM_TOOL_SCHEMA.properties.triggerTurn);
			assert.ok(DM_TOOL_SCHEMA.properties.meta);
			assert.deepEqual(DM_TOOL_SCHEMA.required, ['toMemberId', 'content']);
		});

		test('CLAIM_TOOL_SCHEMA has correct structure', () => {
			assert.equal(CLAIM_TOOL_SCHEMA.type, 'object');
			assert.ok(CLAIM_TOOL_SCHEMA.properties.path);
			assert.ok(CLAIM_TOOL_SCHEMA.properties.scope);
			assert.ok(CLAIM_TOOL_SCHEMA.properties.ttl);
			assert.ok(CLAIM_TOOL_SCHEMA.properties.note);
			assert.ok(CLAIM_TOOL_SCHEMA.properties.force);
			assert.deepEqual(CLAIM_TOOL_SCHEMA.required, ['path', 'scope']);
		});

		test('RELEASE_TOOL_SCHEMA has correct structure', () => {
			assert.equal(RELEASE_TOOL_SCHEMA.type, 'object');
			assert.ok(RELEASE_TOOL_SCHEMA.properties.path);
			assert.ok(RELEASE_TOOL_SCHEMA.properties.force);
			assert.deepEqual(RELEASE_TOOL_SCHEMA.required, ['path']);
		});
	});

	// =========================================================================
	// Utility Functions
	// =========================================================================

	describe('isAgentchatTool', () => {
		test('returns true for agentchat tools', () => {
			assert.equal(isAgentchatTool('agentchat.broadcast'), true);
			assert.equal(isAgentchatTool('agentchat.dm'), true);
			assert.equal(isAgentchatTool('agentchat.claim'), true);
			assert.equal(isAgentchatTool('agentchat.release'), true);
		});

		test('returns false for non-agentchat tools', () => {
			assert.equal(isAgentchatTool('Bash'), false);
			assert.equal(isAgentchatTool('Read'), false);
			assert.equal(isAgentchatTool('Write'), false);
			assert.equal(isAgentchatTool('agent.chat'), false); // Wrong prefix
		});
	});

	describe('getAgentchatToolNames', () => {
		test('returns all tool names', () => {
			const names = getAgentchatToolNames();
			assert.equal(names.length, 4);
			assert.ok(names.includes('agentchat.broadcast'));
			assert.ok(names.includes('agentchat.dm'));
			assert.ok(names.includes('agentchat.claim'));
			assert.ok(names.includes('agentchat.release'));
		});
	});

	// =========================================================================
	// Broadcast Handler
	// =========================================================================

	describe('broadcast handler', () => {
		test('creates broadcast message successfully', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: BroadcastToolInput = { content: 'Hello everyone!' };
			const result = handlers.broadcast(input, ctx);

			assert.equal(result.success, true);
			if (result.success) {
				assert.ok(result.messageId);
				assert.equal(result.deliveryCount, 3);
			}

			// Verify bridge was called with correct context
			assert.ok(mockBridge.lastBroadcast);
			assert.equal(mockBridge.lastBroadcast.ctx.memberId, 'test-member-001');
			assert.equal(mockBridge.lastBroadcast.content, 'Hello everyone!');
		});

		test('passes kind option to bridge', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: BroadcastToolInput = { content: 'Status update', kind: 'status' };
			handlers.broadcast(input, ctx);

			assert.ok(mockBridge.lastBroadcast);
			assert.deepEqual((mockBridge.lastBroadcast.opts as { kind: string }).kind, 'status');
		});

		test('passes triggerTurn option to bridge', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: BroadcastToolInput = { content: 'Trigger test', triggerTurn: true };
			handlers.broadcast(input, ctx);

			assert.ok(mockBridge.lastBroadcast);
			assert.equal((mockBridge.lastBroadcast.opts as { triggerTurn: boolean }).triggerTurn, true);
		});

		test('passes metadata to bridge', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: BroadcastToolInput = {
				content: 'With meta',
				meta: { source: 'test', priority: 1 },
			};
			handlers.broadcast(input, ctx);

			assert.ok(mockBridge.lastBroadcast);
			assert.deepEqual((mockBridge.lastBroadcast.opts as { meta: Record<string, unknown> }).meta, {
				source: 'test',
				priority: 1,
			});
		});

		test('rejects empty content', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: BroadcastToolInput = { content: '' };
			const result = handlers.broadcast(input, ctx);

			assert.equal(result.success, false);
			if (!result.success) {
				assert.ok(result.error.includes('empty'));
			}
		});

		test('rejects whitespace-only content', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: BroadcastToolInput = { content: '   \n\t  ' };
			const result = handlers.broadcast(input, ctx);

			assert.equal(result.success, false);
			if (!result.success) {
				assert.ok(result.error.includes('whitespace'));
			}
		});
	});

	// =========================================================================
	// DM Handler
	// =========================================================================

	describe('dm handler', () => {
		test('creates DM successfully', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: DmToolInput = { toMemberId: 'recipient-001', content: 'Private message' };
			const result = handlers.dm(input, ctx);

			assert.equal(result.success, true);
			if (result.success) {
				assert.ok(result.messageId);
			}

			// Verify bridge was called correctly
			assert.ok(mockBridge.lastDm);
			assert.equal(mockBridge.lastDm.ctx.memberId, 'test-member-001');
			assert.equal(mockBridge.lastDm.to, 'recipient-001');
			assert.equal(mockBridge.lastDm.content, 'Private message');
		});

		test('defaults triggerTurn to true for DMs', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: DmToolInput = { toMemberId: 'recipient-001', content: 'Test' };
			handlers.dm(input, ctx);

			assert.ok(mockBridge.lastDm);
			assert.equal((mockBridge.lastDm.opts as { triggerTurn: boolean }).triggerTurn, true);
		});

		test('allows overriding triggerTurn to false', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: DmToolInput = {
				toMemberId: 'recipient-001',
				content: 'Test',
				triggerTurn: false,
			};
			handlers.dm(input, ctx);

			assert.ok(mockBridge.lastDm);
			assert.equal((mockBridge.lastDm.opts as { triggerTurn: boolean }).triggerTurn, false);
		});

		test('handles recipient not found', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: DmToolInput = { toMemberId: 'non-existent', content: 'Test' };
			const result = handlers.dm(input, ctx);

			assert.equal(result.success, false);
			if (!result.success) {
				assert.ok(result.error.includes('not found'));
			}
		});

		test('rejects empty toMemberId', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: DmToolInput = { toMemberId: '', content: 'Test' };
			const result = handlers.dm(input, ctx);

			assert.equal(result.success, false);
			if (!result.success) {
				assert.ok(result.error.includes('toMemberId'));
			}
		});

		test('rejects empty content', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: DmToolInput = { toMemberId: 'recipient-001', content: '' };
			const result = handlers.dm(input, ctx);

			assert.equal(result.success, false);
			if (!result.success) {
				assert.ok(result.error.includes('empty'));
			}
		});
	});

	// =========================================================================
	// Claim Handler
	// =========================================================================

	describe('claim handler', () => {
		test('creates claim successfully', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ClaimToolInput = { path: 'src/utils.ts', scope: 'file' };
			const result = handlers.claim(input, ctx);

			assert.equal(result.success, true);
			assert.ok(result.claim);
			assert.equal(result.claim.path, 'src/utils.ts');
			assert.equal(result.claim.scope, 'file');

			// Verify bridge was called correctly
			assert.ok(mockBridge.lastClaim);
			assert.equal(mockBridge.lastClaim.ctx.memberId, 'test-member-001');
			assert.equal(mockBridge.lastClaim.path, 'src/utils.ts');
			assert.equal(mockBridge.lastClaim.scope, 'file');
		});

		test('creates directory claim', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ClaimToolInput = { path: 'src/components/', scope: 'directory' };
			const result = handlers.claim(input, ctx);

			assert.equal(result.success, true);
			assert.ok(result.claim);
			assert.equal(result.claim.scope, 'directory');
		});

		test('passes note option to bridge', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ClaimToolInput = {
				path: 'src/utils.ts',
				scope: 'file',
				note: 'Refactoring',
			};
			handlers.claim(input, ctx);

			assert.ok(mockBridge.lastClaim);
			assert.equal((mockBridge.lastClaim.opts as { note: string }).note, 'Refactoring');
		});

		test('passes ttl option to bridge', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ClaimToolInput = {
				path: 'src/utils.ts',
				scope: 'file',
				ttl: 3600,
			};
			handlers.claim(input, ctx);

			assert.ok(mockBridge.lastClaim);
			assert.equal((mockBridge.lastClaim.opts as { ttl: number }).ttl, 3600);
		});

		test('passes force option to bridge', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ClaimToolInput = {
				path: 'src/utils.ts',
				scope: 'file',
				force: true,
			};
			handlers.claim(input, ctx);

			assert.ok(mockBridge.lastClaim);
			assert.equal((mockBridge.lastClaim.opts as { force: boolean }).force, true);
		});

		test('handles path already claimed', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ClaimToolInput = { path: 'already-claimed.ts', scope: 'file' };
			const result = handlers.claim(input, ctx);

			assert.equal(result.success, false);
			assert.ok(result.error?.includes('claimed'));
			// ClaimToolResult has existingHolder when claim fails due to existing claim
			if (!result.success && 'existingHolder' in result) {
				assert.equal(result.existingHolder, 'other-member');
			}
		});

		test('rejects empty path', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ClaimToolInput = { path: '', scope: 'file' };
			const result = handlers.claim(input, ctx);

			assert.equal(result.success, false);
			assert.ok(result.error?.includes('required'));
		});

		test('rejects invalid scope', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input = { path: 'src/utils.ts', scope: 'folder' } as unknown as ClaimToolInput;
			const result = handlers.claim(input, ctx);

			assert.equal(result.success, false);
			assert.ok(result.error?.includes('scope'));
		});
	});

	// =========================================================================
	// Release Handler
	// =========================================================================

	describe('release handler', () => {
		test('releases claim successfully', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ReleaseToolInput = { path: 'src/utils.ts' };
			const result = handlers.release(input, ctx);

			assert.equal(result.success, true);

			// Verify bridge was called correctly
			assert.ok(mockBridge.lastRelease);
			assert.equal(mockBridge.lastRelease.ctx.memberId, 'test-member-001');
			assert.equal(mockBridge.lastRelease.path, 'src/utils.ts');
		});

		test('passes force option to bridge', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ReleaseToolInput = { path: 'src/utils.ts', force: true };
			handlers.release(input, ctx);

			assert.ok(mockBridge.lastRelease);
			assert.equal((mockBridge.lastRelease.opts as { force: boolean }).force, true);
		});

		test('handles no claim exists', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ReleaseToolInput = { path: 'not-claimed.ts' };
			const result = handlers.release(input, ctx);

			assert.equal(result.success, false);
			assert.ok(result.error?.includes('No claim'));
		});

		test('rejects empty path', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const input: ReleaseToolInput = { path: '' };
			const result = handlers.release(input, ctx);

			assert.equal(result.success, false);
			assert.ok(result.error?.includes('required'));
		});
	});

	// =========================================================================
	// Dispatch
	// =========================================================================

	describe('dispatchAgentchatTool', () => {
		test('dispatches broadcast tool', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const result = dispatchAgentchatTool(
				handlers,
				'agentchat.broadcast',
				{ content: 'Hello' },
				ctx,
			);

			assert.equal(result.success, true);
			assert.ok(mockBridge.lastBroadcast);
		});

		test('dispatches dm tool', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const result = dispatchAgentchatTool(
				handlers,
				'agentchat.dm',
				{ toMemberId: 'recipient', content: 'Hello' },
				ctx,
			);

			assert.equal(result.success, true);
			assert.ok(mockBridge.lastDm);
		});

		test('dispatches claim tool', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const result = dispatchAgentchatTool(
				handlers,
				'agentchat.claim',
				{ path: 'src/test.ts', scope: 'file' },
				ctx,
			);

			assert.equal(result.success, true);
			assert.ok(mockBridge.lastClaim);
		});

		test('dispatches release tool', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const result = dispatchAgentchatTool(
				handlers,
				'agentchat.release',
				{ path: 'src/test.ts' },
				ctx,
			);

			assert.equal(result.success, true);
			assert.ok(mockBridge.lastRelease);
		});

		test('returns error for unknown tool', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext();

			const result = dispatchAgentchatTool(handlers, 'agentchat.unknown', {}, ctx);

			assert.equal(result.success, false);
			if (!result.success && 'error' in result && result.error) {
				assert.ok(result.error.includes('Unknown'));
			}
		});
	});

	// =========================================================================
	// Security
	// =========================================================================

	describe('security', () => {
		test('MemberContext is passed to all bridge operations', () => {
			const mockBridge = createMockBridge();
			const handlers = createAgentchatToolHandlers({ bridge: mockBridge });
			const ctx = createTestContext({
				memberId: 'authenticated-member',
				projectId: 'secure-project',
				roleName: 'coordinator',
			});

			// Broadcast
			handlers.broadcast({ content: 'Test' }, ctx);
			assert.equal(mockBridge.lastBroadcast?.ctx.memberId, 'authenticated-member');
			assert.equal(mockBridge.lastBroadcast?.ctx.projectId, 'secure-project');
			assert.equal(mockBridge.lastBroadcast?.ctx.roleName, 'coordinator');

			// DM
			handlers.dm({ toMemberId: 'recipient', content: 'Test' }, ctx);
			assert.equal(mockBridge.lastDm?.ctx.memberId, 'authenticated-member');

			// Claim
			handlers.claim({ path: 'test.ts', scope: 'file' }, ctx);
			assert.equal(mockBridge.lastClaim?.ctx.memberId, 'authenticated-member');

			// Release
			handlers.release({ path: 'test.ts' }, ctx);
			assert.equal(mockBridge.lastRelease?.ctx.memberId, 'authenticated-member');
		});
	});
});
