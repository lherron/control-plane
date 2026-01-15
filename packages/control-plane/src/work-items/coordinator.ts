import type {
	ProjectId,
	RoleDefinition,
	Run,
	RunId,
	RunKind,
	TaskState,
	UpdateTaskRequest,
	WorkItem,
	WorkItemId,
	WorkItemLock,
	WorkItemLockRequest,
	WorkItemRoleBinding,
	WorkItemRoleName,
	WorkItemSourceRef,
} from '@lherron/shared';
import { createLogger, taskStateSchema } from '@lherron/shared';
import type {
	IWorkItemEventsRepository,
	IWorkItemRepository,
	IWorkItemRoleBindingsRepository,
	IWrkqActorDirectory,
} from '../repository-interfaces.js';
import type { WrkqCli } from '../services/wrkq-cli.js';
import type { WrkqWriteQueue } from '../services/wrkq-write-queue.js';
import {
	WrkqCliError,
	WrkqConflictError,
	WrkqNotFoundError,
	ensureProjectActor,
	ensureRequestActor,
	fetchTaskByRef,
	mapCliError,
	resolveAssigneeSlug,
	withWriteQueue,
} from '../wrkq-router/shared.js';
import type { WrkqCatTask } from '../wrkq-router/shared.js';
import type { WorkItemLockManager } from './lock-manager.js';
import { getRoleDefinition, listRoleNames } from './roles.js';
import { IN_FLIGHT_RUN_STATUSES } from './status.js';

const log = createLogger({ component: 'control-plane' });

export type WorkItemTaskPatch = Omit<
	UpdateTaskRequest,
	'cp_project_id' | 'cp_run_id' | 'cp_session_id' | 'sdk_session_id' | 'run_status'
> & {
	comment?: string;
};

export class WorkItemRoleError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'WorkItemRoleError';
	}
}

export class WorkItemTransitionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'WorkItemTransitionError';
	}
}

export class WorkItemMutationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'WorkItemMutationError';
	}
}

export class WorkItemLockRequiredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'WorkItemLockRequiredError';
	}
}

export type EnsureWorkItemOptions = {
	projectId: ProjectId;
	sourceRef: WorkItemSourceRef;
	task?: WrkqCatTask | null;
	allowedRoles?: WorkItemRoleName[];
	blackboard?: Record<string, unknown>;
	policyOverrides?: Record<string, unknown>;
};

export type StartWorkItemRunOptions = {
	workItemId: WorkItemId;
	roleName: WorkItemRoleName;
	kind: RunKind;
	createRun: () => Run;
	workspaceId?: string;
	agentId?: string;
	parentRunId?: RunId;
	requiredLocks?: WorkItemLockRequest[];
};

export type ApplyWorkItemTaskPatchOptions = {
	workItemId: WorkItemId;
	roleName: WorkItemRoleName;
	runId?: RunId;
	actorSlug: string;
	etag?: number;
	patch: WorkItemTaskPatch;
};

export type AcquireWorkItemLocksOptions = {
	workItemId: WorkItemId;
	roleName: WorkItemRoleName;
	holderRunId?: RunId;
	holderSessionId?: string;
	ttlMs?: number;
	requiredLocks?: WorkItemLockRequest[];
};

export class WorkItemCoordinator {
	constructor(
		private readonly deps: {
			workItems: IWorkItemRepository;
			workItemRoles: IWorkItemRoleBindingsRepository;
			workItemEvents?: IWorkItemEventsRepository;
			lockManager: WorkItemLockManager;
			wrkqCli: WrkqCli;
			writeQueue?: WrkqWriteQueue;
			actorDirectory?: IWrkqActorDirectory;
			listRuns?: () => Run[];
			now?: () => number;
		},
	) {}

	async ensureWorkItemForWrkqTask(
		options: EnsureWorkItemOptions,
	): Promise<{ workItem: WorkItem; created: boolean; roles: WorkItemRoleBinding[] }> {
		const now = this.now();
		const existing = this.deps.workItems.getWorkItemBySource({
			sourceKind: 'wrkq',
			sourceRef: options.sourceRef,
			projectId: options.projectId,
		});
		const allowedRoles = this.resolveAllowedRoles(
			options.allowedRoles ?? this.readAllowedRolesFromPolicy(existing?.policy),
		);
		const task = options.task ?? (await this.fetchTaskBySource(options.sourceRef));

		if (existing) {
			const patch: Record<string, unknown> = {};
			if (task) {
				Object.assign(patch, this.buildTaskCachePatch(task));
			}
			if (options.blackboard !== undefined) {
				Object.assign(patch, { blackboard: options.blackboard });
			}
			if (options.allowedRoles || options.policyOverrides) {
				Object.assign(patch, {
					policy: {
						...(existing.policy ?? {}),
						...(options.allowedRoles ? { allowedRoles: options.allowedRoles } : {}),
						...(options.policyOverrides ?? {}),
					},
				});
			}
			if (Object.keys(patch).length > 0) {
				this.deps.workItems.updateWorkItem(existing.workItemId, {
					...(patch as Parameters<IWorkItemRepository['updateWorkItem']>[1]),
					lastActivityAt: now,
					updatedAt: now,
				});
			}

			const roles = this.ensureRoleBindings(existing.workItemId, allowedRoles);
			return {
				workItem: this.deps.workItems.getWorkItem(existing.workItemId) ?? existing,
				created: false,
				roles,
			};
		}

		const policy = {
			allowedRoles,
			...(options.policyOverrides ?? {}),
		};
		const workItem = this.deps.workItems.createWorkItem({
			projectId: options.projectId,
			sourceKind: 'wrkq',
			sourceRef: options.sourceRef,
			policy,
			blackboard: options.blackboard,
			...(task ? this.buildTaskCachePatch(task) : {}),
			lastActivityAt: now,
		});

		const roles = this.ensureRoleBindings(workItem.workItemId, allowedRoles);
		this.appendEvent(workItem.workItemId, undefined, 'work_item_created', {
			allowedRoles,
			projectId: options.projectId,
		});

		return { workItem, created: true, roles };
	}

	startRun(options: StartWorkItemRunOptions): { run: Run; role: RoleDefinition } {
		const workItem = this.getWorkItemOrThrow(options.workItemId);
		const role = this.getRoleDefinitionOrThrow(options.roleName);
		const binding = this.getRoleBindingOrThrow(options.workItemId, options.roleName);

		if (!binding.enabled) {
			throw new WorkItemRoleError(`Role ${options.roleName} is disabled for work item`);
		}
		if (!role.allowedRunKinds.includes(options.kind)) {
			throw new WorkItemRoleError(`Role ${options.roleName} cannot start run kind ${options.kind}`);
		}

		this.assertRoleConcurrency(options.workItemId, options.roleName, binding.maxParallel);

		const workspaceId = options.workspaceId ?? workItem.workItemId;
		const run = options.createRun();
		if (run.projectId !== workItem.projectId) {
			throw new WorkItemRoleError('Run project does not match work item project');
		}

		run.workItemId = workItem.workItemId;
		run.kind = options.kind;
		run.roleName = options.roleName;
		run.agentId = options.agentId;
		run.parentRunId = options.parentRunId;
		run.workspaceId = workspaceId;
		run.requiredLocks = options.requiredLocks ?? role.lockRequirements;
		run.lastHeartbeatAt = this.now();

		const workItemPatch: Parameters<IWorkItemRepository['updateWorkItem']>[1] = {
			lastActivityAt: this.now(),
		};
		if (options.roleName === 'coordinator') {
			workItemPatch.coordinatorRunId = run.runId;
		}
		this.deps.workItems.updateWorkItem(workItem.workItemId, workItemPatch);

		this.appendEvent(workItem.workItemId, run.runId, 'run_started', {
			roleName: options.roleName,
			kind: options.kind,
			workspaceId,
			agentId: options.agentId,
		});

		return { run, role };
	}

	acquireLocksForRun(options: AcquireWorkItemLocksOptions): WorkItemLock[] {
		const role = this.getRoleDefinitionOrThrow(options.roleName);
		const requests = options.requiredLocks ?? role.lockRequirements ?? [];

		return this.deps.lockManager.acquireLocks({
			workItemId: options.workItemId,
			requests,
			holderRunId: options.holderRunId,
			holderSessionId: options.holderSessionId,
			ttlMs: options.ttlMs,
		});
	}

	async applyTaskPatch(options: ApplyWorkItemTaskPatchOptions): Promise<WrkqCatTask> {
		const workItem = this.getWorkItemOrThrow(options.workItemId);
		const binding = this.getRoleBindingOrThrow(options.workItemId, options.roleName);
		if (!binding.enabled) {
			throw new WorkItemRoleError(`Role ${options.roleName} is disabled for work item`);
		}
		const role = this.getRoleDefinitionOrThrow(options.roleName);
		const sourceRef = workItem.sourceRef;
		const taskRef = sourceRef.taskUuid;
		const current = await this.fetchTaskBySource(sourceRef);
		if (!current) {
			throw new WrkqNotFoundError(`Task not found for work item ${workItem.workItemId}`);
		}

		this.assertWrkqMutationAllowed(role, options.patch);
		if (options.patch.state) {
			this.assertWrkqTransitionAllowed(role, current.state, options.patch.state);
		}
		if (options.runId) {
			this.assertRunHoldsLock(options.workItemId, options.runId, 'wrkq_task_write');
		}

		await ensureRequestActor(
			this.deps.wrkqCli,
			this.deps.actorDirectory,
			sourceRef.dbPath,
			options.actorSlug,
		);

		const applyUpdate = async (match?: number) => {
			const assigneeArg = await this.resolveAssigneeArg(sourceRef.dbPath, options.patch);
			await withWriteQueue(this.deps.writeQueue, workItem.projectId, async () => {
				const args = [
					'set',
					current.id,
					...(options.patch.title ? ['--title', options.patch.title] : []),
					...(options.patch.description !== undefined ? ['-d', options.patch.description] : []),
					...(options.patch.state ? ['--state', options.patch.state] : []),
					...(options.patch.priority !== undefined
						? ['--priority', String(options.patch.priority)]
						: []),
					...(options.patch.kind ? ['--kind', options.patch.kind] : []),
					...(options.patch.due_at !== undefined ? ['--due-at', options.patch.due_at ?? ''] : []),
					...(options.patch.start_at !== undefined
						? ['--start-at', options.patch.start_at ?? '']
						: []),
					...(options.patch.labels !== undefined
						? ['--labels', JSON.stringify(options.patch.labels)]
						: []),
					...(options.patch.meta !== undefined
						? ['--meta', options.patch.meta === null ? 'null' : JSON.stringify(options.patch.meta)]
						: []),
					...(assigneeArg !== undefined ? ['--assignee', assigneeArg] : []),
					...(options.patch.requested_by_project_id
						? ['--requested-by', options.patch.requested_by_project_id]
						: []),
					...(options.patch.assigned_project_id
						? ['--assigned-project', options.patch.assigned_project_id]
						: []),
					...(options.patch.resolution ? ['--resolution', options.patch.resolution] : []),
					...(match !== undefined ? ['--if-match', String(match)] : []),
				];

				if (args.length > 2) {
					await this.deps.wrkqCli.runText(args, {
						dbPath: sourceRef.dbPath,
						actor: options.actorSlug,
					});
				}

				if (options.patch.comment) {
					await this.deps.wrkqCli.runText(
						['comment', 'add', current.id, '-m', options.patch.comment],
						{ dbPath: sourceRef.dbPath, actor: options.actorSlug },
					);
				}
			});
			const refreshed = await fetchTaskByRef(this.deps.wrkqCli, sourceRef.dbPath, taskRef);
			return refreshed ?? null;
		};

		try {
			const result = await applyUpdate(options.etag ?? current.etag);
			if (!result) throw new WrkqNotFoundError('Task not found after update');
			this.updateWorkItemCaches(workItem.workItemId, result);
			this.appendEvent(workItem.workItemId, options.runId, 'task_patch_applied', {
				roleName: options.roleName,
				taskId: result.id,
				taskUuid: result.uuid,
			});
			return result;
		} catch (err) {
			if (err instanceof WrkqCliError) {
				const mapped = mapCliError(err);
				if (mapped instanceof WrkqConflictError) {
					const latest = await fetchTaskByRef(this.deps.wrkqCli, sourceRef.dbPath, taskRef);
					if (latest?.etag) {
						if (options.patch.state) {
							this.assertWrkqTransitionAllowed(role, latest.state, options.patch.state);
						}
						const result = await applyUpdate(latest.etag);
						if (!result) throw new WrkqNotFoundError('Task not found after retry');
						this.updateWorkItemCaches(workItem.workItemId, result);
						this.appendEvent(workItem.workItemId, options.runId, 'task_patch_applied', {
							roleName: options.roleName,
							taskId: result.id,
							taskUuid: result.uuid,
							retried: true,
						});
						return result;
					}
				}
				throw mapped;
			}
			throw err;
		}
	}

	private getWorkItemOrThrow(workItemId: WorkItemId): WorkItem {
		const workItem = this.deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			throw new WorkItemRoleError(`Work item not found: ${workItemId}`);
		}
		return workItem;
	}

	private getRoleDefinitionOrThrow(roleName: WorkItemRoleName): RoleDefinition {
		const role = getRoleDefinition(roleName);
		if (!role) {
			throw new WorkItemRoleError(`Unknown role: ${roleName}`);
		}
		return role;
	}

	private getRoleBindingOrThrow(
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
	): WorkItemRoleBinding {
		const bindings = this.deps.workItemRoles.listRoles(workItemId);
		const binding = bindings.find((role) => role.roleName === roleName);
		if (!binding) {
			throw new WorkItemRoleError(`Role ${roleName} is not bound to work item`);
		}
		return binding;
	}

	private resolveAllowedRoles(input?: WorkItemRoleName[]): WorkItemRoleName[] {
		const roleNames = input ?? listRoleNames();
		const resolved: WorkItemRoleName[] = [];
		for (const roleName of roleNames) {
			const role = getRoleDefinition(roleName);
			if (!role) {
				throw new WorkItemRoleError(`Unknown role in work item policy: ${roleName}`);
			}
			resolved.push(roleName);
		}
		return resolved;
	}

	private readAllowedRolesFromPolicy(
		policy?: Record<string, unknown>,
	): WorkItemRoleName[] | undefined {
		if (!policy) return undefined;
		const raw = (policy as { allowedRoles?: unknown }).allowedRoles;
		if (!Array.isArray(raw)) return undefined;
		return raw.filter((role): role is WorkItemRoleName => typeof role === 'string');
	}

	private ensureRoleBindings(
		workItemId: WorkItemId,
		roleNames: WorkItemRoleName[],
	): WorkItemRoleBinding[] {
		const bindings: WorkItemRoleBinding[] = [];
		for (const roleName of roleNames) {
			const role = this.getRoleDefinitionOrThrow(roleName);
			bindings.push(
				this.deps.workItemRoles.upsertRoleBinding({
					workItemId,
					roleName,
					enabled: true,
					maxParallel: role.maxParallelPerWorkItem,
				}),
			);
		}
		return bindings;
	}

	private assertRoleConcurrency(
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
		maxParallel?: number,
	): void {
		if (!maxParallel || !this.deps.listRuns) return;
		const runs = this.deps.listRuns();
		const activeCount = runs.filter(
			(run) =>
				run.workItemId === workItemId &&
				run.roleName === roleName &&
				IN_FLIGHT_RUN_STATUSES.has(run.status),
		).length;
		if (activeCount >= maxParallel) {
			throw new WorkItemRoleError(`Role ${roleName} exceeds max parallel runs (${maxParallel})`);
		}
	}

	private assertWrkqTransitionAllowed(role: RoleDefinition, fromRaw: string, to: TaskState): void {
		const parsed = taskStateSchema.safeParse(fromRaw);
		if (!parsed.success) {
			throw new WorkItemTransitionError(`Invalid current task state: ${fromRaw}`);
		}
		const from = parsed.data;
		if (!role.allowedWrkqTransitions || role.allowedWrkqTransitions.length === 0) {
			return;
		}
		const allowed = role.allowedWrkqTransitions.some(
			(transition) => transition.from === from && transition.to === to,
		);
		if (!allowed) {
			throw new WorkItemTransitionError(
				`Role ${role.roleName} cannot transition task from ${from} to ${to}`,
			);
		}
	}

	private assertWrkqMutationAllowed(role: RoleDefinition, patch: WorkItemTaskPatch): void {
		const level = role.capabilities?.wrkqMutations ?? 'none';
		const hasComment = patch.comment !== undefined;
		const hasLabels = patch.labels !== undefined;
		const hasMeta = patch.meta !== undefined;
		const hasState = patch.state !== undefined;
		const hasFullOnly =
			patch.title !== undefined ||
			patch.description !== undefined ||
			patch.priority !== undefined ||
			patch.kind !== undefined ||
			patch.assignee_actor_uuid !== undefined ||
			patch.due_at !== undefined ||
			patch.start_at !== undefined ||
			patch.requested_by_project_id !== undefined ||
			patch.assigned_project_id !== undefined ||
			patch.resolution !== undefined;

		if (level === 'none') {
			throw new WorkItemMutationError(`Role ${role.roleName} cannot mutate WRKQ tasks`);
		}

		if (hasFullOnly && level !== 'full') {
			throw new WorkItemMutationError(`Role ${role.roleName} cannot apply full task patches`);
		}

		if (hasState && !['state_transitions', 'full'].includes(level)) {
			throw new WorkItemMutationError(`Role ${role.roleName} cannot change task state`);
		}

		if ((hasLabels || hasMeta) && !['labels', 'state_transitions', 'full'].includes(level)) {
			throw new WorkItemMutationError(`Role ${role.roleName} cannot edit labels or meta`);
		}
	}

	private assertRunHoldsLock(
		workItemId: WorkItemId,
		runId: RunId,
		resource: WorkItemLockRequest['resource'],
	): void {
		const locks = this.deps.lockManager.listActiveLocks({
			workItemId,
			resource,
			holderRunId: runId,
		});
		if (locks.length === 0) {
			throw new WorkItemLockRequiredError(
				`Run ${runId} must hold ${resource} lock to apply WRKQ patch`,
			);
		}
	}

	private async resolveAssigneeArg(
		dbPath: string,
		patch: WorkItemTaskPatch,
	): Promise<string | undefined> {
		if (patch.assignee_actor_uuid === undefined) return undefined;
		if (patch.assignee_actor_uuid === null) return '';
		const assigneeSlug = await resolveAssigneeSlug(
			this.deps.wrkqCli,
			dbPath,
			patch.assignee_actor_uuid,
		);
		if (assigneeSlug) {
			await ensureProjectActor(this.deps.wrkqCli, this.deps.actorDirectory, dbPath, assigneeSlug);
			return assigneeSlug;
		}
		return undefined;
	}

	private updateWorkItemCaches(workItemId: WorkItemId, task: WrkqCatTask): void {
		const patch = this.buildTaskCachePatch(task);
		this.deps.workItems.updateWorkItem(workItemId, {
			...patch,
			lastActivityAt: this.now(),
		});
	}

	private buildTaskCachePatch(
		task: WrkqCatTask,
	): Pick<WorkItem, 'taskStateCache' | 'taskEtagCache' | 'taskUpdatedAtMsCache'> {
		const taskUpdatedAtMs = this.parseWrkqTimestamp(task.updated_at);
		return {
			taskStateCache: taskStateSchema.parse(task.state),
			taskEtagCache: task.etag,
			taskUpdatedAtMsCache: taskUpdatedAtMs ?? undefined,
		};
	}

	private parseWrkqTimestamp(value: string | null | undefined): number | undefined {
		if (!value) return undefined;
		const parsed = Date.parse(value);
		return Number.isNaN(parsed) ? undefined : parsed;
	}

	private async fetchTaskBySource(sourceRef: WorkItemSourceRef): Promise<WrkqCatTask | null> {
		try {
			return await fetchTaskByRef(this.deps.wrkqCli, sourceRef.dbPath, sourceRef.taskUuid);
		} catch (err) {
			if (err instanceof WrkqCliError) {
				throw mapCliError(err);
			}
			throw err;
		}
	}

	private appendEvent(
		workItemId: WorkItemId,
		runId: RunId | undefined,
		type: string,
		payload?: Record<string, unknown>,
	): void {
		if (!this.deps.workItemEvents) return;
		try {
			this.deps.workItemEvents.appendEvent({
				workItemId,
				runId,
				type,
				payload,
			});
		} catch (err) {
			log.warn('work_item.event.failed', {
				message: 'Failed to append work item event',
				trace: { runId },
				data: { workItemId, type },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
		}
	}

	private now(): number {
		return this.deps.now ? this.deps.now() : Date.now();
	}
}
