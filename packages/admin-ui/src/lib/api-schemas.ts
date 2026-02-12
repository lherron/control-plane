import { z } from 'zod';

export const TimestampSchema = z.union([z.string(), z.number()]);

export const SessionBackendConfigSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('asp'),
		harness: z.string(),
		model: z.string().optional(),
		aspTarget: z.string(),
	}),
	z.object({ kind: z.literal('mock') }),
	z.object({
		kind: z.literal('playback'),
		recordingId: z.string(),
		speed: z.number().optional(),
		maxDelayMs: z.number().optional(),
		loop: z.boolean().optional(),
	}),
]);

export const HarnessCapabilitiesSchema = z
	.object({
		harnesses: z.array(
			z.object({
				id: z.string(),
				models: z.array(z.string()),
			}),
		),
	})
	.passthrough();

export const PermissionPolicySchema = z
	.object({
		alwaysAllowTools: z.array(z.string()).optional(),
	})
	.passthrough();

export const ProjectConfigSchema = z
	.object({
		projectId: z.string(),
		rootDir: z.string(),
		createdAt: TimestampSchema,
		sessionBackend: SessionBackendConfigSchema.optional(),
		permissionPolicy: PermissionPolicySchema.optional(),
		persona: z
			.object({
				id: z.string(),
				displayName: z.string(),
				avatarUrl: z.string().optional(),
			})
			.optional(),
	})
	.passthrough();

export const ProjectListResponseSchema = z.union([
	z.array(ProjectConfigSchema),
	z.object({ projects: z.array(ProjectConfigSchema) }).passthrough(),
]);

const RosterMemberModelSchema = z.enum(['haiku', 'sonnet', 'opus']);

const RosterMemberBackendKindSchema = z.enum(['asp', 'mock', 'playback']);

const RosterMemberStateSchema = z.enum(['active', 'paused', 'retired']);

const RosterMemberActorSchema = z.union([
	z.object({ kind: z.literal('system'), name: z.string() }),
	z.object({ kind: z.literal('agent'), memberId: z.string() }),
	z.object({
		kind: z.literal('human'),
		actorSlug: z.string().optional(),
		userId: z.string().optional(),
	}),
]);

const ProjectRosterMemberSessionSchema = z.object({
	activeSessionId: z.string().nullable(),
	priorSessionIds: z.array(z.string()).optional(),
});

const ProjectRosterMemberSchema = z
	.object({
		memberId: z.string(),
		roleName: z.string(),
		persona: z.string(),
		agentTarget: z.string(),
		model: RosterMemberModelSchema.optional(),
		backendKind: RosterMemberBackendKindSchema.optional(),
		session: ProjectRosterMemberSessionSchema,
		state: RosterMemberStateSchema,
		createdAt: z.number(),
		createdBy: RosterMemberActorSchema,
		updatedAt: z.number().optional(),
		updatedBy: RosterMemberActorSchema.optional(),
	})
	.passthrough();

const ProjectRosterSchema = z
	.object({
		v: z.literal(1),
		rev: z.number(),
		coordinatorMemberId: z.null(),
		members: z.array(ProjectRosterMemberSchema),
		createdAt: z.number(),
		updatedAt: z.number(),
	})
	.passthrough();

const ProjectRosterViewSchema = z
	.object({
		members: z.array(
			z
				.object({
					memberId: z.string(),
					roleName: z.string(),
					persona: z.string(),
					agentTarget: z.string(),
					state: RosterMemberStateSchema,
					session: z.object({
						activeSessionId: z.string().nullable(),
						sessionStatus: z.string(),
						lastActivityAt: z.number().optional(),
					}),
					run: z.object({
						activeRunId: z.string().optional(),
						activeRunStatus: z.string().optional(),
						lastCompletedRunId: z.string().optional(),
						lastOutcome: z.string().optional(),
						awaitingPermission: z.boolean(),
					}),
				})
				.passthrough(),
		),
	})
	.passthrough();

export const ProjectRosterResponseSchema = z
	.object({
		roster: ProjectRosterSchema.nullable(),
		view: ProjectRosterViewSchema,
	})
	.passthrough();

export const ProjectRosterUpsertResponseSchema = z
	.object({
		created: z.boolean(),
		roster: ProjectRosterSchema,
		member: ProjectRosterMemberSchema,
	})
	.passthrough();

export const ProjectRosterSessionClearResponseSchema = z
	.object({
		roleName: z.string(),
		memberId: z.string(),
		cleared: z.boolean(),
		previousSessionId: z.string().nullable(),
		roster: ProjectRosterSchema,
	})
	.passthrough();

export const ProjectRosterTurnResponseSchema = z
	.object({
		runId: z.string(),
		sessionId: z.string(),
		status: z.string(),
		projectId: z.string(),
		roleName: z.string(),
		memberId: z.string(),
		kind: z.string(),
		workspaceId: z.string(),
	})
	.passthrough();

export const ConversationRefSchema = z
	.object({
		kind: z.enum(['discord', 'slack', 'terminal', 'macos', 'web']),
		workspaceId: z.string().optional(),
		channelId: z.string().optional(),
		threadId: z.string().optional(),
		userId: z.string().optional(),
	})
	.passthrough();

export const BindingSchema = z
	.object({
		bindingId: z.string(),
		gatewayId: z.string(),
		projectId: z.string(),
		conversation: ConversationRefSchema,
		sessionBackend: SessionBackendConfigSchema.optional(),
		sessionId: z.string().optional(),
		verbose: z.boolean().optional(),
		createdAt: TimestampSchema,
	})
	.passthrough();

export const BindingListResponseSchema = z.union([
	z.array(BindingSchema),
	z.object({ bindings: z.array(BindingSchema) }).passthrough(),
]);

/** Provider domain schema */
export const ProviderDomainSchema = z.enum(['anthropic', 'openai', 'unknown']);

/** Harness continuation reference schema */
export const HarnessContinuationRefSchema = z.object({
	provider: ProviderDomainSchema,
	continuationKey: z.string().optional(),
});

/** Execution target schema */
export const ExecTargetRefSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('local') }),
	z.object({ kind: z.literal('remote'), host: z.string(), user: z.string().optional() }),
]);

/** Tmux pane reference schema */
export const TmuxPaneRefSchema = z.object({
	execTarget: ExecTargetRefSchema,
	paneId: z.string(),
});

/** Session runtime binding schema */
export const SessionRuntimeBindingSchema = z.object({
	harnessProcessId: z.string().optional(),
	tmuxPane: TmuxPaneRefSchema.optional(),
	ghosttySurfaceId: z.string().optional(),
});

export const SessionRecordSchema = z
	.object({
		sessionId: z.string(),
		projectId: z.string(),
		status: z.string(),
		createdAt: TimestampSchema,
		lastActivityAt: TimestampSchema,
		name: z.string().optional(),
		description: z.string().optional(),
		backendKind: z.string(),
		backend: z.unknown().optional(),
		gatewayMeta: z.unknown().optional(),
		runCount: z.number().optional(),
		harness: HarnessContinuationRefSchema,
		active: SessionRuntimeBindingSchema.optional(),
		runtimeUpdatedAt: z.number().optional(),
	})
	.passthrough();

export const SessionListResponseSchema = z.union([
	z.array(SessionRecordSchema),
	z.object({ sessions: z.array(SessionRecordSchema) }).passthrough(),
]);

export const RunSchema = z
	.object({
		runId: z.string(),
		projectId: z.string(),
		sessionId: z.string().optional(),
		status: z.string(),
		createdAt: TimestampSchema,
		completedAt: TimestampSchema.optional(),
		inputPreview: z.string().optional(),
		ui: z.unknown().optional(),
		progress: z.unknown().optional(),
		toolHistory: z.array(z.unknown()).optional(),
	})
	.passthrough();

export const RunListResponseSchema = z.object({ runs: z.array(RunSchema) }).passthrough();

const RunInputSchema = z
	.object({
		content: z.string(),
		truncated: z.boolean().optional(),
		attachments: z
			.array(
				z
					.object({
						kind: z.enum(['url', 'file']),
						filename: z.string().optional(),
					})
					.passthrough(),
			)
			.optional(),
	})
	.passthrough();

export const RunDetailSchema = z
	.object({
		runId: z.string(),
		projectId: z.string(),
		sessionId: z.string().optional(),
		status: z.string(),
		createdAt: TimestampSchema,
		completedAt: TimestampSchema.optional(),
		input: RunInputSchema,
		progress: z.unknown().optional(),
		toolHistory: z.array(z.unknown()).optional(),
		response: z.unknown().optional(),
		error: z.unknown().optional(),
	})
	.passthrough();

export const SessionEventSchema = z
	.object({
		eventId: z.string(),
		sessionId: z.string(),
		type: z.string(),
		timestamp: TimestampSchema,
		data: z.unknown(),
	})
	.passthrough();

export const SessionDetailSchema = SessionRecordSchema.extend({
	runs: z.array(RunSchema),
	eventCount: z.number(),
}).passthrough();

export const IntegrityIssueSchema = z
	.object({
		code: z.string(),
		message: z.string(),
	})
	.passthrough();

export const CatalogIntegrityResultSchema = z
	.object({
		projectId: z.string(),
		issues: z.array(IntegrityIssueSchema),
	})
	.passthrough();

const ProjectCodeCommonSchema = z.object({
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

export const ProjectSkillCodeSchema = ProjectCodeCommonSchema.extend({
	kind: z.literal('skill'),
	description: z.string(),
	markdown: z.string(),
	skillId: z.string().optional(),
	frontmatter: z.unknown().optional(),
	resources: z.array(z.unknown()).optional(),
}).passthrough();

export const ProjectHookCodeSchema = ProjectCodeCommonSchema.extend({
	kind: z.literal('hook'),
	events: z.array(z.string()),
	typescript: z.string(),
	hookId: z.string().optional(),
}).passthrough();

export const ProjectToolCodeSchema = ProjectCodeCommonSchema.extend({
	kind: z.literal('tool'),
	description: z.string(),
	schema: z.record(z.string(), z.unknown()),
	typescript: z.string(),
	toolId: z.string().optional(),
}).passthrough();

export const ProjectCodeSchema = z.discriminatedUnion('kind', [
	ProjectSkillCodeSchema,
	ProjectHookCodeSchema,
	ProjectToolCodeSchema,
]);

export const ProjectCodeRegistrySchema = z
	.object({
		skills: z.array(ProjectSkillCodeSchema),
		hooks: z.array(ProjectHookCodeSchema),
		tools: z.array(ProjectToolCodeSchema),
	})
	.passthrough();

export const ProjectCodeResultSchema = z
	.object({
		success: z.boolean(),
		codeId: z.string(),
		contentHash: z.string(),
		compiled: z.boolean(),
		materialized: z.string().optional(),
		error: z.string().optional(),
	})
	.passthrough();

export const ProjectMaterializedManifestSchema = z
	.object({
		version: z.literal(1),
		projectId: z.string(),
		generatedAt: z.number(),
		entries: z.array(z.unknown()),
		systemPromptHash: z.string().optional(),
	})
	.passthrough();

export const ProjectMaterializeResponseSchema = z
	.object({
		manifest: ProjectMaterializedManifestSchema,
	})
	.passthrough();

export const ProjectDematerializeResponseSchema = z
	.object({
		projectId: z.string(),
		manifestPath: z.string(),
		created: z.array(z.string()),
		updated: z.array(z.string()),
		deleted: z.array(z.string()),
		unchanged: z.array(z.string()),
		systemPromptUpdated: z.boolean(),
	})
	.passthrough();

export const PromptContextSchema = z
	.object({
		sessionId: z.string(),
		runId: z.string(),
		projectId: z.string(),
		cwd: z.string(),
		basePrompt: z.string(),
		composedPrompt: z.string(),
		requestMessages: z.array(z.unknown()),
		timestamp: z.number(),
		tokenEstimate: z.number(),
	})
	.passthrough();

export const PromptPatchResultSchema = z
	.object({
		success: z.boolean(),
		target: z.string(),
		promptBefore: z.string(),
		promptAfter: z.string(),
		tokenDelta: z.number(),
		patchId: z.string(),
	})
	.passthrough();

export const PromptPatchRecordSchema = z
	.object({
		patchId: z.string(),
		type: z.string(),
		scope: z.string(),
		reason: z.string(),
		actor: z.string(),
	})
	.passthrough();

const CodeInjectionCommonSchema = z.object({
	injectionId: z.string(),
	name: z.string(),
	contentHash: z.string(),
	scope: z.enum(['run', 'session']),
	ttl: z.number().optional(),
	expiresAt: z.number().optional(),
	reason: z.string(),
	actor: z.string(),
	injectedAt: z.number(),
});

export const SkillInjectionSchema = CodeInjectionCommonSchema.extend({
	kind: z.literal('skill'),
	description: z.string(),
	markdown: z.string(),
}).passthrough();

export const HookInjectionSchema = CodeInjectionCommonSchema.extend({
	kind: z.literal('hook'),
	events: z.array(z.string()),
	typescript: z.string(),
}).passthrough();

export const ToolInjectionSchema = CodeInjectionCommonSchema.extend({
	kind: z.literal('tool'),
	description: z.string(),
	schema: z.record(z.string(), z.unknown()),
	typescript: z.string(),
}).passthrough();

export const CodeInjectionSchema = z.discriminatedUnion('kind', [
	SkillInjectionSchema,
	HookInjectionSchema,
	ToolInjectionSchema,
]);

export const InjectionResultSchema = z
	.object({
		success: z.boolean(),
		injectionId: z.string(),
		contentHash: z.string(),
		compiled: z.boolean(),
		materialized: z.string().optional(),
		error: z.string().optional(),
		expiresAt: z.number().optional(),
	})
	.passthrough();

export const ServerStatusSchema = z
	.object({
		serverTime: z.string(),
		uptime: z.number().optional(),
		stateDir: z.string(),
		version: z.string().optional(),
	})
	.passthrough();

export const GatewaySchema = z
	.object({
		gatewayId: z.string(),
		kind: z.string(),
		capabilities: z.array(z.string()),
		lastSeen: z.string(),
		status: z.string(),
	})
	.passthrough();

export const GatewayListResponseSchema = z
	.object({ gateways: z.array(GatewaySchema) })
	.passthrough();

export const WrkqTaskAssigneeSchema = z
	.object({
		uuid: z.string(),
		slug: z.string(),
		role: z.enum(['human', 'agent', 'system']),
	})
	.passthrough();

export const WrkqTaskProjectRefSchema = z
	.object({
		uuid: z.string(),
		id: z.string(),
		slug: z.string(),
		title: z.string(),
		path: z.string(),
	})
	.passthrough();

export const WrkqTaskListItemSchema = z
	.object({
		uuid: z.string(),
		id: z.string(),
		slug: z.string(),
		title: z.string(),
		state: z.string(),
		priority: z.number(),
		kind: z.string(),
		parent_task_uuid: z.string().nullable(),
		assignee: WrkqTaskAssigneeSchema.nullable(),
		due_at: z.string().nullable(),
		labels: z.array(z.string()),
		meta: z.record(z.string(), z.unknown()),
		updated_at: z.string(),
		etag: z.number(),
		requested_by_project_id: z.string().nullable(),
		assigned_project_id: z.string().nullable(),
		acknowledged_at: z.string().nullable(),
		resolution: z.string().nullable(),
		cp_project_id: z.string().nullable().optional(),
		cp_run_id: z.string().nullable().optional(),
		cp_session_id: z.string().nullable().optional(),
		sdk_session_id: z.string().nullable().optional(),
		run_status: z.string().nullable().optional(),
		project: WrkqTaskProjectRefSchema.optional(),
		projectId: z.string().optional(),
		projectName: z.string().optional(),
		global_task_id: z.string().optional(),
	})
	.passthrough();

export const WrkqTasksResponseSchema = z
	.object({
		tasks: z.array(WrkqTaskListItemSchema),
		projectCount: z.number().optional(),
		totalOpenTasks: z.number().optional(),
	})
	.passthrough();

export const PromptHistoryEntrySchema = z
	.object({
		runId: z.string(),
		createdAt: z.number(),
		composedPrompt: z.string(),
		userPrompt: z.string().optional(),
		tokenEstimate: z.number().optional(),
	})
	.passthrough();
