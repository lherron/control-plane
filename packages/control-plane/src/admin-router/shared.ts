import {
	BindingSchema,
	PersonaSchema,
	SessionBackendConfigSchema,
	createLogger,
} from '@lherron/shared';
import type { SessionBackendKind, SessionRecord } from '@lherron/shared';
import type { Response } from 'express';
import type { ZodError } from 'zod';
import { z } from 'zod';
import type { AgentchatBridge } from '../agentchat/bridge.js';
import type { WrkqIndexServiceDb } from '../db/repositories/wrkq-index-service.js';
import type { EventHub } from '../event-hub.js';
import type { GatewayConnection, GatewayServer } from '../gateway-server.js';
import type { Ledger } from '../ledger.js';
import type { IRecordingsRepository } from '../recordings/types.js';
import type {
	ICronJobsRepository,
	IHeartbeatConfigRepository,
	IMediaRepository,
	IProjectRepository,
	IProjectRosterRepository,
	IRalphConfigRepository,
	IRalphIterationsRepository,
	IRalphRunsRepository,
	IRunEventsRepository,
	IRunHistoryRepository,
	ISessionOutputsRepository,
	ISessionRepository,
	ISpecsRepository,
	ISystemEventsRepository,
	IWorkItemEventsRepository,
	IWorkItemLocksRepository,
	IWorkItemRepository,
	IWorkItemRoleBindingsRepository,
} from '../repository-interfaces.js';
import type { IAgentchatRepository } from '../repository-interfaces.js';
import type { RunManager } from '../run-manager.js';
import type { RuntimePatchStore } from '../runtime-patch-store.js';
import type { CronSchedulerService } from '../scheduler/cron-scheduler.js';
import type { HeartbeatService } from '../scheduler/heartbeat-service.js';
import type { IModelRegistry } from '../services/model-registry.js';
import type { SessionBackendRouter } from '../session-backend-router.js';
import type { WorkItemCoordinator } from '../work-items/coordinator.js';
import type { WorkItemEventHub } from '../work-items/event-hub.js';
import type { WorkItemLockManager } from '../work-items/lock-manager.js';

export interface AdminRouterDeps {
	registry: IProjectRepository;
	runs: RunManager;
	runHistory?: IRunHistoryRepository;
	recordingsRepo?: IRecordingsRepository;
	sessionOutputsRepo?: ISessionOutputsRepository;
	mediaRepo?: IMediaRepository;
	ledger: Ledger;
	authToken: string;
	stateDir: string;
	gatewayServer: GatewayServer;
	sessionRepo: ISessionRepository;
	eventHub: EventHub;
	getConnectedGateways: () => GatewayConnection[];
	sessionBackends: SessionBackendRouter;
	runtimePatches: RuntimePatchStore;
	wrkqIndex?: WrkqIndexServiceDb;
	projectRosters?: IProjectRosterRepository;
	specsRepo?: ISpecsRepository;
	// Ralph (agentic spec loop)
	ralphConfigs?: IRalphConfigRepository;
	ralphRuns?: IRalphRunsRepository;
	ralphIterations?: IRalphIterationsRepository;
	// Work-item dependencies (optional to avoid breaking existing code)
	workItems?: IWorkItemRepository;
	workItemRoles?: IWorkItemRoleBindingsRepository;
	workItemLocks?: IWorkItemLocksRepository;
	workItemEvents?: IWorkItemEventsRepository;
	workItemCoordinator?: WorkItemCoordinator;
	workItemLockManager?: WorkItemLockManager;
	workItemEventHub?: WorkItemEventHub;
	// Cron + heartbeat dependencies
	cronJobsRepo?: ICronJobsRepository;
	systemEventsRepo?: ISystemEventsRepository;
	heartbeatConfigRepo?: IHeartbeatConfigRepository;
	cronScheduler?: CronSchedulerService;
	heartbeatService?: HeartbeatService;
	// Agentchat dependencies (optional to avoid breaking existing code)
	agentchatBridge?: AgentchatBridge;
	agentchatRepo?: IAgentchatRepository;
	// Run events repository for event persistence/replay
	runEvents?: IRunEventsRepository;
	// Model registry for dynamic model validation
	modelRegistry?: IModelRegistry;
}

export const log = createLogger({ component: 'control-plane' });

export const withSpaceId = <T extends { projectId: string }>(item: T) => ({
	...item,
	spaceId: item.projectId,
});

let warnedSpaceBody = false;
export const normalizeSpaceBody = (body: Record<string, unknown>) => {
	const projectId = (body.projectId as string | undefined) ?? (body.spaceId as string | undefined);
	if (!warnedSpaceBody && !body.projectId && body.spaceId) {
		warnedSpaceBody = true;
		log.warn('request.legacy_space_id', {
			message: 'spaceId is deprecated in request bodies; use projectId instead.',
		});
	}
	return projectId ? { ...body, projectId } : body;
};

const PermissionPolicySchema = z
	.object({ alwaysAllowTools: z.array(z.string()).optional() })
	.optional();

export const CreateSpaceSchema = z.object({
	projectId: z.string().optional(),
	rootDir: z.string({ required_error: 'rootDir is required' }),
	sessionBackend: SessionBackendConfigSchema.optional(),
	permissionPolicy: PermissionPolicySchema,
	persona: PersonaSchema.optional(),
	// WRKQ workspace fields
	wrkqEnabled: z.boolean().optional(),
	wrkqDisplayName: z.string().optional(),
});

export const UpdateSpaceSchema = z.object({
	rootDir: z.string().optional(),
	sessionBackend: SessionBackendConfigSchema.optional(),
	permissionPolicy: PermissionPolicySchema,
	persona: PersonaSchema.optional(),
	// WRKQ workspace fields
	wrkqEnabled: z.boolean().optional(),
	wrkqDisplayName: z.string().optional(),
});

export const CreateBindingSchema = z.object({
	binding: z
		.object({
			bindingId: z.string().optional(),
			gatewayId: z.string(),
			projectId: z.string().optional(),
			spaceId: z.string().optional(),
			agentId: z.string().optional(),
			conversation: z
				.object({
					kind: z.string(),
				})
				.passthrough(),
		})
		.passthrough()
		.refine((binding) => Boolean(binding.projectId || binding.spaceId), {
			message: 'projectId required (spaceId deprecated)',
			path: ['projectId'],
		}),
});

export const SendMessageSchema = z.object({
	gatewayId: z.string({ required_error: 'gatewayId required' }),
	channelId: z.string({ required_error: 'channelId required' }),
	threadId: z.string().optional(),
	content: z.string({ required_error: 'content required' }),
});

const RunAttachmentSchema = z.object({
	kind: z.enum(['url', 'file']),
	url: z.string().optional(),
	filename: z.string().optional(),
	contentType: z.string().optional(),
	sizeBytes: z.number().int().nonnegative().optional(),
	sha256: z.string().optional(),
});

export const PostRunSchema = z.object({
	projectId: z.string().optional(),
	spaceId: z.string().optional(),
	prompt: z.string({ required_error: 'prompt required' }),
	mode: z.enum(['detached']).optional(),
	session: z
		.object({
			policy: z.enum(['new', 'resume']).optional(),
			sessionId: z.string().optional(),
			backendKind: z.string().optional(),
			model: z.string().optional(),
			name: z.string().optional(),
			aspTargetName: z.string().optional(),
		})
		.optional(),
	maxTurns: z.number().int().positive().optional(),
	metadata: z.record(z.string()).optional(),
	attachments: z.array(RunAttachmentSchema).optional(),
});

export function handleValidationError(res: Response, error: ZodError): Response {
	return res.status(400).json({
		error: 'Validation error',
		details: error.errors.map((e) => ({
			path: e.path.join('.'),
			message: e.message,
		})),
	});
}

export async function resolveRunSession(
	deps: AdminRouterDeps,
	options: {
		projectId: string;
		session?: z.infer<typeof PostRunSchema>['session'];
		maxTurns?: number;
	},
): Promise<{ ok: true; session: SessionRecord } | { ok: false; status: number; error: string }> {
	const sessionReq = options.session;
	const sessionPolicy = sessionReq?.policy ?? 'new';
	let sessionRecord: SessionRecord | undefined;

	if (sessionPolicy === 'new') {
		const backendKind = (sessionReq?.backendKind ?? 'asp') as SessionBackendKind;
		if (!deps.sessionBackends.isKindSupported(backendKind)) {
			return { ok: false, status: 400, error: `Unsupported backendKind: ${backendKind}` };
		}

		const project = deps.registry.getProject(options.projectId);
		const defaultAspTargetName =
			project?.sessionBackend?.kind === 'asp' ? project.sessionBackend.aspTarget : undefined;
		const aspTargetName = sessionReq?.aspTargetName ?? defaultAspTargetName;

		// Require aspTargetName for ASP backend
		if (backendKind === 'asp' && !aspTargetName) {
			return {
				ok: false,
				status: 400,
				error: 'aspTargetName is required for ASP backend sessions.',
			};
		}

		const backendConfig: SessionRecord['backend'] | undefined =
			options.maxTurns || sessionReq?.model || aspTargetName
				? {
						config: {
							...(options.maxTurns ? { maxTurns: options.maxTurns } : {}),
							...(sessionReq?.model ? { model: sessionReq.model } : {}),
							...(aspTargetName ? { aspTargetName } : {}),
						},
					}
				: undefined;

		sessionRecord = deps.sessionRepo.createSession({
			projectId: options.projectId,
			backendKind,
			name: sessionReq?.name ?? `Batch ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
			source: { kind: 'batch' },
			backend: backendConfig,
		});
	} else if (sessionPolicy === 'resume') {
		const resumeSessionId = sessionReq?.sessionId;
		if (!resumeSessionId) {
			return { ok: false, status: 400, error: 'sessionId is required for resume' };
		}
		const existing = deps.sessionRepo.getSession(resumeSessionId);
		if (!existing) return { ok: false, status: 404, error: 'session not found' };
		if (existing.projectId !== options.projectId) {
			return { ok: false, status: 400, error: 'session does not belong to project' };
		}
		if (sessionReq?.backendKind && sessionReq.backendKind !== existing.backendKind) {
			return { ok: false, status: 400, error: 'session backendKind mismatch' };
		}
		if (sessionReq?.model) {
			const existingModel = existing.backend?.config?.model;
			if (existingModel && existingModel !== sessionReq.model) {
				return { ok: false, status: 400, error: 'session model mismatch' };
			}
		}
		if (!deps.sessionBackends.isKindSupported(existing.backendKind)) {
			return {
				ok: false,
				status: 400,
				error: `Unsupported backendKind: ${existing.backendKind}`,
			};
		}
		sessionRecord = existing;

		const latestRuns = new Map<string, { createdAt: number; status: string }>();
		for (const run of deps.runs.getRunSummaries(options.projectId)) {
			if (run.sessionId !== resumeSessionId) continue;
			latestRuns.set(run.runId, { createdAt: run.createdAt, status: run.status });
		}
		if (deps.runHistory) {
			for (const entry of deps.runHistory.listIndexEntries({
				projectId: options.projectId,
				sessionId: resumeSessionId,
			})) {
				if (!latestRuns.has(entry.runId)) {
					latestRuns.set(entry.runId, { createdAt: entry.createdAt, status: entry.status });
				}
			}
		}

		const sorted = [...latestRuns.values()].sort((a, b) => b.createdAt - a.createdAt);
		const latest = sorted[0];
		const terminalStatuses = new Set(['completed', 'cancelled', 'failed']);
		if (!latest || !terminalStatuses.has(latest.status)) {
			return {
				ok: false,
				status: 409,
				error: 'session cannot be resumed until last run is completed',
			};
		}

		const status = await deps.sessionBackends.status(options.projectId, resumeSessionId);
		if (!status.healthy) {
			return { ok: false, status: 409, error: 'session backend not available for resume' };
		}
	} else {
		return { ok: false, status: 400, error: `Unsupported session policy: ${sessionPolicy}` };
	}

	if (!sessionRecord) {
		return { ok: false, status: 500, error: 'Failed to resolve session' };
	}

	return { ok: true, session: sessionRecord };
}

export { BindingSchema };
