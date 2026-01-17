import { z } from 'zod';
import { taskKindSchema, taskStateSchema } from './wrkq.js';

export const SpaceCodeBaseSchema = z.object({
	codeId: z.string(),
	name: z.string(),
	contentHash: z.string(),
	enabled: z.boolean(),
	priority: z.number(),
	createdAt: z.number(),
	createdBy: z.string(),
	updatedAt: z.number(),
	updatedBy: z.string(),
});

export const SpaceSkillFrontmatterSchema = z.object({
	license: z.string().optional(),
	compatibility: z.string().optional(),
	metadata: z.record(z.string(), z.string()).optional(),
	allowedTools: z.array(z.string()).optional(),
});

export const SpaceSkillResourceSchema = z.object({
	path: z.string(),
	contentHash: z.string(),
	sizeBytes: z.number(),
	mimeType: z.string().optional(),
	lastUpdatedAt: z.number(),
});

export const SpaceSkillCodeSchema = SpaceCodeBaseSchema.extend({
	kind: z.literal('skill'),
	description: z.string(),
	markdown: z.string(),
	skillId: z.string().optional(),
	frontmatter: SpaceSkillFrontmatterSchema.optional(),
	resources: z.array(SpaceSkillResourceSchema).optional(),
});

export const SpaceHookCodeSchema = SpaceCodeBaseSchema.extend({
	kind: z.literal('hook'),
	events: z.array(z.string()),
	typescript: z.string(),
	hookId: z.string().optional(),
});

export const SpaceToolCodeSchema = SpaceCodeBaseSchema.extend({
	kind: z.literal('tool'),
	description: z.string(),
	schema: z.record(z.string(), z.unknown()),
	typescript: z.string(),
	toolId: z.string().optional(),
});

export const SpaceCodeSchema = z.discriminatedUnion('kind', [
	SpaceSkillCodeSchema,
	SpaceHookCodeSchema,
	SpaceToolCodeSchema,
]);

export const SpaceCodeCreateSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('skill'),
		name: z.string(),
		description: z.string(),
		markdown: z.string(),
		skillId: z.string().optional(),
		enabled: z.boolean().optional(),
		priority: z.number().optional(),
		actor: z.string().optional(),
	}),
	z.object({
		kind: z.literal('hook'),
		name: z.string(),
		events: z.array(z.string()),
		typescript: z.string(),
		hookId: z.string().optional(),
		enabled: z.boolean().optional(),
		priority: z.number().optional(),
		actor: z.string().optional(),
	}),
	z.object({
		kind: z.literal('tool'),
		name: z.string(),
		description: z.string(),
		schema: z.record(z.string(), z.unknown()),
		typescript: z.string(),
		toolId: z.string().optional(),
		enabled: z.boolean().optional(),
		priority: z.number().optional(),
		actor: z.string().optional(),
	}),
]);

export const SpaceCodeUpdateSchema = z.object({
	name: z.string().optional(),
	description: z.string().optional(),
	markdown: z.string().optional(),
	events: z.array(z.string()).optional(),
	typescript: z.string().optional(),
	schema: z.record(z.string(), z.unknown()).optional(),
	skillId: z.string().optional(),
	hookId: z.string().optional(),
	toolId: z.string().optional(),
	enabled: z.boolean().optional(),
	priority: z.number().optional(),
	actor: z.string().optional(),
});

export const PromptPatchSchema = z.object({
	type: z.enum(['append', 'prepend', 'replace', 'section-replace', 'regex']),
	target: z
		.enum(['basePrompt', 'contextFiles', 'skills', 'composedPrompt', 'userPrompt'])
		.optional(),
	content: z.string().optional(),
	pattern: z.string().optional(),
	replacement: z.string().optional(),
	section: z.string().optional(),
	scope: z.enum(['run', 'session']),
	ttl: z.number().optional(),
	reason: z.string(),
	actor: z.string(),
	userPrompt: z.string().optional(),
});

export const InjectionCreateSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('skill'),
		name: z.string(),
		description: z.string(),
		markdown: z.string(),
		scope: z.enum(['run', 'session']),
		ttl: z.number().optional(),
		reason: z.string(),
		actor: z.string(),
	}),
	z.object({
		kind: z.literal('hook'),
		name: z.string(),
		events: z.array(z.string()),
		typescript: z.string(),
		scope: z.enum(['run', 'session']),
		ttl: z.number().optional(),
		reason: z.string(),
		actor: z.string(),
	}),
	z.object({
		kind: z.literal('tool'),
		name: z.string(),
		description: z.string(),
		schema: z.record(z.string(), z.unknown()),
		typescript: z.string(),
		scope: z.enum(['run', 'session']),
		ttl: z.number().optional(),
		reason: z.string(),
		actor: z.string(),
	}),
]);

// ============================================================================
// WRKQ Workspace Schemas
// ============================================================================

/** WRKQ workspace in webwrkq-compatible format */
export const WrkqWorkspaceSchema = z.object({
	id: z.string(),
	name: z.string(),
	root: z.string(),
	dbPath: z.string(),
	enabled: z.boolean().default(true),
});

export type WrkqWorkspace = z.infer<typeof WrkqWorkspaceSchema>;

/** Response from GET /admin/projects/wrkq */
export const WrkqWorkspaceListResponseSchema = z.object({
	workspaces: z.array(WrkqWorkspaceSchema),
});

export type WrkqWorkspaceListResponse = z.infer<typeof WrkqWorkspaceListResponseSchema>;

// ============================================================================
// Work Items Schemas
// ============================================================================

export const WorkItemSourceRefSchema = z.object({
	dbPath: z.string(),
	taskUuid: z.string(),
	taskId: z.string().optional(),
	path: z.string().optional(),
});

export const WorkItemLockResourceSchema = z.enum([
	'wrkq_task_write',
	'repo_write',
	'repo_read',
	'integration',
]);
export const WorkItemLockModeSchema = z.enum(['exclusive', 'shared']);

export const WorkItemLockRequestSchema = z.object({
	resource: WorkItemLockResourceSchema,
	mode: WorkItemLockModeSchema,
});

export const WorkItemSchema = z.object({
	workItemId: z.string(),
	projectId: z.string(),
	sourceKind: z.enum(['wrkq']),
	sourceRef: WorkItemSourceRefSchema,
	taskStateCache: taskStateSchema.optional(),
	taskEtagCache: z.number().optional(),
	taskUpdatedAtMsCache: z.number().optional(),
	policy: z.record(z.unknown()),
	blackboard: z.record(z.unknown()).optional(),
	roster: z
		.object({
			v: z.literal(1),
			rev: z.number(),
			coordinatorMemberId: z.string().nullable(),
			members: z.array(
				z.object({
					memberId: z.string(),
					roleName: z.string(),
					persona: z.string(),
					agentTarget: z.string(),
					model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5']).optional(),
					backendKind: z.enum(['asp', 'mock', 'playback']).optional(),
					session: z.object({
						activeSessionId: z.string().nullable(),
						priorSessionIds: z.array(z.string()).optional(),
					}),
					state: z.enum(['active', 'paused', 'retired']),
					createdAt: z.number(),
					createdBy: z.union([
						z.object({ kind: z.literal('system'), name: z.string() }),
						z.object({ kind: z.literal('agent'), memberId: z.string() }),
						z.object({
							kind: z.literal('human'),
							actorSlug: z.string().optional(),
							userId: z.string().optional(),
						}),
					]),
					updatedAt: z.number().optional(),
					updatedBy: z
						.union([
							z.object({ kind: z.literal('system'), name: z.string() }),
							z.object({ kind: z.literal('agent'), memberId: z.string() }),
							z.object({
								kind: z.literal('human'),
								actorSlug: z.string().optional(),
								userId: z.string().optional(),
							}),
						])
						.optional(),
				}),
			),
			createdAt: z.number(),
			updatedAt: z.number(),
		})
		.optional(),
	coordinatorRunId: z.string().optional(),
	createdAt: z.number(),
	updatedAt: z.number(),
	lastActivityAt: z.number().optional(),
	archivedAt: z.number().optional(),
});

export const WorkItemRoleBindingSchema = z.object({
	workItemId: z.string(),
	roleName: z.string(),
	enabled: z.boolean(),
	maxParallel: z.number().optional(),
	roleOverrides: z.record(z.unknown()).optional(),
	createdAt: z.number(),
	updatedAt: z.number(),
});

export const RoleDefinitionSchema = z.object({
	roleName: z.string(),
	description: z.string().optional(),
	allowedRunKinds: z.array(z.string()),
	lockRequirements: z.array(WorkItemLockRequestSchema).optional(),
	capabilities: z
		.object({
			repoAccess: z.enum(['none', 'read', 'write']).optional(),
			wrkqMutations: z
				.enum(['none', 'comment_only', 'labels', 'state_transitions', 'full'])
				.optional(),
			canSpawnRoles: z.boolean().optional(),
		})
		.optional(),
	allowedWrkqTransitions: z
		.array(
			z.object({
				from: taskStateSchema,
				to: taskStateSchema,
			}),
		)
		.optional(),
	maxParallelPerWorkItem: z.number().optional(),
	agentConfig: z
		.object({
			aspTarget: z.string().optional(),
			model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5']).optional(),
			backendKind: z.enum(['agent-sdk', 'agent-sdk-session', 'mock', 'playback', 'pi']).optional(),
		})
		.optional(),
});

export const WorkItemLockSchema = z.object({
	lockId: z.string(),
	workItemId: z.string(),
	resource: WorkItemLockResourceSchema,
	mode: WorkItemLockModeSchema,
	holderRunId: z.string().optional(),
	holderSessionId: z.string().optional(),
	acquiredAt: z.number(),
	expiresAt: z.number(),
	releasedAt: z.number().optional(),
	meta: z.record(z.unknown()).optional(),
});

export const WorkItemEventSchema = z.object({
	eventId: z.string(),
	workItemId: z.string(),
	runId: z.string().optional(),
	type: z.string(),
	payload: z.record(z.unknown()).optional(),
	createdAt: z.number(),
});

export const RunOutputSchema = z.object({
	outputId: z.string(),
	runId: z.string(),
	kind: z.string(),
	storageRootKind: z.string(),
	relativePath: z.string(),
	sizeBytes: z.number().optional(),
	contentHash: z.string().optional(),
	createdAt: z.number(),
});

export const WorkItemListResponseSchema = z.object({
	workItems: z.array(WorkItemSchema),
});

export const WorkItemRoleBindingsResponseSchema = z.object({
	roles: z.array(WorkItemRoleBindingSchema),
});

export const WorkItemEventsResponseSchema = z.object({
	events: z.array(WorkItemEventSchema),
});

export const RunOutputsResponseSchema = z.object({
	outputs: z.array(RunOutputSchema),
});

// ============================================================================
// Work Items API Request/Response Schemas
// ============================================================================

export const CreateWorkItemByWrkqSchema = z.object({
	projectId: z.string(),
	sourceRef: WorkItemSourceRefSchema,
	allowedRoles: z.array(z.string()).optional(),
	blackboard: z.record(z.unknown()).optional(),
	policyOverrides: z.record(z.unknown()).optional(),
});

export const UpdateWorkItemSchema = z.object({
	policy: z.record(z.unknown()).optional(),
	blackboard: z.record(z.unknown()).optional(),
	archivedAt: z.number().optional(),
});

export const StartWorkItemRunSchema = z.object({
	roleName: z.string(),
	kind: z.string(),
	agentId: z.string().optional(),
	parentRunId: z.string().optional(),
	workspaceId: z.string().optional(),
	prompt: z.string({ required_error: 'prompt required' }),
	session: z
		.object({
			policy: z.enum(['new', 'resume']).optional(),
			sessionId: z.string().optional(),
			backendKind: z.string().optional(),
			model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5']).optional(),
			name: z.string().optional(),
		})
		.optional(),
	maxTurns: z.number().int().positive().optional(),
	metadata: z.record(z.string()).optional(),
});

export const AcquireLockSchema = z.object({
	resource: WorkItemLockResourceSchema,
	mode: WorkItemLockModeSchema,
	holderRunId: z.string().optional(),
	holderSessionId: z.string().optional(),
	ttlMs: z.number().positive().optional(),
	meta: z.record(z.unknown()).optional(),
});

export const RenewLockSchema = z.object({
	ttlMs: z.number().positive().optional(),
});

export const AppendWorkItemEventSchema = z.object({
	runId: z.string().optional(),
	type: z.string(),
	payload: z.record(z.unknown()).optional(),
});

export const WorkItemStatusSchema = z.object({
	phase: z.object({
		primary: z.string().optional(),
		secondary: z.array(z.string()).optional(),
		activeKinds: z.array(z.string()),
	}),
	alerts: z.object({
		needsAttention: z.boolean(),
		stalled: z.boolean(),
		lockConflict: z.boolean(),
	}),
});

export const WorkItemDetailResponseSchema = WorkItemSchema.extend({
	roles: z.array(WorkItemRoleBindingSchema).optional(),
	status: WorkItemStatusSchema.optional(),
});

export const WorkItemLocksResponseSchema = z.object({
	locks: z.array(WorkItemLockSchema),
});

/**
 * Schema for applying a WRKQ task patch through WorkItemCoordinator.
 * Excludes CP-managed fields that should not be set directly.
 */
export const ApplyTaskPatchSchema = z.object({
	roleName: z.string(),
	runId: z.string().optional(),
	actorSlug: z.string(),
	etag: z.number().optional(),
	patch: z.object({
		title: z.string().min(1).optional(),
		description: z.string().optional(),
		state: taskStateSchema.optional(),
		priority: z.number().int().optional(),
		kind: taskKindSchema.optional(),
		assignee_actor_uuid: z.string().nullable().optional(),
		labels: z.array(z.string()).optional(),
		meta: z.record(z.unknown()).nullable().optional(),
		due_at: z.string().nullable().optional(),
		start_at: z.string().nullable().optional(),
		requested_by_project_id: z.string().nullable().optional(),
		assigned_project_id: z.string().nullable().optional(),
		resolution: z.string().nullable().optional(),
		comment: z.string().optional(),
	}),
});
