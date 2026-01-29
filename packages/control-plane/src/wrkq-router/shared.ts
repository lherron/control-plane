import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
	type BatchTriageBlockedItem,
	type BatchTriageResponse,
	type BatchTriageSkippedItem,
	type BatchTriageStartedItem,
	type ContainerNode,
	type ProjectTaskListItem,
	type RunDetail,
	type TaskComment,
	type TaskDetail,
	type TaskRelationWithTasks,
	type TaskRunStatus,
	ackTasksRequestSchema,
	actorRoleSchema,
	batchTriageRequestSchema,
	batchTriageResponseSchema,
	containerDetailResponseSchema,
	containersTreeResponseSchema,
	createCommentRequestSchema,
	createContainerRequestSchema,
	createTaskRelationRequestSchema,
	createTaskRequestSchema,
	createWrkqActorRequestSchema,
	crossProjectContainersTreeSchema,
	crossProjectTaskMoveRequestSchema,
	crossProjectTaskMoveResponseSchema,
	crossProjectTasksResponseSchema,
	projectTasksResponseSchema,
	restoreTaskRequestSchema,
	syncExportRequestSchema,
	syncImportResponseSchema,
	taskCommentsResponseSchema,
	taskDetailResponseSchema,
	taskKindSchema,
	taskListQuerySchema,
	taskProjectsResponseSchema,
	taskRelationsResponseSchema,
	taskRunStatusSchema,
	taskStateSchema,
	triageWrkqRequestSchema,
	triageWrkqResponseSchema,
	updateTaskRequestSchema,
	updateWrkqActorRequestSchema,
	wrkqActorResponseSchema,
	wrkqActorsResponseSchema,
	wrkqApiErrorSchema,
} from '@lherron/shared';
import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import type { WrkqIndexServiceDb } from '../db/repositories/wrkq-index-service.js';
import type {
	IProjectRepository,
	IRunHistoryRepository,
	ISessionRepository,
	IWorkItemRepository,
	IWrkqActorDirectory,
} from '../repository-interfaces.js';
import type { RunManager } from '../run-manager.js';
import { type WrkqCli, WrkqCliError } from '../services/wrkq-cli.js';
import {
	WrkqConflictError,
	WrkqDbUnavailableError,
	WrkqNotFoundError,
	WrkqNotSupportedError,
	getCanonicalWrkqDbPath,
	getWrkqEnabledProjects,
	getWrkqProject,
	parseLabels,
	parseMeta,
	resolveWrkqDbPath,
} from '../services/wrkq-utils.js';
import type { WrkqWriteQueue } from '../services/wrkq-write-queue.js';
import type { SessionBackendRouter } from '../session-backend-router.js';
import type { WorkItemCoordinator } from '../work-items/coordinator.js';

export interface WrkqRouterDeps {
	registry: IProjectRepository;
	authToken: string;
	wrkqCli: WrkqCli;
	actorDirectory?: IWrkqActorDirectory;
	index?: WrkqIndexServiceDb;
	writeQueue?: WrkqWriteQueue;
	stateDir: string;
	runs?: RunManager;
	runHistory?: IRunHistoryRepository;
	sessionBackends?: SessionBackendRouter;
	sessionRepo?: ISessionRepository;
	// Work-item integration (optional for backwards compatibility)
	workItems?: IWorkItemRepository;
	workItemCoordinator?: WorkItemCoordinator;
}

export const ACTOR_CACHE_TTL_MS = 30_000;
export const execFileAsync = promisify(execFile);

export function resolveActor(req: Request): string {
	return (req.headers['x-wrkq-actor'] as string) || process.env.WRKQ_ACTOR || 'codex-agent';
}

export function getParam(req: Request, key: string): string {
	const value = req.params[key];
	if (Array.isArray(value)) return value[0] ?? '';
	return value ?? '';
}

export const asyncHandler =
	(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
	(req: Request, res: Response, next: NextFunction) =>
		Promise.resolve(fn(req, res, next)).catch(next);

// ============================================================================
// CLI SHAPES
// ============================================================================

export type WrkqFindEntry = {
	type: 'task' | 'container';
	uuid: string;
	id: string;
	slug: string;
	title: string;
	path: string;
	state?: string;
	priority?: number;
	kind?: string;
	due_at?: string | null;
	updated_at?: string | null;
	etag?: number;
	requested_by_project_id?: string | null;
	assigned_project_id?: string | null;
	acknowledged_at?: string | null;
	resolution?: string | null;
	cp_project_id?: string | null;
	cp_run_id?: string | null;
	cp_session_id?: string | null;
	cp_work_item_id?: string | null;
	sdk_session_id?: string | null;
	run_status?: string | null;
};

export type WrkqCatTaskRelation = {
	direction: 'outgoing' | 'incoming';
	kind: string;
	task_id: string;
	task_uuid: string;
	task_slug: string;
	task_title: string;
	task_state?: string;
	created_at: string;
	created_by_id?: string;
};

export type WrkqCatTask = {
	uuid: string;
	id: string;
	slug: string;
	title: string;
	state: string;
	priority: number;
	kind: string;
	parent_task_uuid?: string | null;
	assignee_actor_uuid?: string | null;
	assignee?: string | null;
	start_at?: string | null;
	due_at?: string | null;
	labels?: string | string[];
	meta?: string | Record<string, unknown> | null;
	description?: string;
	specification?: string;
	etag: number;
	created_at: string;
	updated_at: string;
	completed_at?: string | null;
	archived_at?: string | null;
	deleted_at?: string | null;
	requested_by_project_id?: string | null;
	assigned_project_id?: string | null;
	acknowledged_at?: string | null;
	resolution?: string | null;
	cp_project_id?: string | null;
	cp_run_id?: string | null;
	cp_session_id?: string | null;
	cp_work_item_id?: string | null;
	sdk_session_id?: string | null;
	run_status?: string | null;
	project_uuid: string;
	project_id: string;
	created_by?: string;
	updated_by?: string;
	relations?: WrkqCatTaskRelation[];
};

export type WrkqCommentRow = {
	uuid: string;
	id: string;
	task_uuid: string;
	actor_slug: string;
	actor_role: string;
	body: string;
	meta?: string | Record<string, unknown> | null;
	created_at: string;
	updated_at?: string | null;
};

export type WrkqRelationRow = {
	direction: 'outgoing' | 'incoming';
	kind: string;
	task_id: string;
	task_uuid: string;
	task_slug: string;
	task_title: string;
	created_at: string;
	created_by_id?: string;
};

export type WrkqActorRow = {
	uuid: string;
	id: string;
	slug: string;
	role: string;
	display_name?: string;
};

// ============================================================================
// HELPERS
// ============================================================================

export function normalizeDate(value: string | null | undefined): string | null {
	if (!value) return null;
	const trimmed = value.trim();
	return trimmed ? trimmed : null;
}

export function normalizeRunStatus(value: string | null | undefined): TaskRunStatus | null {
	if (!value) return null;
	const parsed = taskRunStatusSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

export function normalizeMeta(value: unknown): Record<string, unknown> {
	const parsed = parseMeta(value);
	return parsed ?? {};
}

export function buildMetaArg(meta: Record<string, unknown> | null | undefined): string[] {
	if (!meta || Object.keys(meta).length === 0) return [];
	return ['--meta', JSON.stringify(meta)];
}

export function mapRunStatus(value?: string | null): TaskRunStatus | null {
	if (!value) return null;
	if (value === 'queued') return 'queued';
	if (value === 'running' || value === 'injecting' || value === 'awaiting_permission') {
		return 'running';
	}
	if (value === 'completed') return 'completed';
	if (value === 'failed') return 'failed';
	if (value === 'cancelled') return 'cancelled';
	if (value === 'timed_out') return 'timed_out';
	return null;
}

export type TriageStatus = 'queued' | 'running' | 'completed' | 'failed';

export function normalizeTriageStatus(value?: string | null): TriageStatus | null {
	if (!value) return null;
	if (value === 'queued') return 'queued';
	if (value === 'running') return 'running';
	if (value === 'completed') return 'completed';
	if (value === 'failed') return 'failed';
	return null;
}

export function projectRootPath(projectId: string): string {
	return projectId;
}

export const ensuredProjectRoots = new Set<string>();
export const SYSTEM_ACTOR_SLUG = 'control-plane';

export const ASYNC_TRIAGE_POLL_MS = 1000;
export const ASYNC_TRIAGE_MAX_WAIT_MS = 10 * 60 * 1000;
export const ASYNC_TRIAGE_COMMENT_MAX_CHARS = 8000;
export const NON_ARCHIVED_TASK_STATES = [
	'idea',
	'draft',
	'open',
	'in_progress',
	'blocked',
	'completed',
	'cancelled',
] as const;
export const NON_ARCHIVED_TASK_STATE_SET = new Set(NON_ARCHIVED_TASK_STATES);

export function resolveFindStates(filter: string[]): string[] {
	const base = filter.length ? filter : NON_ARCHIVED_TASK_STATES;
	const resolved = new Set<string>();
	for (const state of base) {
		if (NON_ARCHIVED_TASK_STATE_SET.has(state as (typeof NON_ARCHIVED_TASK_STATES)[number])) {
			resolved.add(state);
		}
	}
	return [...resolved];
}

export async function ensureProjectRoot(
	wrkqCli: WrkqCli,
	actorDirectory: IWrkqActorDirectory | undefined,
	dbPath: string,
	projectId: string,
): Promise<void> {
	const key = `${dbPath}::${projectId}`;
	if (ensuredProjectRoots.has(key)) return;
	const rootPath = projectRootPath(projectId);
	try {
		await ensureProjectActor(wrkqCli, actorDirectory, dbPath, SYSTEM_ACTOR_SLUG);
		await wrkqCli.runText(['mkdir', '-p', `${rootPath}/inbox`], {
			dbPath,
			actor: SYSTEM_ACTOR_SLUG,
		});
		ensuredProjectRoots.add(key);
	} catch (err) {
		if (err instanceof WrkqCliError) {
			throw mapCliError(err);
		}
		throw err;
	}
}

export function isInProjectPath(path: string, root: string): boolean {
	return path === root || path.startsWith(`${root}/`);
}

export function stripProjectPrefix(path: string, root: string): string {
	if (path === root) return '';
	if (path.startsWith(`${root}/`)) return path.slice(root.length + 1);
	return path;
}

export function applyProjectPrefix(path: string, root: string): string {
	if (!path) return root;
	return isInProjectPath(path, root) ? path : `${root}/${path}`;
}

export function parseGlobalTaskId(globalTaskId: string): { projectId: string; taskId: string } {
	const idx = globalTaskId.indexOf(':');
	if (idx <= 0 || idx === globalTaskId.length - 1) {
		throw new WrkqNotFoundError('Invalid global task id');
	}
	return {
		projectId: globalTaskId.slice(0, idx),
		taskId: globalTaskId.slice(idx + 1),
	};
}

export const actorCache = new Map<
	string,
	{
		fetchedAt: number;
		bySlug: Map<string, WrkqActorRow>;
		byUuid: Map<string, WrkqActorRow>;
	}
>();

export async function getActorMaps(wrkqCli: WrkqCli, dbPath: string) {
	const cached = actorCache.get(dbPath);
	const now = Date.now();
	if (cached && now - cached.fetchedAt < ACTOR_CACHE_TTL_MS) {
		return cached;
	}
	const rows = (await wrkqCli.runAdmJson(['actors', 'ls'], { dbPath })) as WrkqActorRow[] | null;
	const actors = rows ?? [];
	const bySlug = new Map(actors.map((actor) => [actor.slug, actor]));
	const byUuid = new Map(actors.map((actor) => [actor.uuid, actor]));
	const next = { fetchedAt: now, bySlug, byUuid };
	actorCache.set(dbPath, next);
	return next;
}

export function mapAssignee(
	detail: WrkqCatTask | undefined,
	actorMaps: { bySlug: Map<string, WrkqActorRow>; byUuid: Map<string, WrkqActorRow> },
): ProjectTaskListItem['assignee'] {
	const assigneeSlug = detail?.assignee ?? null;
	const assigneeUuid = detail?.assignee_actor_uuid ?? null;
	const assigneeBySlug = assigneeSlug ? (actorMaps.bySlug.get(assigneeSlug) ?? null) : null;
	const assigneeByUuid = assigneeUuid ? (actorMaps.byUuid.get(assigneeUuid) ?? null) : null;
	if (!assigneeBySlug && !assigneeByUuid && !assigneeUuid && !assigneeSlug) return null;
	return {
		uuid: assigneeByUuid?.uuid ?? assigneeUuid ?? assigneeBySlug?.uuid ?? '',
		slug: assigneeBySlug?.slug ?? assigneeByUuid?.slug ?? assigneeSlug ?? '',
		role: actorRoleSchema.parse(assigneeBySlug?.role ?? assigneeByUuid?.role ?? 'agent'),
	};
}

export function mapActorSlug(
	slug: string | undefined,
	actorMaps: { bySlug: Map<string, WrkqActorRow> },
): { slug: string; role: 'human' | 'agent' | 'system' } {
	const actor = slug ? actorMaps.bySlug.get(slug) : undefined;
	return {
		slug: slug ?? 'unknown',
		role: actorRoleSchema.parse(actor?.role ?? 'agent'),
	};
}

export async function fetchContainers(
	wrkqCli: WrkqCli,
	dbPath: string,
	projectPath?: string,
): Promise<WrkqFindEntry[]> {
	const data = (await wrkqCli.runJson(['find', '--type', 'p'], { dbPath })) as
		| WrkqFindEntry[]
		| null;
	const entries = data ?? [];
	if (!projectPath) return entries;
	return entries.filter((entry) => isInProjectPath(entry.path, projectPath));
}

export async function fetchTasks(
	wrkqCli: WrkqCli,
	dbPath: string,
	projectPath?: string,
	states?: string[],
): Promise<WrkqFindEntry[]> {
	let entries: WrkqFindEntry[] = [];
	if (states) {
		const uniqueStates = [...new Set(states)];
		if (uniqueStates.length === 0) return [];
		const results = await Promise.all(
			uniqueStates.map(async (state) => {
				const data = (await wrkqCli.runJson(['find', '--state', state], { dbPath })) as
					| WrkqFindEntry[]
					| null;
				return data ?? [];
			}),
		);
		entries = results.flat();
	} else {
		const data = (await wrkqCli.runJson(['find'], { dbPath })) as WrkqFindEntry[] | null;
		entries = data ?? [];
	}
	if (!projectPath) return entries;
	return entries.filter((entry) => isInProjectPath(entry.path, projectPath));
}

export async function fetchArchivedTasks(
	wrkqCli: WrkqCli,
	dbPath: string,
	projectPath?: string,
): Promise<WrkqFindEntry[]> {
	const data = (await wrkqCli.runJson(['find', '--state', 'archived'], { dbPath })) as
		| WrkqFindEntry[]
		| null;
	const entries = data ?? [];
	if (!projectPath) return entries;
	return entries.filter((entry) => isInProjectPath(entry.path, projectPath));
}

export async function fetchDeletedTasks(
	wrkqCli: WrkqCli,
	dbPath: string,
	projectPath?: string,
): Promise<WrkqFindEntry[]> {
	const data = (await wrkqCli.runJson(['find', '--state', 'deleted'], { dbPath })) as
		| WrkqFindEntry[]
		| null;
	const entries = data ?? [];
	if (!projectPath) return entries;
	return entries.filter((entry) => isInProjectPath(entry.path, projectPath));
}

export async function fetchTaskByRef(
	wrkqCli: WrkqCli,
	dbPath: string,
	ref: string,
): Promise<WrkqCatTask | null> {
	try {
		// wrkq cat accepts UUID and finds task regardless of state
		const data = (await wrkqCli.runJson(['cat', ref], { dbPath })) as WrkqCatTask[] | null;
		return data?.[0] ?? null;
	} catch (err) {
		if (err instanceof WrkqCliError) {
			const mapped = mapCliError(err);
			if (mapped instanceof WrkqNotFoundError) return null;
		}
		throw err;
	}
}

// UUID regex: 8-4-4-4-12 hex format
export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Task ID regex: T-NNNNN format
export const TASK_ID_REGEX = /^T-\d{5}$/;

/**
 * Resolve a task reference to a valid wrkq identifier.
 * Accepts:
 * - Task ID (T-xxxxx format)
 * - UUID
 * - Path (contains /)
 * - Slug (bare slug, will be resolved via find --slug-glob within project scope)
 *
 * Returns the resolved reference (task ID) or null if not found.
 */
export async function resolveTaskRef(
	wrkqCli: WrkqCli,
	dbPath: string,
	ref: string,
	projectPath: string,
): Promise<string | null> {
	// If it's a T-xxxxx ID, UUID, or path, use it directly
	if (TASK_ID_REGEX.test(ref) || UUID_REGEX.test(ref) || ref.includes('/')) {
		return ref;
	}

	// Treat as a bare slug - search for it within the project scope
	try {
		const data = (await wrkqCli.runJson(
			['find', projectPath, '--slug-glob', ref, '--type', 't', '--state', 'all'],
			{ dbPath },
		)) as WrkqFindEntry[] | null;
		const matches = data ?? [];

		if (matches.length === 0) {
			return null;
		}

		// If exactly one match, return its ID
		if (matches.length === 1) {
			return matches[0].id;
		}

		// Multiple matches - try to find an exact slug match
		const exactMatch = matches.find((m) => m.slug === ref);
		if (exactMatch) {
			return exactMatch.id;
		}

		// Return the first match (most recently updated due to find default ordering)
		return matches[0].id;
	} catch {
		return null;
	}
}

// Find a task by UUID regardless of state (used to check if UUID exists in destination for cross-project move)
export async function findTaskByUuid(
	wrkqCli: WrkqCli,
	dbPath: string,
	uuid: string,
): Promise<WrkqCatTask | null> {
	return fetchTaskByRef(wrkqCli, dbPath, uuid);
}

export async function findTaskByPath(
	wrkqCli: WrkqCli,
	dbPath: string,
	path: string,
): Promise<WrkqCatTask | null> {
	return fetchTaskByRef(wrkqCli, dbPath, path);
}

export function buildContainerMaps(containers: WrkqFindEntry[]) {
	const byPath = new Map(containers.map((c) => [c.path, c]));
	const byId = new Map(containers.map((c) => [c.id, c]));
	const byUuid = new Map(containers.map((c) => [c.uuid, c]));
	return { byPath, byId, byUuid };
}

export function buildContainerTree(
	containers: WrkqFindEntry[],
	tasks: WrkqFindEntry[],
): ContainerNode[] {
	const containerByPath = new Map(containers.map((c) => [c.path, c]));
	const counts = new Map<string, { open: number; total: number }>();

	for (const task of tasks) {
		if (task.type !== 'task') continue;
		const containerPath = task.path.split('/').slice(0, -1).join('/');
		const current = counts.get(containerPath) ?? { open: 0, total: 0 };
		current.total += 1;
		if (['open', 'in_progress', 'blocked'].includes(task.state ?? '')) {
			current.open += 1;
		}
		counts.set(containerPath, current);
	}

	const nodes = new Map<string, ContainerNode>();
	const roots: ContainerNode[] = [];

	for (const container of containers) {
		const parentPath = container.path.split('/').slice(0, -1).join('/');
		const parent = parentPath ? containerByPath.get(parentPath) : null;
		const count = counts.get(container.path) ?? { open: 0, total: 0 };
		nodes.set(container.uuid, {
			uuid: container.uuid,
			id: container.id,
			slug: container.slug,
			title: container.title,
			path: container.path,
			parent_uuid: parent?.uuid ?? null,
			kind: parent ? 'feature' : 'project',
			sort_index: 0,
			section_uuid: null,
			etag: container.etag ?? 1,
			open_task_count: count.open,
			total_task_count: count.total,
			children: [],
		});
	}

	nodes.forEach((node) => {
		if (node.parent_uuid && nodes.has(node.parent_uuid)) {
			nodes.get(node.parent_uuid)?.children.push(node);
		} else {
			roots.push(node);
		}
	});

	nodes.forEach((node) => {
		node.children.sort((a, b) => a.path.localeCompare(b.path));
	});
	roots.sort((a, b) => a.path.localeCompare(b.path));

	const rollup = (node: ContainerNode) => {
		let open = node.open_task_count;
		let total = node.total_task_count;
		node.children.forEach((child) => {
			const counts = rollup(child);
			open += counts.open;
			total += counts.total;
		});
		node.open_task_count = open;
		node.total_task_count = total;
		return { open, total };
	};

	roots.forEach((root) => rollup(root));
	return roots;
}

export function stripContainerPrefix(node: ContainerNode, root: string): ContainerNode {
	return {
		...node,
		path: stripProjectPrefix(node.path, root) || node.path,
		children: node.children.map((child) => stripContainerPrefix(child, root)),
	};
}

export function pruneProjectRoot(containers: ContainerNode[], root: string): ContainerNode[] {
	const rootNode = containers.find((node) => node.path === root);
	const next = rootNode ? rootNode.children : containers;
	return next.map((node) => stripContainerPrefix(node, root));
}

export async function fetchTaskDetails(
	wrkqCli: WrkqCli,
	dbPath: string,
	ids: string[],
): Promise<WrkqCatTask[]> {
	const results: WrkqCatTask[] = [];
	const chunkSize = 40;
	for (let i = 0; i < ids.length; i += chunkSize) {
		const chunk = ids.slice(i, i + chunkSize);
		if (chunk.length === 0) continue;
		const data = (await wrkqCli.runNdjson(['cat', ...chunk], { dbPath })) as WrkqCatTask[];
		results.push(...data);
	}
	return results;
}

export type SortableTask = {
	due_at?: string | null;
	updated_at?: string | null;
	priority?: number;
};

export function sortTasks<T extends SortableTask>(
	tasks: T[],
	query: z.infer<typeof taskListQuerySchema>,
): T[] {
	const dir = query.direction === 'desc' ? -1 : 1;
	return [...tasks].sort((a, b) => {
		if (query.sort === 'priority') {
			const aPriority = a.priority ?? 3;
			const bPriority = b.priority ?? 3;
			if (aPriority !== bPriority) return (aPriority - bPriority) * dir;
			return new Date(b.updated_at ?? 0).getTime() - new Date(a.updated_at ?? 0).getTime();
		}
		if (query.sort === 'due') {
			const aDue = a.due_at ? new Date(a.due_at).getTime() : Number.POSITIVE_INFINITY;
			const bDue = b.due_at ? new Date(b.due_at).getTime() : Number.POSITIVE_INFINITY;
			return (aDue - bDue) * dir;
		}
		return (new Date(a.updated_at ?? 0).getTime() - new Date(b.updated_at ?? 0).getTime()) * dir;
	});
}

export function truncateDescriptionToLines(
	text: string | undefined,
	maxLines?: number,
): string | undefined {
	if (!text) return undefined;
	if (maxLines === undefined) return text;
	const lines = text.split('\n').slice(0, maxLines);
	return lines.join('\n') || undefined;
}

export function truncateSpecificationToLines(
	text: string | undefined,
	maxLines?: number,
): string | undefined {
	if (!text) return undefined;
	if (maxLines === undefined) return text;
	const lines = text.split('\n').slice(0, maxLines);
	return lines.join('\n') || undefined;
}

export async function listProjectTasks(
	wrkqCli: WrkqCli,
	registry: IProjectRepository,
	projectId: string,
	query: z.infer<typeof taskListQuerySchema>,
): Promise<ProjectTaskListItem[]> {
	const project = getWrkqProject(registry, projectId);
	const dbPath = resolveWrkqDbPath(project);
	const rootPath = projectRootPath(project.projectId);
	const findStates = resolveFindStates(query.filter);
	const [containers, tasks, archived, deleted] = await Promise.all([
		fetchContainers(wrkqCli, dbPath, rootPath),
		fetchTasks(wrkqCli, dbPath, rootPath, findStates),
		fetchArchivedTasks(wrkqCli, dbPath, rootPath),
		fetchDeletedTasks(wrkqCli, dbPath, rootPath),
	]);
	const allTasks = [...tasks, ...archived, ...deleted].filter((entry) => entry.type === 'task');
	const filtered = query.filter.length
		? allTasks.filter((task) =>
				task.state ? query.filter.includes(task.state as (typeof query.filter)[number]) : false,
			)
		: allTasks;
	const sorted = sortTasks(filtered, query).slice(0, query.limit);
	const details = await fetchTaskDetails(
		wrkqCli,
		dbPath,
		sorted.map((task) => task.uuid),
	);
	const detailMap = new Map(details.map((task) => [task.uuid, task]));
	const containerMaps = buildContainerMaps(containers);
	const actorMaps = await getActorMaps(wrkqCli, dbPath);

	// States that no longer block (completed tasks don't block anymore)
	const COMPLETED_STATES = new Set(['completed', 'archived', 'deleted']);

	// Collect all unique blocker task IDs to fetch their current state
	const allBlockerIds = new Set<string>();
	for (const task of sorted) {
		const detail = detailMap.get(task.uuid);
		const incomingBlocks = (detail?.relations ?? []).filter(
			(rel) => rel.direction === 'incoming' && rel.kind === 'blocks',
		);
		for (const rel of incomingBlocks) {
			allBlockerIds.add(rel.task_id);
		}
	}

	// Batch fetch current state of all blocking tasks
	const blockerDetails = await fetchTaskDetails(wrkqCli, dbPath, [...allBlockerIds]);
	const blockerStateMap = new Map(blockerDetails.map((t) => [t.id, t.state]));

	// Determine if description should be included
	const includeDescription =
		query.includeDescriptionLines !== undefined || query.includeDescription;

	// Determine if specification should be included
	const includeSpecification =
		query.includeSpecificationLines !== undefined || query.includeSpecification;

	return sorted.map((task) => {
		const detail = detailMap.get(task.uuid);
		const containerPath = task.path.split('/').slice(0, -1).join('/');
		const container = containerMaps.byPath.get(containerPath);
		const relativeContainerPath = stripProjectPrefix(container?.path ?? containerPath, rootPath);

		// Build blocked_by from incoming "blocks" relations
		// Filter out completed/archived/deleted tasks (they no longer block)
		// Use fresh state from blockerStateMap for accurate filtering
		const incomingBlocks = (detail?.relations ?? []).filter(
			(rel) => rel.direction === 'incoming' && rel.kind === 'blocks',
		);
		const blockedBy = incomingBlocks
			.filter((rel) => {
				const currentState = blockerStateMap.get(rel.task_id) ?? rel.task_state;
				return !currentState || !COMPLETED_STATES.has(currentState);
			})
			.map((rel) => ({
				uuid: rel.task_uuid,
				id: rel.task_id,
				slug: rel.task_slug,
				title: rel.task_title,
				state: taskStateSchema.parse(blockerStateMap.get(rel.task_id) ?? rel.task_state ?? 'open'),
			}));

		return {
			uuid: task.uuid,
			id: task.id,
			slug: task.slug,
			title: task.title,
			state: taskStateSchema.parse(task.state ?? detail?.state ?? 'open'),
			priority: Number(detail?.priority ?? task.priority ?? 3),
			kind: taskKindSchema.parse(detail?.kind ?? task.kind ?? 'task'),
			parent_task_uuid: detail?.parent_task_uuid ?? null,
			assignee: mapAssignee(detail, actorMaps),
			due_at: normalizeDate(detail?.due_at ?? task.due_at),
			labels: parseLabels(detail?.labels),
			meta: normalizeMeta(detail?.meta),
			updated_at: detail?.updated_at ?? task.updated_at ?? new Date().toISOString(),
			etag: Number(detail?.etag ?? task.etag ?? 1),
			requested_by_project_id:
				detail?.requested_by_project_id ?? task.requested_by_project_id ?? null,
			assigned_project_id: detail?.assigned_project_id ?? task.assigned_project_id ?? null,
			acknowledged_at: normalizeDate(detail?.acknowledged_at ?? task.acknowledged_at),
			resolution: detail?.resolution ?? task.resolution ?? null,
			cp_project_id: detail?.cp_project_id ?? task.cp_project_id ?? null,
			cp_run_id: detail?.cp_run_id ?? task.cp_run_id ?? null,
			cp_session_id: detail?.cp_session_id ?? task.cp_session_id ?? null,
			cp_work_item_id: detail?.cp_work_item_id ?? task.cp_work_item_id ?? null,
			sdk_session_id: detail?.sdk_session_id ?? task.sdk_session_id ?? null,
			run_status: normalizeRunStatus(detail?.run_status ?? task.run_status),
			blocked_by: blockedBy,
			project: {
				uuid: container?.uuid ?? '',
				id: container?.id ?? '',
				slug: container?.slug ?? '',
				title: container?.title ?? container?.slug ?? '',
				path: relativeContainerPath,
			},
			...(includeDescription
				? {
						description: truncateDescriptionToLines(
							detail?.description,
							query.includeDescriptionLines,
						),
					}
				: {}),
			...(includeSpecification
				? {
						specification: truncateSpecificationToLines(
							detail?.specification,
							query.includeSpecificationLines,
						),
					}
				: {}),
		};
	});
}

export async function fetchTaskSummary(
	wrkqCli: WrkqCli,
	dbPath: string,
	taskId: string,
): Promise<{ uuid: string; id: string; slug: string; title: string; state: string } | null> {
	const data = (await wrkqCli.runJson(['cat', taskId], { dbPath })) as WrkqCatTask[] | null;
	const task = data?.[0];
	if (!task) return null;
	return {
		uuid: task.uuid,
		id: task.id,
		slug: task.slug,
		title: task.title,
		state: task.state,
	};
}

export async function fetchTaskDetail(
	wrkqCli: WrkqCli,
	registry: IProjectRepository,
	projectId: string,
	taskId: string,
): Promise<TaskDetail | null> {
	const project = getWrkqProject(registry, projectId);
	const dbPath = resolveWrkqDbPath(project);
	const rootPath = projectRootPath(project.projectId);

	// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
	const resolvedRef = await resolveTaskRef(wrkqCli, dbPath, taskId, rootPath);
	if (!resolvedRef) return null;

	const data = (await wrkqCli.runJson(['cat', resolvedRef], { dbPath })) as WrkqCatTask[] | null;
	const task = data?.[0];
	if (!task) return null;
	const [containers, actorMaps] = await Promise.all([
		fetchContainers(wrkqCli, dbPath, rootPath),
		getActorMaps(wrkqCli, dbPath),
	]);
	const containerMaps = buildContainerMaps(containers);
	const projectContainer =
		containerMaps.byUuid.get(task.project_uuid) ?? containerMaps.byId.get(task.project_id);
	if (!projectContainer) return null;
	if (projectContainer && !isInProjectPath(projectContainer.path, rootPath)) {
		return null;
	}
	const taskPath = projectContainer ? `${projectContainer.path}/${task.slug}` : task.slug;
	const relativeTaskPath = stripProjectPrefix(taskPath, rootPath) || task.slug;
	const relativeProjectPath = projectContainer
		? stripProjectPrefix(projectContainer.path, rootPath)
		: rootPath;
	const parentTask = task.parent_task_uuid
		? await fetchTaskSummary(wrkqCli, dbPath, task.parent_task_uuid)
		: null;
	const subtasks = (await wrkqCli.runJson(['find', '--parent-task', task.id], { dbPath })) as
		| WrkqFindEntry[]
		| null;
	const subtaskRefs = (subtasks ?? [])
		.filter((entry) => entry.type === 'task')
		.map((entry) => ({
			uuid: entry.uuid,
			id: entry.id,
			slug: entry.slug,
			title: entry.title,
			state: taskStateSchema.parse(entry.state ?? 'open'),
			priority: Number(entry.priority ?? 3),
		}));

	// Build blocked_by array from incoming "blocks" relations
	// Filter out completed/archived/deleted tasks (they no longer block)
	const COMPLETED_STATES = new Set(['completed', 'archived', 'deleted']);
	const incomingBlocks = (task.relations ?? []).filter(
		(rel) => rel.direction === 'incoming' && rel.kind === 'blocks',
	);
	const blockedByRefs: { uuid: string; id: string; slug: string; title: string; state: string }[] =
		[];
	for (const rel of incomingBlocks) {
		const blocker = await fetchTaskSummary(wrkqCli, dbPath, rel.task_id);
		if (blocker && !COMPLETED_STATES.has(blocker.state)) {
			blockedByRefs.push({
				uuid: blocker.uuid,
				id: blocker.id,
				slug: blocker.slug,
				title: blocker.title,
				state: blocker.state,
			});
		}
	}

	const createdBy = mapActorSlug(task.created_by, actorMaps);
	const updatedBy = mapActorSlug(task.updated_by, actorMaps);
	const assignee = mapAssignee(task, actorMaps);

	return {
		uuid: task.uuid,
		id: task.id,
		slug: task.slug,
		title: task.title,
		state: taskStateSchema.parse(task.state),
		priority: Number(task.priority),
		kind: taskKindSchema.parse(task.kind),
		parent_task: parentTask
			? {
					uuid: parentTask.uuid,
					id: parentTask.id,
					slug: parentTask.slug,
					title: parentTask.title,
				}
			: null,
		subtasks: subtaskRefs,
		blocked_by: blockedByRefs.map((ref) => ({
			uuid: ref.uuid,
			id: ref.id,
			slug: ref.slug,
			title: ref.title,
			state: taskStateSchema.parse(ref.state),
		})),
		assignee,
		start_at: normalizeDate(task.start_at),
		due_at: normalizeDate(task.due_at),
		labels: parseLabels(task.labels),
		meta: normalizeMeta(task.meta),
		description: task.description ?? '',
		specification: task.specification ?? '',
		etag: Number(task.etag),
		created_at: task.created_at,
		updated_at: task.updated_at,
		completed_at: normalizeDate(task.completed_at),
		archived_at: normalizeDate(task.archived_at),
		deleted_at: normalizeDate(task.deleted_at),
		requested_by_project_id: task.requested_by_project_id ?? null,
		assigned_project_id: task.assigned_project_id ?? null,
		acknowledged_at: normalizeDate(task.acknowledged_at),
		resolution: task.resolution ?? null,
		cp_project_id: task.cp_project_id ?? null,
		cp_run_id: task.cp_run_id ?? null,
		cp_session_id: task.cp_session_id ?? null,
		cp_work_item_id: task.cp_work_item_id ?? null,
		sdk_session_id: task.sdk_session_id ?? null,
		run_status: normalizeRunStatus(task.run_status),
		path: relativeTaskPath,
		project: {
			uuid: projectContainer?.uuid ?? task.project_uuid,
			id: projectContainer?.id ?? task.project_id,
			slug: projectContainer?.slug ?? project.projectId,
			title: projectContainer?.title ?? project.projectId,
			path: relativeProjectPath,
		},
		created_by: createdBy,
		updated_by: updatedBy,
		global_task_id: `${projectId}:${task.id}`,
	};
}

export async function listTaskRelations(
	wrkqCli: WrkqCli,
	dbPath: string,
	taskId: string,
): Promise<{ outgoing: TaskRelationWithTasks[]; incoming: TaskRelationWithTasks[] }> {
	const relRows = (await wrkqCli.runJson(['relation', 'ls', taskId], { dbPath })) as
		| WrkqRelationRow[]
		| null;
	const relations = relRows ?? [];
	const current = await fetchTaskSummary(wrkqCli, dbPath, taskId);
	if (!current) throw new WrkqNotFoundError('Task not found');

	const summaries = new Map<
		string,
		{ uuid: string; id: string; slug: string; title: string; state: string }
	>();
	const getSummary = async (id: string) => {
		if (summaries.has(id)) return summaries.get(id)!;
		const summary = await fetchTaskSummary(wrkqCli, dbPath, id);
		if (!summary) return null;
		summaries.set(id, summary);
		return summary;
	};

	const outgoing: TaskRelationWithTasks[] = [];
	const incoming: TaskRelationWithTasks[] = [];

	for (const relation of relations) {
		const other = await getSummary(relation.task_uuid ?? relation.task_id);
		if (!other) continue;
		if (relation.direction === 'outgoing') {
			outgoing.push({
				from_task: {
					uuid: current.uuid,
					id: current.id,
					slug: current.slug,
					title: current.title,
					state: taskStateSchema.parse(current.state),
				},
				to_task: {
					uuid: other.uuid,
					id: other.id,
					slug: other.slug,
					title: other.title,
					state: taskStateSchema.parse(other.state),
				},
				kind: relation.kind as TaskRelationWithTasks['kind'],
				meta: null,
				created_at: relation.created_at,
			});
		} else {
			incoming.push({
				from_task: {
					uuid: other.uuid,
					id: other.id,
					slug: other.slug,
					title: other.title,
					state: taskStateSchema.parse(other.state),
				},
				to_task: {
					uuid: current.uuid,
					id: current.id,
					slug: current.slug,
					title: current.title,
					state: taskStateSchema.parse(current.state),
				},
				kind: relation.kind as TaskRelationWithTasks['kind'],
				meta: null,
				created_at: relation.created_at,
			});
		}
	}

	return { outgoing, incoming };
}

export async function listTaskComments(
	wrkqCli: WrkqCli,
	dbPath: string,
	taskId: string,
): Promise<TaskComment[]> {
	const comments = (await wrkqCli.runJson(['comment', 'ls', taskId], { dbPath })) as
		| WrkqCommentRow[]
		| null;
	return (comments ?? []).map((comment) => ({
		uuid: comment.uuid,
		id: comment.id,
		task_uuid: comment.task_uuid,
		actor_slug: comment.actor_slug,
		actor_role: actorRoleSchema.parse(comment.actor_role),
		body: comment.body,
		meta: parseMeta(comment.meta),
		created_at: comment.created_at,
		updated_at: comment.updated_at ?? undefined,
	}));
}

export async function resolveAssigneeSlug(
	wrkqCli: WrkqCli,
	dbPath: string,
	assigneeActorUuid: string | null | undefined,
): Promise<string | null> {
	if (!assigneeActorUuid) return null;
	const actorMaps = await getActorMaps(wrkqCli, dbPath);
	return (
		actorMaps.byUuid.get(assigneeActorUuid)?.slug ??
		actorMaps.bySlug.get(assigneeActorUuid)?.slug ??
		assigneeActorUuid
	);
}

export async function ensureProjectActor(
	wrkqCli: WrkqCli,
	actorDirectory: IWrkqActorDirectory | undefined,
	dbPath: string,
	slug: string,
): Promise<WrkqActorRow | null> {
	const actorMaps = await getActorMaps(wrkqCli, dbPath);
	const existing = actorMaps.bySlug.get(slug);
	if (existing) return existing;
	const globalActor = actorDirectory?.getBySlug(slug);
	const role = globalActor?.role ?? 'agent';
	const displayName = globalActor?.display_name;
	try {
		await wrkqCli.runAdmText(
			['actors', 'add', slug, '--role', role, ...(displayName ? ['--name', displayName] : [])],
			{ dbPath },
		);
	} catch (err) {
		if (err instanceof WrkqCliError) {
			const message = `${err.stderr}\n${err.stdout}`.toLowerCase();
			if (!message.includes('unique constraint') && !message.includes('duplicate')) {
				throw mapCliError(err);
			}
		} else {
			throw err;
		}
	}
	actorCache.delete(dbPath);
	const refreshed = await getActorMaps(wrkqCli, dbPath);
	return refreshed.bySlug.get(slug) ?? null;
}

export async function ensureRequestActor(
	wrkqCli: WrkqCli,
	actorDirectory: IWrkqActorDirectory | undefined,
	dbPath: string,
	slug: string,
): Promise<void> {
	if (!actorDirectory) return;
	await ensureProjectActor(wrkqCli, actorDirectory, dbPath, slug);
}

export function mapCliError(err: WrkqCliError): Error {
	const message = `${err.stderr}\n${err.stdout}`.toLowerCase();
	if (
		message.includes('not found') ||
		message.includes('unknown task') ||
		message.includes('no such')
	) {
		return new WrkqNotFoundError('WRKQ resource not found');
	}
	if (message.includes('etag') || message.includes('if-match') || message.includes('modified')) {
		return new WrkqConflictError('Task has been modified');
	}
	if (message.includes('unique constraint') || message.includes('duplicate')) {
		// Distinguish between UUID and slug conflicts
		if (message.includes('tasks.uuid')) {
			return new WrkqConflictError('Task with this UUID already exists');
		}
		if (message.includes('tasks.id')) {
			return new WrkqConflictError('Task with this ID already exists');
		}
		return new WrkqConflictError('Task with this slug already exists');
	}
	if (message.includes('run "wrkq init"') || message.includes('database')) {
		return new WrkqDbUnavailableError('WRKQ database unavailable');
	}
	return err;
}

export function isUniqueUuidConflict(err: unknown): boolean {
	if (err instanceof WrkqCliError) {
		const message = `${err.stderr}\n${err.stdout}\n${err.message}`.toLowerCase();
		return message.includes('unique constraint') && message.includes('tasks.uuid');
	}
	if (err instanceof Error) {
		const message = err.message.toLowerCase();
		return message.includes('unique constraint') && message.includes('tasks.uuid');
	}
	return false;
}

export function isUniqueSlugConflict(err: unknown): boolean {
	if (err instanceof WrkqCliError) {
		const message = `${err.stderr}\n${err.stdout}\n${err.message}`.toLowerCase();
		// Slug conflict is any unique constraint that's NOT uuid or id
		if (message.includes('unique constraint') || message.includes('duplicate')) {
			return !message.includes('tasks.uuid') && !message.includes('tasks.id');
		}
		return false;
	}
	if (err instanceof Error) {
		const message = err.message.toLowerCase();
		if (message.includes('unique constraint')) {
			return !message.includes('tasks.uuid') && !message.includes('tasks.id');
		}
	}
	return false;
}

export function isUnknownFlagError(err: unknown): boolean {
	if (err instanceof WrkqCliError) {
		const message = `${err.stderr}\n${err.stdout}\n${err.message}`.toLowerCase();
		return message.includes('unknown flag') || message.includes('flag provided but not defined');
	}
	if (err instanceof Error) {
		const message = err.message.toLowerCase();
		return message.includes('unknown flag') || message.includes('flag provided but not defined');
	}
	return false;
}

export function isWrkqNotFound(err: unknown): boolean {
	if (err instanceof WrkqNotFoundError) return true;
	if (err instanceof WrkqCliError) {
		return mapCliError(err) instanceof WrkqNotFoundError;
	}
	return false;
}

export async function taskPathExists(
	wrkqCli: WrkqCli,
	dbPath: string,
	taskPath: string,
): Promise<boolean> {
	try {
		await wrkqCli.runJson(['cat', taskPath], { dbPath });
		return true;
	} catch (err) {
		if (isWrkqNotFound(err)) return false;
		throw err;
	}
}

export async function resolveUniqueTaskPath(
	wrkqCli: WrkqCli,
	dbPath: string,
	containerPath: string,
	baseSlug: string,
	suffixSeed: string,
): Promise<{ slug: string; path: string }> {
	const suffix = suffixSeed.toLowerCase();
	const candidates = [
		baseSlug,
		`${baseSlug}-${suffix}`,
		`${baseSlug}-${suffix}-2`,
		`${baseSlug}-${suffix}-3`,
		`${baseSlug}-${suffix}-4`,
	];

	for (const slug of candidates) {
		const path = `${containerPath}/${slug}`;
		if (!(await taskPathExists(wrkqCli, dbPath, path))) {
			return { slug, path };
		}
	}

	throw new WrkqConflictError('Unable to find unique task slug');
}

export async function withWriteQueue<T>(
	queue: WrkqWriteQueue | undefined,
	projectId: string,
	fn: () => Promise<T>,
) {
	if (!queue) return fn();
	return queue.enqueue(projectId, fn);
}

export async function createTempDir(stateDir: string, prefix: string): Promise<string> {
	const baseDir = join(stateDir || tmpdir(), 'wrkq-sync');
	await fs.mkdir(baseDir, { recursive: true });
	return fs.mkdtemp(join(baseDir, prefix));
}

export async function writeJson(path: string, data: unknown): Promise<void> {
	await fs.writeFile(path, JSON.stringify(data, null, 2), 'utf8');
}

export async function createTarball(sourceDir: string, archivePath: string): Promise<void> {
	await execFileAsync('tar', ['-czf', archivePath, '-C', sourceDir, '.']);
}

export async function extractTarball(archivePath: string, targetDir: string): Promise<void> {
	await execFileAsync('tar', ['-xzf', archivePath, '-C', targetDir]);
}

export async function copyDirIfExists(source: string, destination: string): Promise<void> {
	try {
		await fs.cp(source, destination, { recursive: true });
	} catch (err) {
		const code = (err as NodeJS.ErrnoException | null)?.code;
		if (code === 'ENOENT') return;
		throw err;
	}
}

export function parseJsonSafe(input: string): unknown | null {
	const trimmed = input.trim();
	if (!trimmed) return null;
	try {
		return JSON.parse(trimmed);
	} catch {
		return null;
	}
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function truncateForComment(value: string, maxChars: number): string {
	if (value.length <= maxChars) return value;
	return `${value.slice(0, Math.max(0, maxChars - 24))}\n\n[truncated]`;
}

export function stringifyToolOutput(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value === 'string') return value;
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

export function formatRunResult(detail: RunDetail): string {
	const status = detail.status ?? 'unknown';
	const header = `Async triage result (${detail.runId}, status: ${status})`;

	if (detail.response?.content) {
		return `${header}\n\n${detail.response.content}`;
	}

	const toolOutput =
		Array.isArray(detail.toolHistory) && detail.toolHistory.length > 0
			? stringifyToolOutput(detail.toolHistory[detail.toolHistory.length - 1]?.output)
			: undefined;

	if (detail.error) {
		const errorText =
			typeof detail.error === 'string'
				? detail.error
				: (detail.error.message ?? JSON.stringify(detail.error, null, 2));
		return `${header}\n\nError:\n${errorText}`;
	}

	if (toolOutput) {
		return `${header}\n\nTool output:\n${toolOutput}`;
	}

	return `${header}\n\nNo response captured.`;
}

export function buildTriagePrompt(task: TaskDetail): string {
	const description = task.description?.trim() ?? '';
	const descriptionText = description || '(no description)';
	return [
		`Task ${task.id}: Run /triage-shaping on:`,
		'',
		`Title: ${task.title}`,
		`Path: ${task.path}`,
		`State: ${task.state}`,
		`Priority: ${task.priority}`,
		'',
		'Description:',
		descriptionText,
		'',
	].join('\n');
}

export function buildTriageMeta(options: {
	base: Record<string, unknown>;
	status: TriageStatus;
	runId: string;
	triagedAt?: string;
	triageAgent?: string;
	triageModel?: string | null;
}): Record<string, unknown> {
	const next = {
		...options.base,
		triage_status: options.status,
		triage_run_id: options.runId,
		...(options.triageAgent ? { triage_agent: options.triageAgent } : {}),
		...(options.triageModel !== undefined ? { triage_model: options.triageModel } : {}),
	};
	if (options.triagedAt) {
		return { ...next, triaged_at: options.triagedAt };
	}
	return next;
}

export type AsyncTriageTaskFields = {
	cp_project_id?: string | null;
	cp_run_id?: string | null;
	cp_session_id?: string | null;
	cp_work_item_id?: string | null;
	sdk_session_id?: string | null;
	run_status?: TaskRunStatus | null;
	meta?: Record<string, unknown> | null;
};

export async function updateTaskFieldsWithRetry(options: {
	wrkqCli: WrkqCli;
	writeQueue?: WrkqWriteQueue;
	projectId: string;
	dbPath: string;
	actorSlug: string;
	taskId: string;
	fields: AsyncTriageTaskFields;
	etag?: number;
	metaBuilder?: (current: WrkqCatTask | null) => Record<string, unknown> | null;
}): Promise<number | undefined> {
	const { wrkqCli, writeQueue, projectId, dbPath, actorSlug, taskId, fields } = options;

	const buildArgs = (match?: number, metaValue?: Record<string, unknown> | null) => {
		const args = [
			'set',
			taskId,
			...(fields.cp_project_id !== undefined
				? ['--cp-project-id', fields.cp_project_id ?? '']
				: []),
			...(fields.cp_run_id !== undefined ? ['--cp-run-id', fields.cp_run_id ?? ''] : []),
			...(fields.cp_session_id !== undefined
				? ['--cp-session-id', fields.cp_session_id ?? '']
				: []),
			...(fields.cp_work_item_id !== undefined
				? ['--cp-work-item-id', fields.cp_work_item_id ?? '']
				: []),
			...(fields.sdk_session_id !== undefined
				? ['--sdk-session-id', fields.sdk_session_id ?? '']
				: []),
			...(fields.run_status !== undefined ? ['--run-status', fields.run_status ?? ''] : []),
			...(metaValue !== undefined
				? ['--meta', metaValue === null ? 'null' : JSON.stringify(metaValue)]
				: []),
			...(match !== undefined ? ['--if-match', String(match)] : []),
		];
		return args;
	};

	const applyUpdate = async (match?: number) => {
		const current = options.metaBuilder ? await fetchTaskByRef(wrkqCli, dbPath, taskId) : null;
		const metaValue = options.metaBuilder ? options.metaBuilder(current) : fields.meta;
		await withWriteQueue(writeQueue, projectId, async () => {
			await wrkqCli.runText(buildArgs(match, metaValue), { dbPath, actor: actorSlug });
		});
		const refreshed = await fetchTaskByRef(wrkqCli, dbPath, taskId);
		return refreshed?.etag;
	};

	try {
		return await applyUpdate(options.etag);
	} catch (err) {
		if (err instanceof WrkqCliError) {
			const mapped = mapCliError(err);
			if (mapped instanceof WrkqConflictError) {
				const latest = await fetchTaskByRef(wrkqCli, dbPath, taskId);
				if (latest?.etag) {
					return await applyUpdate(latest.etag);
				}
			}
			throw mapped;
		}
		throw err;
	}
}

/**
 * @deprecated sdkSessionId has been removed from session status in favor of continuation keys.
 * This function now always returns null. It will be removed in a future version.
 */
export async function fetchSdkSessionId(
	_sessionBackends: SessionBackendRouter | undefined,
	_projectId: string,
	_sessionId?: string,
): Promise<string | null> {
	// sdkSessionId is deprecated - continuation keys are now stored on session.harness
	return null;
}

export function resolveRunDetail(
	runs: RunManager | undefined,
	runHistory: IRunHistoryRepository | undefined,
	runId: string,
): RunDetail | undefined {
	return runs?.getRunDetail(runId) ?? runHistory?.getRunDetail(runId);
}

export async function waitForRunCompletion(options: {
	runs?: RunManager;
	runHistory?: IRunHistoryRepository;
	sessionBackends?: SessionBackendRouter;
	projectId: string;
	sessionId?: string;
	runId: string;
	onUpdate?: (detail: RunDetail, sdkSessionId: string | null) => Promise<void> | void;
}): Promise<{ detail: RunDetail | undefined; sdkSessionId: string | null }> {
	const { runs, runHistory, sessionBackends, projectId, sessionId, runId, onUpdate } = options;
	const start = Date.now();
	let intervalMs = ASYNC_TRIAGE_POLL_MS;
	let lastStatus: string | undefined;
	let lastSdkSessionId: string | null = null;
	let detail: RunDetail | undefined;

	while (true) {
		detail = resolveRunDetail(runs, runHistory, runId);
		const sdkSessionId = await fetchSdkSessionId(sessionBackends, projectId, sessionId);
		const statusChanged = detail?.status && detail.status !== lastStatus;
		const sdkChanged = sdkSessionId && sdkSessionId !== lastSdkSessionId;
		if (statusChanged || sdkChanged) {
			lastStatus = detail?.status;
			if (sdkSessionId) {
				lastSdkSessionId = sdkSessionId;
			}
			if (detail) {
				await onUpdate?.(detail, sdkSessionId);
			}
		}
		// Wait for terminal states - continue polling for in-progress states
		const isInProgress =
			!detail ||
			detail.status === 'queued' ||
			detail.status === 'running' ||
			detail.status === 'injecting' ||
			detail.status === 'awaiting_permission';
		if (!isInProgress) {
			return { detail, sdkSessionId };
		}
		if (Date.now() - start > ASYNC_TRIAGE_MAX_WAIT_MS) {
			return { detail, sdkSessionId };
		}
		await sleep(intervalMs);
		intervalMs = Math.min(Math.floor(intervalMs * 1.5), 5000);
	}
}
// Re-exports for router modules.
export type {
	BatchTriageBlockedItem,
	BatchTriageResponse,
	BatchTriageSkippedItem,
	BatchTriageStartedItem,
	ContainerNode,
	ProjectTaskListItem,
	RunDetail,
	TaskComment,
	TaskDetail,
	TaskRelationWithTasks,
	TaskRunStatus,
};

export {
	ackTasksRequestSchema,
	actorRoleSchema,
	batchTriageRequestSchema,
	batchTriageResponseSchema,
	containerDetailResponseSchema,
	containersTreeResponseSchema,
	createCommentRequestSchema,
	createContainerRequestSchema,
	createTaskRelationRequestSchema,
	createTaskRequestSchema,
	createWrkqActorRequestSchema,
	crossProjectContainersTreeSchema,
	crossProjectTaskMoveRequestSchema,
	crossProjectTaskMoveResponseSchema,
	crossProjectTasksResponseSchema,
	projectTasksResponseSchema,
	restoreTaskRequestSchema,
	syncExportRequestSchema,
	syncImportResponseSchema,
	taskCommentsResponseSchema,
	taskDetailResponseSchema,
	taskKindSchema,
	taskListQuerySchema,
	taskProjectsResponseSchema,
	taskRelationsResponseSchema,
	taskRunStatusSchema,
	taskStateSchema,
	triageWrkqRequestSchema,
	triageWrkqResponseSchema,
	updateTaskRequestSchema,
	updateWrkqActorRequestSchema,
	wrkqActorResponseSchema,
	wrkqActorsResponseSchema,
	wrkqApiErrorSchema,
};

export {
	WrkqConflictError,
	WrkqDbUnavailableError,
	WrkqNotFoundError,
	WrkqNotSupportedError,
	getCanonicalWrkqDbPath,
	getWrkqEnabledProjects,
	getWrkqProject,
	parseLabels,
	parseMeta,
	resolveWrkqDbPath,
};

export { WrkqCliError };
