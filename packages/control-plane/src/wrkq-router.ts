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
/**
 * WRKQ Router
 *
 * Express router for WRKQ task management endpoints.
 * Mounted at /admin/wrkq in the control-plane.
 */
import { type NextFunction, type Request, type Response, Router, raw } from 'express';
import { z } from 'zod';
import type { IProjectRepository } from './repository-interfaces.js';
import type { ISessionRepository } from './repository-interfaces.js';
import type { RunHistoryRepository } from './run-history-repository.js';
import type { RunManager } from './run-manager.js';
import type { WrkqActorDirectory } from './services/wrkq-actor-directory.js';
import { type WrkqCli, WrkqCliError } from './services/wrkq-cli.js';
import type { WrkqIndexService } from './services/wrkq-index.js';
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
} from './services/wrkq-utils.js';
import type { WrkqWriteQueue } from './services/wrkq-write-queue.js';
import type { SessionBackendRouter } from './session-backend-router.js';

export interface WrkqRouterDeps {
	registry: IProjectRepository;
	authToken: string;
	wrkqCli: WrkqCli;
	actorDirectory?: WrkqActorDirectory;
	index?: WrkqIndexService;
	writeQueue?: WrkqWriteQueue;
	stateDir: string;
	runs?: RunManager;
	runHistory?: RunHistoryRepository;
	sessionBackends?: SessionBackendRouter;
	sessionRepo?: ISessionRepository;
}

const ACTOR_CACHE_TTL_MS = 30_000;
const execFileAsync = promisify(execFile);

function tokenOk(req: Request, authToken: string): boolean {
	const token = req.headers['x-cp-token'];
	return token === authToken;
}

function resolveActor(req: Request): string {
	return (req.headers['x-wrkq-actor'] as string) || process.env.WRKQ_ACTOR || 'codex-agent';
}

function getParam(req: Request, key: string): string {
	const value = req.params[key];
	if (Array.isArray(value)) return value[0] ?? '';
	return value ?? '';
}

const asyncHandler =
	(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
	(req: Request, res: Response, next: NextFunction) =>
		Promise.resolve(fn(req, res, next)).catch(next);

// ============================================================================
// CLI SHAPES
// ============================================================================

type WrkqFindEntry = {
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
	sdk_session_id?: string | null;
	run_status?: string | null;
};

type WrkqCatTaskRelation = {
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

type WrkqCatTask = {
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
	sdk_session_id?: string | null;
	run_status?: string | null;
	project_uuid: string;
	project_id: string;
	created_by?: string;
	updated_by?: string;
	relations?: WrkqCatTaskRelation[];
};

type WrkqCommentRow = {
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

type WrkqRelationRow = {
	direction: 'outgoing' | 'incoming';
	kind: string;
	task_id: string;
	task_uuid: string;
	task_slug: string;
	task_title: string;
	created_at: string;
	created_by_id?: string;
};

type WrkqActorRow = {
	uuid: string;
	id: string;
	slug: string;
	role: string;
	display_name?: string;
};

// ============================================================================
// HELPERS
// ============================================================================

function normalizeDate(value: string | null | undefined): string | null {
	if (!value) return null;
	const trimmed = value.trim();
	return trimmed ? trimmed : null;
}

function normalizeRunStatus(value: string | null | undefined): TaskRunStatus | null {
	if (!value) return null;
	const parsed = taskRunStatusSchema.safeParse(value);
	return parsed.success ? parsed.data : null;
}

function normalizeMeta(value: unknown): Record<string, unknown> {
	const parsed = parseMeta(value);
	return parsed ?? {};
}

function buildMetaArg(meta: Record<string, unknown> | null | undefined): string[] {
	if (!meta || Object.keys(meta).length === 0) return [];
	return ['--meta', JSON.stringify(meta)];
}

function mapRunStatus(value?: string | null): TaskRunStatus | null {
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

type TriageStatus = 'queued' | 'running' | 'completed' | 'failed';

function normalizeTriageStatus(value?: string | null): TriageStatus | null {
	if (!value) return null;
	if (value === 'queued') return 'queued';
	if (value === 'running') return 'running';
	if (value === 'completed') return 'completed';
	if (value === 'failed') return 'failed';
	return null;
}

function projectRootPath(projectId: string): string {
	return projectId;
}

const ensuredProjectRoots = new Set<string>();
const SYSTEM_ACTOR_SLUG = 'control-plane';

const ASYNC_TRIAGE_POLL_MS = 1000;
const ASYNC_TRIAGE_MAX_WAIT_MS = 10 * 60 * 1000;
const ASYNC_TRIAGE_COMMENT_MAX_CHARS = 8000;
const NON_ARCHIVED_TASK_STATES = [
	'idea',
	'draft',
	'open',
	'in_progress',
	'blocked',
	'completed',
	'cancelled',
] as const;
const NON_ARCHIVED_TASK_STATE_SET = new Set(NON_ARCHIVED_TASK_STATES);

function resolveFindStates(filter: string[]): string[] {
	const base = filter.length ? filter : NON_ARCHIVED_TASK_STATES;
	const resolved = new Set<string>();
	for (const state of base) {
		if (NON_ARCHIVED_TASK_STATE_SET.has(state as (typeof NON_ARCHIVED_TASK_STATES)[number])) {
			resolved.add(state);
		}
	}
	return [...resolved];
}

async function ensureProjectRoot(
	wrkqCli: WrkqCli,
	actorDirectory: WrkqActorDirectory | undefined,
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

function isInProjectPath(path: string, root: string): boolean {
	return path === root || path.startsWith(`${root}/`);
}

function stripProjectPrefix(path: string, root: string): string {
	if (path === root) return '';
	if (path.startsWith(`${root}/`)) return path.slice(root.length + 1);
	return path;
}

function applyProjectPrefix(path: string, root: string): string {
	if (!path) return root;
	return isInProjectPath(path, root) ? path : `${root}/${path}`;
}

function parseGlobalTaskId(globalTaskId: string): { projectId: string; taskId: string } {
	const idx = globalTaskId.indexOf(':');
	if (idx <= 0 || idx === globalTaskId.length - 1) {
		throw new WrkqNotFoundError('Invalid global task id');
	}
	return {
		projectId: globalTaskId.slice(0, idx),
		taskId: globalTaskId.slice(idx + 1),
	};
}

const actorCache = new Map<
	string,
	{
		fetchedAt: number;
		bySlug: Map<string, WrkqActorRow>;
		byUuid: Map<string, WrkqActorRow>;
	}
>();

async function getActorMaps(wrkqCli: WrkqCli, dbPath: string) {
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

function mapAssignee(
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

function mapActorSlug(
	slug: string | undefined,
	actorMaps: { bySlug: Map<string, WrkqActorRow> },
): { slug: string; role: 'human' | 'agent' | 'system' } {
	const actor = slug ? actorMaps.bySlug.get(slug) : undefined;
	return {
		slug: slug ?? 'unknown',
		role: actorRoleSchema.parse(actor?.role ?? 'agent'),
	};
}

async function fetchContainers(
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

async function fetchTasks(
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

async function fetchArchivedTasks(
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

async function fetchDeletedTasks(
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

async function fetchTaskByRef(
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
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Task ID regex: T-NNNNN format
const TASK_ID_REGEX = /^T-\d{5}$/;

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
async function resolveTaskRef(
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
async function findTaskByUuid(
	wrkqCli: WrkqCli,
	dbPath: string,
	uuid: string,
): Promise<WrkqCatTask | null> {
	return fetchTaskByRef(wrkqCli, dbPath, uuid);
}

async function findTaskByPath(
	wrkqCli: WrkqCli,
	dbPath: string,
	path: string,
): Promise<WrkqCatTask | null> {
	return fetchTaskByRef(wrkqCli, dbPath, path);
}

function buildContainerMaps(containers: WrkqFindEntry[]) {
	const byPath = new Map(containers.map((c) => [c.path, c]));
	const byId = new Map(containers.map((c) => [c.id, c]));
	const byUuid = new Map(containers.map((c) => [c.uuid, c]));
	return { byPath, byId, byUuid };
}

function buildContainerTree(containers: WrkqFindEntry[], tasks: WrkqFindEntry[]): ContainerNode[] {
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

function stripContainerPrefix(node: ContainerNode, root: string): ContainerNode {
	return {
		...node,
		path: stripProjectPrefix(node.path, root) || node.path,
		children: node.children.map((child) => stripContainerPrefix(child, root)),
	};
}

function pruneProjectRoot(containers: ContainerNode[], root: string): ContainerNode[] {
	const rootNode = containers.find((node) => node.path === root);
	const next = rootNode ? rootNode.children : containers;
	return next.map((node) => stripContainerPrefix(node, root));
}

async function fetchTaskDetails(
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

type SortableTask = {
	due_at?: string | null;
	updated_at?: string | null;
	priority?: number;
};

function sortTasks<T extends SortableTask>(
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

async function listProjectTasks(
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
		};
	});
}

async function fetchTaskSummary(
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

async function fetchTaskDetail(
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

async function listTaskRelations(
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

async function listTaskComments(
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

async function resolveAssigneeSlug(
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

async function ensureProjectActor(
	wrkqCli: WrkqCli,
	actorDirectory: WrkqActorDirectory | undefined,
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

async function ensureRequestActor(
	wrkqCli: WrkqCli,
	actorDirectory: WrkqActorDirectory | undefined,
	dbPath: string,
	slug: string,
): Promise<void> {
	if (!actorDirectory) return;
	await ensureProjectActor(wrkqCli, actorDirectory, dbPath, slug);
}

function mapCliError(err: WrkqCliError): Error {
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

function isUniqueUuidConflict(err: unknown): boolean {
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

function isUniqueSlugConflict(err: unknown): boolean {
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

function isUnknownFlagError(err: unknown): boolean {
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

function isWrkqNotFound(err: unknown): boolean {
	if (err instanceof WrkqNotFoundError) return true;
	if (err instanceof WrkqCliError) {
		return mapCliError(err) instanceof WrkqNotFoundError;
	}
	return false;
}

async function taskPathExists(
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

async function resolveUniqueTaskPath(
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

async function withWriteQueue<T>(
	queue: WrkqWriteQueue | undefined,
	projectId: string,
	fn: () => Promise<T>,
) {
	if (!queue) return fn();
	return queue.enqueue(projectId, fn);
}

async function createTempDir(stateDir: string, prefix: string): Promise<string> {
	const baseDir = join(stateDir || tmpdir(), 'wrkq-sync');
	await fs.mkdir(baseDir, { recursive: true });
	return fs.mkdtemp(join(baseDir, prefix));
}

async function writeJson(path: string, data: unknown): Promise<void> {
	await fs.writeFile(path, JSON.stringify(data, null, 2), 'utf8');
}

async function createTarball(sourceDir: string, archivePath: string): Promise<void> {
	await execFileAsync('tar', ['-czf', archivePath, '-C', sourceDir, '.']);
}

async function extractTarball(archivePath: string, targetDir: string): Promise<void> {
	await execFileAsync('tar', ['-xzf', archivePath, '-C', targetDir]);
}

async function copyDirIfExists(source: string, destination: string): Promise<void> {
	try {
		await fs.cp(source, destination, { recursive: true });
	} catch (err) {
		const code = (err as NodeJS.ErrnoException | null)?.code;
		if (code === 'ENOENT') return;
		throw err;
	}
}

function parseJsonSafe(input: string): unknown | null {
	const trimmed = input.trim();
	if (!trimmed) return null;
	try {
		return JSON.parse(trimmed);
	} catch {
		return null;
	}
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function truncateForComment(value: string, maxChars: number): string {
	if (value.length <= maxChars) return value;
	return `${value.slice(0, Math.max(0, maxChars - 24))}\n\n[truncated]`;
}

function stringifyToolOutput(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value === 'string') return value;
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function formatRunResult(detail: RunDetail): string {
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

function buildTriagePrompt(task: TaskDetail): string {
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

function buildTriageMeta(options: {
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

type AsyncTriageTaskFields = {
	cp_project_id?: string | null;
	cp_run_id?: string | null;
	cp_session_id?: string | null;
	sdk_session_id?: string | null;
	run_status?: TaskRunStatus | null;
	meta?: Record<string, unknown> | null;
};

async function updateTaskFieldsWithRetry(options: {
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

async function fetchSdkSessionId(
	sessionBackends: SessionBackendRouter | undefined,
	projectId: string,
	sessionId?: string,
): Promise<string | null> {
	if (!sessionBackends || !sessionId) return null;
	try {
		const status = await sessionBackends.status(projectId, sessionId);
		return status.sdkSessionId ?? null;
	} catch (err) {
		console.warn('Failed to fetch sdk session id:', err);
		return null;
	}
}

function resolveRunDetail(
	runs: RunManager | undefined,
	runHistory: RunHistoryRepository | undefined,
	runId: string,
): RunDetail | undefined {
	return runs?.getRunDetail(runId) ?? runHistory?.getRunDetail(runId);
}

async function waitForRunCompletion(options: {
	runs?: RunManager;
	runHistory?: RunHistoryRepository;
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

// ============================================================================
// ROUTER
// ============================================================================

export function createWrkqRouter(deps: WrkqRouterDeps): Router {
	const router = Router();
	const {
		registry,
		authToken,
		wrkqCli,
		actorDirectory,
		index,
		writeQueue,
		stateDir,
		runs,
		runHistory,
		sessionBackends,
		sessionRepo,
	} = deps;

	// Auth middleware
	router.use((req, res, next) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}
		next();
	});

	// ==========================================================================
	// PROJECTS ENDPOINTS
	// ==========================================================================

	router.get(
		'/projects',
		asyncHandler(async (_req, res) => {
			const projects = getWrkqEnabledProjects(registry);
			const results = await Promise.all(
				projects.map(async (project) => {
					const dbPath = resolveWrkqDbPath(project);
					await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
					const rootPath = projectRootPath(project.projectId);
					let root: WrkqFindEntry | undefined;
					try {
						const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
						root = containers.find((entry) => entry.path === rootPath);
					} catch {
						root = undefined;
					}
					return {
						id: project.projectId,
						uuid: root?.uuid ?? project.projectId,
						slug: root?.slug ?? project.projectId,
						title: root?.title ?? project.wrkqDisplayName ?? project.projectId,
						path: root?.path ?? rootPath,
						enabled: project.wrkqEnabled ?? true,
					};
				}),
			);
			res.json(taskProjectsResponseSchema.parse({ projects: results }));
		}),
	);

	// ==========================================================================
	// CONTAINER ENDPOINTS (2 routes)
	// ==========================================================================

	router.get(
		'/:projectId/containers/tree',
		asyncHandler(async (req, res) => {
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
			const rootPath = projectRootPath(project.projectId);
			const [containers, tasks, archived] = await Promise.all([
				fetchContainers(wrkqCli, dbPath, rootPath),
				fetchTasks(wrkqCli, dbPath, rootPath),
				fetchArchivedTasks(wrkqCli, dbPath, rootPath),
			]);
			const containerTree = buildContainerTree(
				containers,
				[...tasks, ...archived].filter((t) => t.type === 'task'),
			);
			res.json(
				containersTreeResponseSchema.parse({
					containers: pruneProjectRoot(containerTree, rootPath),
				}),
			);
		}),
	);

	router.get(
		'/containers/tree',
		asyncHandler(async (req, res) => {
			if (index && req.query.source !== 'live') {
				const projects = index.getContainersTree();
				res.json(crossProjectContainersTreeSchema.parse({ projects }));
				return;
			}

			const projects = getWrkqEnabledProjects(registry);
			const result = await Promise.all(
				projects.map(async (project) => {
					try {
						const dbPath = resolveWrkqDbPath(project);
						await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
						const rootPath = projectRootPath(project.projectId);
						const [containers, tasks, archived] = await Promise.all([
							fetchContainers(wrkqCli, dbPath, rootPath),
							fetchTasks(wrkqCli, dbPath, rootPath),
							fetchArchivedTasks(wrkqCli, dbPath, rootPath),
						]);
						return {
							projectId: project.projectId,
							projectName: project.wrkqDisplayName || project.projectId,
							containers: pruneProjectRoot(
								buildContainerTree(
									containers,
									[...tasks, ...archived].filter((t) => t.type === 'task'),
								),
								rootPath,
							),
						};
					} catch {
						return {
							projectId: project.projectId,
							projectName: project.wrkqDisplayName || project.projectId,
							containers: [] as ContainerNode[],
						};
					}
				}),
			);
			res.json(crossProjectContainersTreeSchema.parse({ projects: result }));
		}),
	);

	// Create container within a project
	router.post(
		'/:projectId/containers',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createContainerRequestSchema.parse(req.body);
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
			const rootPath = projectRootPath(project.projectId);
			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);

			// Build the full path for the new container
			const containerPath = applyProjectPrefix(data.slug, rootPath);

			await withWriteQueue(writeQueue, project.projectId, async () => {
				const args = [
					'mkdir',
					containerPath,
					...(data.parents ? ['-p'] : []),
					...(data.kind ? ['--kind', data.kind] : []),
				];
				await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			});

			// Fetch the created container to return its details
			const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
			const created = containers.find((c) => c.path === containerPath);
			if (!created) throw new WrkqNotFoundError('Container not found after creation');

			// If title was provided and differs from slug, we'd need to update it
			// For now, wrkq mkdir doesn't support --title, so title = slug
			res.status(201).json(
				containerDetailResponseSchema.parse({
					container: {
						uuid: created.uuid,
						id: created.id,
						slug: created.slug,
						title: data.title ?? created.title,
						path: stripProjectPrefix(created.path, rootPath),
						parent_uuid: created.path.includes('/')
							? (containers.find((c) => c.path === created.path.split('/').slice(0, -1).join('/'))
									?.uuid ?? null)
							: null,
						kind: 'feature', // Sub-containers default to feature
						etag: created.etag ?? 1,
					},
				}),
			);
		}),
	);

	// Create container within a parent container
	router.post(
		'/:projectId/containers/:containerId/containers',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createContainerRequestSchema.parse(req.body);
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
			const rootPath = projectRootPath(project.projectId);
			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);

			// Find the parent container
			const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
			const containerId = getParam(req, 'containerId');
			let parentContainer = containers.find(
				(entry) => entry.id === containerId || entry.uuid === containerId,
			);
			if (!parentContainer && (containerId === project.projectId || containerId === rootPath)) {
				parentContainer = containers.find((entry) => entry.path === rootPath);
			}
			if (!parentContainer) {
				// Try as path
				const fullPath = applyProjectPrefix(containerId, rootPath);
				parentContainer = containers.find((entry) => entry.path === fullPath);
			}
			if (!parentContainer) throw new WrkqNotFoundError('Parent container not found');

			// Build the full path for the new container
			const containerPath = `${parentContainer.path}/${data.slug}`;

			await withWriteQueue(writeQueue, project.projectId, async () => {
				const args = [
					'mkdir',
					containerPath,
					...(data.parents ? ['-p'] : []),
					...(data.kind ? ['--kind', data.kind] : []),
				];
				await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			});

			// Fetch the created container to return its details
			const updatedContainers = await fetchContainers(wrkqCli, dbPath, rootPath);
			const created = updatedContainers.find((c) => c.path === containerPath);
			if (!created) throw new WrkqNotFoundError('Container not found after creation');

			res.status(201).json(
				containerDetailResponseSchema.parse({
					container: {
						uuid: created.uuid,
						id: created.id,
						slug: created.slug,
						title: data.title ?? created.title,
						path: stripProjectPrefix(created.path, rootPath),
						parent_uuid: parentContainer.uuid,
						kind: data.kind ?? 'feature',
						etag: created.etag ?? 1,
					},
				}),
			);
		}),
	);

	// ==========================================================================
	// CONTAINER BATCH TRIAGE ENDPOINT (1 route)
	// ==========================================================================

	router.post(
		'/:projectId/containers/:containerId/triage',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const parseResult = batchTriageRequestSchema.safeParse(req.body);
			if (!parseResult.success) {
				res.status(400).json(
					wrkqApiErrorSchema.parse({
						message: 'Invalid request parameters',
						details: parseResult.error.flatten(),
					}),
				);
				return;
			}

			const dryRun = parseResult.data?.dryRun ?? false;

			if (!runs || !sessionRepo || !sessionBackends) {
				throw new WrkqNotSupportedError('Batch triage requires run manager + session services');
			}

			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
			const rootPath = projectRootPath(project.projectId);

			// Resolve container - accept UUID, ID, slug, or path
			const containerId = getParam(req, 'containerId');
			const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
			const containerMaps = buildContainerMaps(containers);

			let containerPath: string | undefined;
			const containerByUuid = containerMaps.byUuid.get(containerId);
			const containerById = containerMaps.byId.get(containerId);
			if (containerByUuid) {
				containerPath = containerByUuid.path;
			} else if (containerById) {
				containerPath = containerById.path;
			} else {
				// Try as path or slug
				const fullPath = applyProjectPrefix(containerId, rootPath);
				const containerByPath = containerMaps.byPath.get(fullPath);
				if (containerByPath) {
					containerPath = containerByPath.path;
				} else {
					// Try as bare slug within project
					const matching = containers.find((c) => c.slug === containerId);
					if (matching) {
						containerPath = matching.path;
					}
				}
			}

			if (!containerPath) {
				throw new WrkqNotFoundError('Container not found');
			}

			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);

			// Fetch all tasks in this specific container (not nested)
			const allTasks = await fetchTasks(wrkqCli, dbPath, containerPath);
			const tasksInContainer = allTasks.filter((task) => {
				if (task.type !== 'task') return false;
				// Task path should be containerPath/slug (direct child only)
				const parts = task.path.split('/');
				const parentPath = parts.slice(0, -1).join('/');
				return parentPath === containerPath;
			});

			const started: BatchTriageStartedItem[] = [];
			const skipped: BatchTriageSkippedItem[] = [];
			const blocked: BatchTriageBlockedItem[] = [];

			// Fetch details for all tasks to check state, run_status, and relations
			const taskDetails = await fetchTaskDetails(
				wrkqCli,
				dbPath,
				tasksInContainer.map((t) => t.uuid),
			);
			const detailMap = new Map(taskDetails.map((t) => [t.uuid, t]));

			const COMPLETED_STATES = new Set(['completed', 'archived', 'deleted']);

			for (const task of tasksInContainer) {
				const detail = detailMap.get(task.uuid);
				const taskId = task.id;
				const state = detail?.state ?? task.state;
				const runStatus = detail?.run_status ?? task.run_status;

				// Check if task is eligible (only 'open' state tasks)
				if (state !== 'open') {
					skipped.push({ taskId, reason: 'not_eligible' });
					continue;
				}

				// Check if task already has a run in progress
				if (runStatus === 'queued' || runStatus === 'running') {
					skipped.push({ taskId, reason: 'already_running' });
					continue;
				}

				// Check blocked_by relations
				const relations = detail?.relations ?? [];
				const incomingBlocks = relations.filter(
					(rel) => rel.direction === 'incoming' && rel.kind === 'blocks',
				);

				const blockerIds: string[] = [];
				for (const rel of incomingBlocks) {
					// Fetch the blocker task to check its state
					const blocker = await fetchTaskSummary(wrkqCli, dbPath, rel.task_id);
					if (blocker && !COMPLETED_STATES.has(blocker.state)) {
						blockerIds.push(blocker.id);
					}
				}

				if (blockerIds.length > 0) {
					blocked.push({ taskId, blockedBy: blockerIds });
					continue;
				}

				// Task is eligible and unblocked - start triage (unless dry run)
				if (dryRun) {
					// In dry run, report what would be started
					started.push({ taskId, runId: 'dry-run', sessionId: 'dry-run' });
					continue;
				}

				// Fetch full task detail for triage prompt
				const fullTask = await fetchTaskDetail(wrkqCli, registry, project.projectId, taskId);
				if (!fullTask) {
					skipped.push({ taskId, reason: 'not_eligible' });
					continue;
				}

				const backendKind = 'agent-sdk-session';
				const triageAgent = 'agent-sdk';
				const triageModel = null;
				if (!sessionBackends.isKindSupported(backendKind)) {
					skipped.push({ taskId, reason: 'not_eligible' });
					continue;
				}

				const sessionRecord = sessionRepo.createSession({
					projectId: project.projectId,
					backendKind,
					name: `Triage ${fullTask.id}`,
					source: { kind: 'batch' },
					backend: { config: { maxTurns: 30 } },
				});

				const prompt = buildTriagePrompt(fullTask);
				const normalizedInput = {
					gatewayId: 'internal',
					conversation: { kind: 'terminal' as const },
					projectId: project.projectId,
					ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'batch' },
					content: prompt,
					metadata: {
						origin: 'webwrkq-batch-triage',
						taskId: fullTask.id,
						taskSlug: fullTask.path,
						taskTitle: fullTask.title,
						sessionId: sessionRecord.sessionId,
						mode: 'detached',
					},
					receivedAt: Date.now(),
				};

				const run = runs.enqueue(normalizedInput);
				const initialStatus = mapRunStatus(run.status) ?? 'queued';
				const initialTriageStatus = normalizeTriageStatus(initialStatus) ?? 'queued';

				// Update task with triage fields (fire-and-forget)
				void (async () => {
					try {
						await updateTaskFieldsWithRetry({
							wrkqCli,
							writeQueue,
							projectId: project.projectId,
							dbPath,
							actorSlug,
							taskId: fullTask.id,
							fields: {
								cp_project_id: project.projectId,
								cp_run_id: run.runId,
								cp_session_id: sessionRecord.sessionId,
								run_status: initialStatus,
							},
							etag: fullTask.etag,
							metaBuilder: (current) => {
								const base = normalizeMeta(current?.meta ?? fullTask.meta);
								return buildTriageMeta({
									base,
									status: initialTriageStatus,
									runId: run.runId,
									triageAgent,
									triageModel,
								});
							},
						});
					} catch (err) {
						console.warn(`Failed to update batch triage fields for ${fullTask.id}:`, err);
					}
				})();

				// Start async follow-up (fire-and-forget)
				void (async () => {
					try {
						const { detail: runDetail, sdkSessionId } = await waitForRunCompletion({
							runs,
							runHistory,
							sessionBackends,
							projectId: project.projectId,
							sessionId: sessionRecord.sessionId,
							runId: run.runId,
						});

						const finalStatus = mapRunStatus(runDetail?.status);
						const finalTriageStatus = normalizeTriageStatus(runDetail?.status);
						if (finalStatus || sdkSessionId || finalTriageStatus) {
							try {
								const triagedAt =
									finalTriageStatus === 'completed' ? new Date().toISOString() : undefined;
								await updateTaskFieldsWithRetry({
									wrkqCli,
									writeQueue,
									projectId: project.projectId,
									dbPath,
									actorSlug,
									taskId: fullTask.id,
									fields: {
										...(finalStatus ? { run_status: finalStatus } : {}),
										...(sdkSessionId ? { sdk_session_id: sdkSessionId } : {}),
									},
									etag: fullTask.etag,
									metaBuilder: finalTriageStatus
										? (current) => {
												const base = normalizeMeta(current?.meta ?? fullTask.meta);
												return buildTriageMeta({
													base,
													status: finalTriageStatus,
													runId: run.runId,
													triagedAt,
													triageAgent,
													triageModel,
												});
											}
										: undefined,
								});
							} catch (err) {
								console.warn(`Failed to update batch triage completion for ${fullTask.id}:`, err);
							}
						}

						const fallbackComment = `Async triage result (${run.runId}, status: unknown)\n\nNo response captured.`;
						const commentBody = truncateForComment(
							runDetail ? formatRunResult(runDetail) : fallbackComment,
							ASYNC_TRIAGE_COMMENT_MAX_CHARS,
						);
						await withWriteQueue(writeQueue, project.projectId, async () => {
							await wrkqCli.runText(['comment', 'add', fullTask.id, '-m', commentBody], {
								dbPath,
								actor: actorSlug,
							});
						});
					} catch (err) {
						console.warn(`Batch triage follow-up failed for ${fullTask.id}:`, err);
					}
				})();

				started.push({
					taskId: fullTask.id,
					runId: run.runId,
					sessionId: sessionRecord.sessionId,
				});
			}

			res.json(
				batchTriageResponseSchema.parse({
					started,
					skipped,
					blocked,
				}),
			);
		}),
	);

	// ==========================================================================
	// TASK ENDPOINTS (8 routes)
	// ==========================================================================

	router.get(
		'/:projectId/tasks',
		asyncHandler(async (req, res) => {
			const parsedQuery = taskListQuerySchema.parse(req.query);
			const tasks = await listProjectTasks(
				wrkqCli,
				registry,
				getParam(req, 'projectId'),
				parsedQuery,
			);
			res.json(projectTasksResponseSchema.parse({ tasks }));
		}),
	);

	router.get(
		'/tasks',
		asyncHandler(async (req, res) => {
			const parsedQuery = taskListQuerySchema.parse(req.query);
			const projects = getWrkqEnabledProjects(registry);
			if (index && req.query.source !== 'live') {
				const result = index.getTasks({
					filter: parsedQuery.filter,
					sort: parsedQuery.sort,
					direction: parsedQuery.direction,
					limit: parsedQuery.limit,
				});
				if (result.tasks.length > 0 || projects.length === 0) {
					res.json(
						crossProjectTasksResponseSchema.parse({
							tasks: result.tasks.map((task) => {
								const { path: _path, ...rest } = task;
								return {
									...rest,
									projectId: task.projectId,
									projectName: task.projectName,
									global_task_id: task.global_task_id,
								};
							}),
							projectCount: result.projectCount,
							totalOpenTasks: result.totalOpenTasks,
						}),
					);
					return;
				}
			}
			const allTasks: Array<
				ProjectTaskListItem & { projectId: string; projectName: string; global_task_id: string }
			> = [];
			let totalOpenTasks = 0;

			for (const project of projects) {
				try {
					const tasks = await listProjectTasks(wrkqCli, registry, project.projectId, parsedQuery);
					const dbPath = resolveWrkqDbPath(project);
					const rootPath = projectRootPath(project.projectId);
					const openEntries = await fetchTasks(wrkqCli, dbPath, rootPath);
					const openCount = openEntries.filter((task) =>
						['open', 'in_progress', 'blocked'].includes(task.state ?? ''),
					).length;
					const tasksWithProject = tasks.map((task) => ({
						...task,
						projectId: project.projectId,
						projectName: project.wrkqDisplayName || project.projectId,
						global_task_id: `${project.projectId}:${task.id}`,
					}));
					allTasks.push(...tasksWithProject);
					totalOpenTasks += openCount;
				} catch (err) {
					if (!(err instanceof WrkqDbUnavailableError)) {
						console.warn(`Failed to fetch tasks from project ${project.projectId}:`, err);
					}
				}
			}

			const sorted = sortTasks(allTasks, parsedQuery);
			const limited = sorted.slice(0, parsedQuery.limit);

			res.json(
				crossProjectTasksResponseSchema.parse({
					tasks: limited,
					projectCount: projects.length,
					totalOpenTasks,
				}),
			);
		}),
	);

	router.get(
		'/inbox',
		asyncHandler(async (req, res) => {
			const parsedQuery = taskListQuerySchema.parse(req.query);
			const projects = getWrkqEnabledProjects(registry);
			if (index && req.query.source !== 'live') {
				const result = index.getInbox({
					filter: parsedQuery.filter,
					sort: parsedQuery.sort,
					direction: parsedQuery.direction,
					limit: parsedQuery.limit,
				});
				if (result.tasks.length > 0 || projects.length === 0) {
					res.json(
						crossProjectTasksResponseSchema.parse({
							tasks: result.tasks.map((task) => {
								const { path: _path, ...rest } = task;
								return rest;
							}),
							projectCount: result.projectCount,
							totalOpenTasks: result.tasks.filter((task) =>
								['open', 'in_progress', 'blocked'].includes(task.state),
							).length,
						}),
					);
					return;
				}
			}
			const tasks: Array<
				ProjectTaskListItem & { projectId: string; projectName: string; global_task_id: string }
			> = [];
			for (const project of projects) {
				const dbPath = resolveWrkqDbPath(project);
				await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
				const rootPath = projectRootPath(project.projectId);
				const inboxRootPath = `${rootPath}/inbox`;
				const findStates = resolveFindStates(parsedQuery.filter);
				const [all, archived] = await Promise.all([
					fetchTasks(wrkqCli, dbPath, inboxRootPath, findStates),
					fetchArchivedTasks(wrkqCli, dbPath, inboxRootPath),
				]);
				const taskEntries = [...all, ...archived].filter((entry) => entry.type === 'task');
				if (!taskEntries.length) continue;
				const details = await fetchTaskDetails(
					wrkqCli,
					dbPath,
					taskEntries.map((task) => task.uuid),
				);
				const detailMap = new Map(details.map((task) => [task.uuid, task]));
				const containerMaps = buildContainerMaps(await fetchContainers(wrkqCli, dbPath, rootPath));
				const actorMaps = await getActorMaps(wrkqCli, dbPath);
				// States that no longer block (completed tasks don't block anymore)
				const COMPLETED_STATES = new Set(['completed', 'archived', 'deleted']);

				// Collect all unique blocker task IDs to fetch their current state
				const allBlockerIds = new Set<string>();
				for (const entry of taskEntries) {
					const detail = detailMap.get(entry.uuid);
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

				for (const entry of taskEntries) {
					const detail = detailMap.get(entry.uuid);
					const containerPath = entry.path.split('/').slice(0, -1).join('/');
					const container = containerMaps.byPath.get(containerPath);
					const relativeContainerPath = stripProjectPrefix(
						container?.path ?? containerPath,
						rootPath,
					);

					// Build blocked_by from incoming "blocks" relations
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
							state: taskStateSchema.parse(
								blockerStateMap.get(rel.task_id) ?? rel.task_state ?? 'open',
							),
						}));

					tasks.push({
						uuid: entry.uuid,
						id: entry.id,
						slug: entry.slug,
						title: entry.title,
						state: taskStateSchema.parse(entry.state ?? detail?.state ?? 'open'),
						priority: Number(detail?.priority ?? entry.priority ?? 3),
						kind: taskKindSchema.parse(detail?.kind ?? entry.kind ?? 'task'),
						parent_task_uuid: detail?.parent_task_uuid ?? null,
						assignee: mapAssignee(detail, actorMaps),
						due_at: normalizeDate(detail?.due_at ?? entry.due_at),
						labels: parseLabels(detail?.labels),
						meta: normalizeMeta(detail?.meta),
						updated_at: detail?.updated_at ?? entry.updated_at ?? new Date().toISOString(),
						etag: Number(detail?.etag ?? entry.etag ?? 1),
						requested_by_project_id:
							detail?.requested_by_project_id ?? entry.requested_by_project_id ?? null,
						assigned_project_id: detail?.assigned_project_id ?? entry.assigned_project_id ?? null,
						acknowledged_at: normalizeDate(detail?.acknowledged_at ?? entry.acknowledged_at),
						resolution: detail?.resolution ?? entry.resolution ?? null,
						blocked_by: blockedBy,
						project: {
							uuid: container?.uuid ?? '',
							id: container?.id ?? '',
							slug: container?.slug ?? '',
							title: container?.title ?? container?.slug ?? '',
							path: relativeContainerPath,
						},
						projectId: project.projectId,
						projectName: project.wrkqDisplayName || project.projectId,
						global_task_id: `${project.projectId}:${entry.id}`,
					});
				}
			}

			const filtered = parsedQuery.filter.length
				? tasks.filter((task) => parsedQuery.filter.includes(task.state))
				: tasks;
			const sorted = sortTasks(filtered, parsedQuery);
			const limited = sorted.slice(0, parsedQuery.limit);
			res.json(
				crossProjectTasksResponseSchema.parse({
					tasks: limited,
					projectCount: projects.length,
					totalOpenTasks: limited.filter((task) =>
						['open', 'in_progress', 'blocked'].includes(task.state),
					).length,
				}),
			);
		}),
	);

	router.get(
		'/:projectId/tasks/:taskId',
		asyncHandler(async (req, res) => {
			const task = await fetchTaskDetail(
				wrkqCli,
				registry,
				getParam(req, 'projectId'),
				getParam(req, 'taskId'),
			);
			if (!task) throw new WrkqNotFoundError('Task not found');
			res.json(taskDetailResponseSchema.parse({ task }));
		}),
	);

	router.post(
		'/:projectId/containers/:containerId/tasks',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createTaskRequestSchema.parse(req.body);
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
			const rootPath = projectRootPath(project.projectId);
			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
			const containerId = getParam(req, 'containerId');
			let container = containers.find(
				(entry) => entry.id === containerId || entry.uuid === containerId,
			);
			if (!container && (containerId === project.projectId || containerId === rootPath)) {
				container = containers.find((entry) => entry.path === rootPath);
			}
			if (!container) throw new WrkqNotFoundError('Container not found');
			const slug =
				data.slug ??
				data.title
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, '-')
					.replace(/^-+|-+$/g, '');
			const taskPath = `${container.path}/${slug}`;
			const assigneeSlug = await resolveAssigneeSlug(
				wrkqCli,
				dbPath,
				data.assignee_actor_uuid ?? undefined,
			);
			if (assigneeSlug) {
				await ensureProjectActor(wrkqCli, actorDirectory, dbPath, assigneeSlug);
			}

			await withWriteQueue(writeQueue, project.projectId, async () => {
				const args = [
					'touch',
					taskPath,
					'-t',
					data.title,
					...(data.description ? ['-d', data.description] : []),
					...(data.state ? ['--state', data.state] : []),
					...(data.priority !== undefined ? ['--priority', String(data.priority)] : []),
					...(data.kind ? ['--kind', data.kind] : []),
					...(data.parent_task_uuid ? ['--parent-task', data.parent_task_uuid] : []),
					...(data.due_at ? ['--due-at', data.due_at] : []),
					...(data.start_at ? ['--start-at', data.start_at] : []),
					...(data.labels ? ['--labels', JSON.stringify(data.labels)] : []),
					...(data.meta !== undefined
						? ['--meta', data.meta === null ? 'null' : JSON.stringify(data.meta)]
						: []),
					...(assigneeSlug ? ['--assignee', assigneeSlug] : []),
					...(data.requested_by_project_id ? ['--requested-by', data.requested_by_project_id] : []),
					...(data.assigned_project_id ? ['--assigned-project', data.assigned_project_id] : []),
					...(data.resolution ? ['--resolution', data.resolution] : []),
				];
				await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			});
			const task = await fetchTaskDetail(wrkqCli, registry, project.projectId, taskPath);
			if (!task) throw new WrkqNotFoundError('Task not found');
			res.status(201).json(taskDetailResponseSchema.parse({ task }));
		}),
	);

	router.patch(
		'/:projectId/tasks/:taskId',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = updateTaskRequestSchema.parse(req.body);
			const ifMatch = req.headers['if-match'] as string | undefined;
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			const existing = await fetchTaskDetail(wrkqCli, registry, project.projectId, resolvedTaskId);
			if (!existing) throw new WrkqNotFoundError('Task not found');
			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			let assigneeArg: string | undefined;
			if (data.assignee_actor_uuid === null) {
				assigneeArg = '';
			} else if (data.assignee_actor_uuid !== undefined) {
				assigneeArg =
					(await resolveAssigneeSlug(wrkqCli, dbPath, data.assignee_actor_uuid)) ?? undefined;
			}
			if (assigneeArg) {
				await ensureProjectActor(wrkqCli, actorDirectory, dbPath, assigneeArg);
			}
			await withWriteQueue(writeQueue, project.projectId, async () => {
				const args = [
					'set',
					resolvedTaskId,
					...(data.title ? ['--title', data.title] : []),
					...(data.description !== undefined ? ['-d', data.description] : []),
					...(data.state ? ['--state', data.state] : []),
					...(data.priority !== undefined ? ['--priority', String(data.priority)] : []),
					...(data.kind ? ['--kind', data.kind] : []),
					...(data.due_at !== undefined ? ['--due-at', data.due_at ?? ''] : []),
					...(data.start_at !== undefined ? ['--start-at', data.start_at ?? ''] : []),
					...(data.labels !== undefined ? ['--labels', JSON.stringify(data.labels)] : []),
					...(data.meta !== undefined
						? ['--meta', data.meta === null ? 'null' : JSON.stringify(data.meta)]
						: []),
					...(assigneeArg !== undefined ? ['--assignee', assigneeArg] : []),
					...(data.requested_by_project_id ? ['--requested-by', data.requested_by_project_id] : []),
					...(data.assigned_project_id ? ['--assigned-project', data.assigned_project_id] : []),
					...(data.resolution ? ['--resolution', data.resolution] : []),
					...(data.cp_project_id !== undefined
						? ['--cp-project-id', data.cp_project_id ?? '']
						: []),
					...(data.cp_run_id !== undefined ? ['--cp-run-id', data.cp_run_id ?? ''] : []),
					...(data.cp_session_id !== undefined
						? ['--cp-session-id', data.cp_session_id ?? '']
						: []),
					...(data.sdk_session_id !== undefined
						? ['--sdk-session-id', data.sdk_session_id ?? '']
						: []),
					...(data.run_status !== undefined ? ['--run-status', data.run_status ?? ''] : []),
					...(ifMatch ? ['--if-match', ifMatch] : []),
				];
				await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			});
			const task = await fetchTaskDetail(wrkqCli, registry, project.projectId, resolvedTaskId);
			if (!task) throw new WrkqNotFoundError('Task not found');
			res.json(taskDetailResponseSchema.parse({ task }));
		}),
	);

	router.post(
		'/ack',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = ackTasksRequestSchema.parse(req.body);
			const dbPath = getCanonicalWrkqDbPath();
			if (!dbPath) {
				throw new WrkqNotSupportedError('Task acknowledgment requires canonical WRKQ DB');
			}
			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			const args = ['ack', ...data.task_ids, ...(data.force ? ['--force'] : [])];
			await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			res.json({ ok: true });
		}),
	);

	router.post(
		'/:projectId/tasks/:taskId/archive',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const ifMatch = req.headers['if-match'] as string | undefined;
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			const existing = await fetchTaskDetail(wrkqCli, registry, project.projectId, resolvedTaskId);
			if (!existing) throw new WrkqNotFoundError('Task not found');
			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			await withWriteQueue(writeQueue, project.projectId, async () => {
				const args = [
					'set',
					resolvedTaskId,
					'--state',
					'archived',
					...(ifMatch ? ['--if-match', ifMatch] : []),
				];
				await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			});
			const task = await fetchTaskDetail(wrkqCli, registry, project.projectId, resolvedTaskId);
			if (!task) throw new WrkqNotFoundError('Task not found');
			res.json(taskDetailResponseSchema.parse({ task }));
		}),
	);

	router.post(
		'/:projectId/tasks/:taskId/restore',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const ifMatch = req.headers['if-match'] as string | undefined;
			const data =
				Object.keys(req.body ?? {}).length > 0 ? restoreTaskRequestSchema.parse(req.body) : {};
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			const existing = await fetchTaskDetail(wrkqCli, registry, project.projectId, resolvedTaskId);
			if (!existing) throw new WrkqNotFoundError('Task not found');
			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);

			// Resolve assignee if provided
			let assigneeSlug: string | undefined;
			if (data.assignee_actor_uuid) {
				assigneeSlug =
					(await resolveAssigneeSlug(wrkqCli, dbPath, data.assignee_actor_uuid)) ?? undefined;
				if (assigneeSlug) {
					await ensureProjectActor(wrkqCli, actorDirectory, dbPath, assigneeSlug);
				}
			}

			await withWriteQueue(writeQueue, project.projectId, async () => {
				// Use wrkq restore command with all supported flags
				const args = [
					'restore',
					resolvedTaskId,
					...(data.to ? ['--to', applyProjectPrefix(data.to, rootPath)] : []),
					...(data.title ? ['--title', data.title] : []),
					...(data.description !== undefined ? ['--description', data.description] : []),
					...(data.state ? ['--state', data.state] : []),
					...(data.priority !== undefined ? ['--priority', String(data.priority)] : []),
					...(data.labels !== undefined ? ['--labels', JSON.stringify(data.labels)] : []),
					...(assigneeSlug ? ['--assignee', assigneeSlug] : []),
					...(data.comment ? ['--comment', data.comment] : []),
					...(ifMatch ? ['--if-match', ifMatch] : []),
				];
				await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			});

			// If restored to a new path, use that; otherwise use resolved taskId
			const taskRef = data.to ? applyProjectPrefix(data.to, rootPath) : resolvedTaskId;
			const task = await fetchTaskDetail(wrkqCli, registry, project.projectId, taskRef);
			if (!task) throw new WrkqNotFoundError('Task not found');
			res.json(taskDetailResponseSchema.parse({ task }));
		}),
	);

	router.delete(
		'/:projectId/tasks/:taskId',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			await withWriteQueue(writeQueue, project.projectId, async () => {
				await wrkqCli.runText(['rm', resolvedTaskId, '--purge', '--yes'], {
					dbPath,
					actor: actorSlug,
				});
			});
			res.status(204).send();
		}),
	);

	// ==========================================================================
	// ASYNC TRIAGE ENDPOINTS (1 route)
	// ==========================================================================

	router.post(
		'/:projectId/tasks/:taskId/triage_wrkq',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const parseResult = triageWrkqRequestSchema.safeParse(req.body);
			if (!parseResult.success) {
				res.status(400).json(
					wrkqApiErrorSchema.parse({
						message: 'Invalid request parameters',
						details: parseResult.error.flatten(),
					}),
				);
				return;
			}

			if (!runs || !sessionRepo || !sessionBackends) {
				throw new WrkqNotSupportedError('Async triage requires run manager + session services');
			}

			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const task = await fetchTaskDetail(
				wrkqCli,
				registry,
				project.projectId,
				getParam(req, 'taskId'),
			);
			if (!task) throw new WrkqNotFoundError('Task not found');

			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);

			const backendKind = 'agent-sdk-session';
			const triageAgent = 'agent-sdk';
			const triageModel = null;
			if (!sessionBackends.isKindSupported(backendKind)) {
				res.status(400).json({ error: `Unsupported backendKind: ${backendKind}` });
				return;
			}

			const sessionRecord = sessionRepo.createSession({
				projectId: project.projectId,
				backendKind,
				name: `Triage ${task.id}`,
				source: { kind: 'batch' },
				backend: { config: { maxTurns: 30 } },
			});

			const prompt = buildTriagePrompt(task);
			const normalizedInput = {
				gatewayId: 'internal',
				conversation: { kind: 'terminal' as const },
				projectId: project.projectId,
				ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'batch' },
				content: prompt,
				metadata: {
					origin: 'webwrkq-triage',
					taskId: task.id,
					taskSlug: task.path,
					taskTitle: task.title,
					sessionId: sessionRecord.sessionId,
					mode: 'detached',
				},
				receivedAt: Date.now(),
			};

			const run = runs.enqueue(normalizedInput);
			const initialStatus = mapRunStatus(run.status) ?? 'queued';
			const initialTriageStatus = normalizeTriageStatus(initialStatus) ?? 'queued';
			let currentEtag = task.etag;

			try {
				const updatedEtag = await updateTaskFieldsWithRetry({
					wrkqCli,
					writeQueue,
					projectId: project.projectId,
					dbPath,
					actorSlug,
					taskId: task.id,
					fields: {
						cp_project_id: project.projectId,
						cp_run_id: run.runId,
						cp_session_id: sessionRecord.sessionId,
						run_status: initialStatus,
					},
					etag: currentEtag,
					metaBuilder: (current) => {
						const base = normalizeMeta(current?.meta ?? task.meta);
						return buildTriageMeta({
							base,
							status: initialTriageStatus,
							runId: run.runId,
							triageAgent,
							triageModel,
						});
					},
				});
				if (updatedEtag !== undefined) currentEtag = updatedEtag;
			} catch (err) {
				console.warn('Failed to update async triage fields:', err);
			}

			void (async () => {
				try {
					const { detail, sdkSessionId } = await waitForRunCompletion({
						runs,
						runHistory,
						sessionBackends,
						projectId: project.projectId,
						sessionId: sessionRecord.sessionId,
						runId: run.runId,
						onUpdate: async (detailUpdate, sdkId) => {
							const mappedStatus = mapRunStatus(detailUpdate.status);
							const triageStatus = normalizeTriageStatus(detailUpdate.status);
							if (!mappedStatus && !sdkId) return;
							try {
								const updatedEtag = await updateTaskFieldsWithRetry({
									wrkqCli,
									writeQueue,
									projectId: project.projectId,
									dbPath,
									actorSlug,
									taskId: task.id,
									fields: {
										...(mappedStatus ? { run_status: mappedStatus } : {}),
										...(sdkId ? { sdk_session_id: sdkId } : {}),
									},
									etag: currentEtag,
									metaBuilder: triageStatus
										? (current) => {
												const base = normalizeMeta(current?.meta ?? task.meta);
												return buildTriageMeta({
													base,
													status: triageStatus,
													runId: run.runId,
													triageAgent,
													triageModel,
												});
											}
										: undefined,
								});
								if (updatedEtag !== undefined) currentEtag = updatedEtag;
							} catch (err) {
								console.warn('Failed to update async triage status:', err);
							}
						},
					});

					const finalStatus = mapRunStatus(detail?.status);
					const finalTriageStatus = normalizeTriageStatus(detail?.status);
					if (finalStatus || sdkSessionId || finalTriageStatus) {
						try {
							const triagedAt =
								finalTriageStatus === 'completed' ? new Date().toISOString() : undefined;
							const updatedEtag = await updateTaskFieldsWithRetry({
								wrkqCli,
								writeQueue,
								projectId: project.projectId,
								dbPath,
								actorSlug,
								taskId: task.id,
								fields: {
									...(finalStatus ? { run_status: finalStatus } : {}),
									...(sdkSessionId ? { sdk_session_id: sdkSessionId } : {}),
								},
								etag: currentEtag,
								metaBuilder: finalTriageStatus
									? (current) => {
											const base = normalizeMeta(current?.meta ?? task.meta);
											return buildTriageMeta({
												base,
												status: finalTriageStatus,
												runId: run.runId,
												triagedAt,
												triageAgent,
												triageModel,
											});
										}
									: undefined,
							});
							if (updatedEtag !== undefined) currentEtag = updatedEtag;
						} catch (err) {
							console.warn('Failed to update async triage completion status:', err);
						}
					}

					const fallbackComment = `Async triage result (${run.runId}, status: unknown)\n\nNo response captured.`;
					const commentBody = truncateForComment(
						detail ? formatRunResult(detail) : fallbackComment,
						ASYNC_TRIAGE_COMMENT_MAX_CHARS,
					);
					await withWriteQueue(writeQueue, project.projectId, async () => {
						await wrkqCli.runText(['comment', 'add', task.id, '-m', commentBody], {
							dbPath,
							actor: actorSlug,
						});
					});
				} catch (err) {
					console.warn('Async triage follow-up failed:', err);
				}
			})();

			res.json(
				triageWrkqResponseSchema.parse({
					runId: run.runId,
					sessionId: sessionRecord.sessionId,
					status: initialStatus,
					task: { id: task.id, uuid: task.uuid },
				}),
			);
		}),
	);

	// Gemini variant: uses pi backend with gemini-3-pro-high model
	router.post(
		'/:projectId/tasks/:taskId/triage_wrkq_gemini',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const parseResult = triageWrkqRequestSchema.safeParse(req.body);
			if (!parseResult.success) {
				res.status(400).json(
					wrkqApiErrorSchema.parse({
						message: 'Invalid request parameters',
						details: parseResult.error.flatten(),
					}),
				);
				return;
			}

			if (!runs || !sessionRepo || !sessionBackends) {
				throw new WrkqNotSupportedError('Async triage requires run manager + session services');
			}

			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const task = await fetchTaskDetail(
				wrkqCli,
				registry,
				project.projectId,
				getParam(req, 'taskId'),
			);
			if (!task) throw new WrkqNotFoundError('Task not found');

			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);

			const backendKind = 'pi';
			const triageAgent = 'pi';
			const triageModel = 'gemini-3-pro-high';
			if (!sessionBackends.isKindSupported(backendKind)) {
				res.status(400).json({ error: `Unsupported backendKind: ${backendKind}` });
				return;
			}

			const sessionRecord = sessionRepo.createSession({
				projectId: project.projectId,
				backendKind,
				name: `Triage (Gemini) ${task.id}`,
				source: { kind: 'batch' },
				backend: {
					config: {
						model: triageModel,
						provider: 'google-antigravity',
					},
				},
			});

			const prompt = `Use skill triage-shaping to triage task ${task.id}`;
			const normalizedInput = {
				gatewayId: 'internal',
				conversation: { kind: 'terminal' as const },
				projectId: project.projectId,
				ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'batch' },
				content: prompt,
				metadata: {
					origin: 'webwrkq-triage-gemini',
					taskId: task.id,
					taskSlug: task.path,
					taskTitle: task.title,
					sessionId: sessionRecord.sessionId,
					mode: 'detached',
				},
				receivedAt: Date.now(),
			};

			const run = runs.enqueue(normalizedInput);
			const initialStatus = mapRunStatus(run.status) ?? 'queued';
			const initialTriageStatus = normalizeTriageStatus(initialStatus) ?? 'queued';
			let currentEtag = task.etag;

			try {
				const updatedEtag = await updateTaskFieldsWithRetry({
					wrkqCli,
					writeQueue,
					projectId: project.projectId,
					dbPath,
					actorSlug,
					taskId: task.id,
					fields: {
						cp_project_id: project.projectId,
						cp_run_id: run.runId,
						cp_session_id: sessionRecord.sessionId,
						run_status: initialStatus,
					},
					etag: currentEtag,
					metaBuilder: (current) => {
						const base = normalizeMeta(current?.meta ?? task.meta);
						return buildTriageMeta({
							base,
							status: initialTriageStatus,
							runId: run.runId,
							triageAgent,
							triageModel,
						});
					},
				});
				if (updatedEtag !== undefined) currentEtag = updatedEtag;
			} catch (err) {
				console.warn('Failed to update async triage (gemini) fields:', err);
			}

			void (async () => {
				try {
					const { detail, sdkSessionId } = await waitForRunCompletion({
						runs,
						runHistory,
						sessionBackends,
						projectId: project.projectId,
						sessionId: sessionRecord.sessionId,
						runId: run.runId,
						onUpdate: async (detailUpdate, sdkId) => {
							const mappedStatus = mapRunStatus(detailUpdate.status);
							const triageStatus = normalizeTriageStatus(detailUpdate.status);
							if (!mappedStatus && !sdkId) return;
							try {
								const updatedEtag = await updateTaskFieldsWithRetry({
									wrkqCli,
									writeQueue,
									projectId: project.projectId,
									dbPath,
									actorSlug,
									taskId: task.id,
									fields: {
										...(mappedStatus ? { run_status: mappedStatus } : {}),
										...(sdkId ? { sdk_session_id: sdkId } : {}),
									},
									etag: currentEtag,
									metaBuilder: triageStatus
										? (current) => {
												const base = normalizeMeta(current?.meta ?? task.meta);
												return buildTriageMeta({
													base,
													status: triageStatus,
													runId: run.runId,
													triageAgent,
													triageModel,
												});
											}
										: undefined,
								});
								if (updatedEtag !== undefined) currentEtag = updatedEtag;
							} catch (err) {
								console.warn('Failed to update async triage (gemini) status:', err);
							}
						},
					});

					const finalStatus = mapRunStatus(detail?.status);
					const finalTriageStatus = normalizeTriageStatus(detail?.status);
					if (finalStatus || sdkSessionId || finalTriageStatus) {
						try {
							const triagedAt =
								finalTriageStatus === 'completed' ? new Date().toISOString() : undefined;
							const updatedEtag = await updateTaskFieldsWithRetry({
								wrkqCli,
								writeQueue,
								projectId: project.projectId,
								dbPath,
								actorSlug,
								taskId: task.id,
								fields: {
									...(finalStatus ? { run_status: finalStatus } : {}),
									...(sdkSessionId ? { sdk_session_id: sdkSessionId } : {}),
								},
								etag: currentEtag,
								metaBuilder: finalTriageStatus
									? (current) => {
											const base = normalizeMeta(current?.meta ?? task.meta);
											return buildTriageMeta({
												base,
												status: finalTriageStatus,
												runId: run.runId,
												triagedAt,
												triageAgent,
												triageModel,
											});
										}
									: undefined,
							});
							if (updatedEtag !== undefined) currentEtag = updatedEtag;
						} catch (err) {
							console.warn('Failed to update async triage (gemini) completion status:', err);
						}
					}

					const fallbackComment = `Async triage (gemini) result (${run.runId}, status: unknown)\n\nNo response captured.`;
					const commentBody = truncateForComment(
						detail ? formatRunResult(detail) : fallbackComment,
						ASYNC_TRIAGE_COMMENT_MAX_CHARS,
					);
					await withWriteQueue(writeQueue, project.projectId, async () => {
						await wrkqCli.runText(['comment', 'add', task.id, '-m', commentBody], {
							dbPath,
							actor: actorSlug,
						});
					});
				} catch (err) {
					console.warn('Async triage (gemini) follow-up failed:', err);
				}
			})();

			res.json(
				triageWrkqResponseSchema.parse({
					runId: run.runId,
					sessionId: sessionRecord.sessionId,
					status: initialStatus,
					task: { id: task.id, uuid: task.uuid },
				}),
			);
		}),
	);

	// ==========================================================================
	// COMMENT ENDPOINTS (2 routes)
	// ==========================================================================

	router.get(
		'/:projectId/tasks/:taskId/comments',
		asyncHandler(async (req, res) => {
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			const task = await fetchTaskSummary(wrkqCli, dbPath, resolvedTaskId);
			if (!task) throw new WrkqNotFoundError('Task not found');
			const comments = await listTaskComments(wrkqCli, dbPath, resolvedTaskId);
			res.json(
				taskCommentsResponseSchema.parse({ task: { id: task.id, uuid: task.uuid }, comments }),
			);
		}),
	);

	router.post(
		'/:projectId/tasks/:taskId/comments',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createCommentRequestSchema.parse(req.body);
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			await withWriteQueue(writeQueue, project.projectId, async () => {
				const args = [
					'comment',
					'add',
					resolvedTaskId,
					'-m',
					data.body,
					...(data.meta ? ['--meta', JSON.stringify(data.meta)] : []),
				];
				await wrkqCli.runText(args, { dbPath, actor: actorSlug });
			});
			const comments = await listTaskComments(wrkqCli, dbPath, resolvedTaskId);
			const comment = comments[comments.length - 1];
			res.status(201).json(comment);
		}),
	);

	// ==========================================================================
	// SECTION ENDPOINTS (4 routes)
	// ==========================================================================

	router.get(
		'/:projectId/containers/:containerId/sections',
		asyncHandler(async (_req, _res) => {
			throw new WrkqNotSupportedError('Sections are not supported via WRKQ CLI');
		}),
	);

	router.post(
		'/:projectId/containers/:containerId/sections',
		asyncHandler(async (_req, _res) => {
			throw new WrkqNotSupportedError('Sections are not supported via WRKQ CLI');
		}),
	);

	router.get(
		'/:projectId/sections/:sectionId',
		asyncHandler(async (_req, _res) => {
			throw new WrkqNotSupportedError('Sections are not supported via WRKQ CLI');
		}),
	);

	router.patch(
		'/:projectId/sections/:sectionId',
		asyncHandler(async (_req, _res) => {
			throw new WrkqNotSupportedError('Sections are not supported via WRKQ CLI');
		}),
	);

	// ==========================================================================
	// RELATION ENDPOINTS (3 routes)
	// ==========================================================================

	router.get(
		'/:projectId/tasks/:taskId/relations',
		asyncHandler(async (req, res) => {
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			const task = await fetchTaskSummary(wrkqCli, dbPath, resolvedTaskId);
			if (!task) throw new WrkqNotFoundError('Task not found');
			const relations = await listTaskRelations(wrkqCli, dbPath, resolvedTaskId);
			res.json(
				taskRelationsResponseSchema.parse({ task: { uuid: task.uuid, id: task.id }, ...relations }),
			);
		}),
	);

	router.post(
		'/:projectId/tasks/:taskId/relations',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createTaskRelationRequestSchema.parse(req.body);
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			await withWriteQueue(writeQueue, project.projectId, async () => {
				await wrkqCli.runText(['relation', 'add', resolvedTaskId, data.kind, data.to_task_uuid], {
					dbPath,
					actor: actorSlug,
				});
			});
			const relations = await listTaskRelations(wrkqCli, dbPath, resolvedTaskId);
			const task = await fetchTaskSummary(wrkqCli, dbPath, resolvedTaskId);
			if (!task) throw new WrkqNotFoundError('Task not found');
			res.status(201).json(
				taskRelationsResponseSchema.parse({
					task: { uuid: task.uuid, id: task.id },
					...relations,
				}),
			);
		}),
	);

	router.delete(
		'/:projectId/tasks/:taskId/relations/:toTaskId/:kind',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const project = getWrkqProject(registry, getParam(req, 'projectId'));
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);

			// Resolve taskId to a valid reference (supports T-xxxxx, UUID, path, or bare slug)
			const resolvedTaskId = await resolveTaskRef(
				wrkqCli,
				dbPath,
				getParam(req, 'taskId'),
				rootPath,
			);
			if (!resolvedTaskId) throw new WrkqNotFoundError('Task not found');

			await ensureRequestActor(wrkqCli, actorDirectory, dbPath, actorSlug);
			await withWriteQueue(writeQueue, project.projectId, async () => {
				await wrkqCli.runText(
					['relation', 'rm', resolvedTaskId, getParam(req, 'kind'), getParam(req, 'toTaskId')],
					{
						dbPath,
						actor: actorSlug,
					},
				);
			});
			const relations = await listTaskRelations(wrkqCli, dbPath, resolvedTaskId);
			const task = await fetchTaskSummary(wrkqCli, dbPath, resolvedTaskId);
			if (!task) throw new WrkqNotFoundError('Task not found');
			res.json(
				taskRelationsResponseSchema.parse({ task: { uuid: task.uuid, id: task.id }, ...relations }),
			);
		}),
	);

	// ==========================================================================
	// ACTOR DIRECTORY (3 routes)
	// ==========================================================================

	router.get(
		'/actors',
		asyncHandler(async (_req, res) => {
			if (!actorDirectory) throw new WrkqNotSupportedError('Actor directory not configured');
			const actors = actorDirectory.list();
			res.json(wrkqActorsResponseSchema.parse({ actors }));
		}),
	);

	router.post(
		'/actors',
		asyncHandler(async (req, res) => {
			if (!actorDirectory) throw new WrkqNotSupportedError('Actor directory not configured');
			const data = createWrkqActorRequestSchema.parse(req.body);
			const actor = actorDirectory.create({
				slug: data.slug,
				display_name: data.display_name,
				role: data.role,
				meta: data.meta,
			});
			res.status(201).json(wrkqActorResponseSchema.parse({ actor }));
		}),
	);

	router.patch(
		'/actors/:actorId',
		asyncHandler(async (req, res) => {
			if (!actorDirectory) throw new WrkqNotSupportedError('Actor directory not configured');
			const data = updateWrkqActorRequestSchema.parse(req.body);
			const actor = actorDirectory.update(getParam(req, 'actorId'), data);
			res.json(wrkqActorResponseSchema.parse({ actor }));
		}),
	);

	// ==========================================================================
	// SYNC ENDPOINTS
	// ==========================================================================

	router.post(
		'/sync/export',
		asyncHandler(async (req, res) => {
			const data = syncExportRequestSchema.parse(req.body);
			const project = getWrkqProject(registry, data.projectId);
			const dbPath = resolveWrkqDbPath(project);
			const rootPath = projectRootPath(project.projectId);
			const exportDir = await createTempDir(stateDir, 'export-');
			const archivePath = join(exportDir, `wrkq-export-${data.projectId}-${randomUUID()}.tar.gz`);
			const bundleDir = join(exportDir, 'bundle');

			try {
				await writeJson(join(exportDir, 'manifest.json'), {
					project_id: data.projectId,
					scope: data.scope,
					exported_at: new Date().toISOString(),
					cursor: data.since ?? null,
				});
				await fs.copyFile(dbPath, join(exportDir, 'wrkq.db'));
				if (data.includeAttachments) {
					const attachDir = process.env.WRKQ_ATTACH_DIR;
					if (attachDir) {
						await copyDirIfExists(attachDir, join(exportDir, 'attachments'));
					}
				}

				await fs.mkdir(bundleDir, { recursive: true });
				const baseArgs = ['bundle', 'create', '--out', bundleDir];
				if (data.includeAttachments) baseArgs.push('--with-attachments');
				if (!data.includeEvents) baseArgs.push('--no-events');

				const scopedArgs = [...baseArgs];
				if (data.scope === 'project') {
					scopedArgs.push('--project', rootPath);
					for (const path of data.paths ?? []) {
						scopedArgs.push('--path-prefix', applyProjectPrefix(path, rootPath));
					}
				}
				if (data.includeRefs) scopedArgs.push('--include-refs');

				try {
					await wrkqCli.runText(scopedArgs, { dbPath });
				} catch (err) {
					if (isUnknownFlagError(err)) {
						await wrkqCli.runText(baseArgs, { dbPath });
					} else {
						throw err;
					}
				}

				await createTarball(exportDir, archivePath);
			} catch (err) {
				await fs.rm(exportDir, { recursive: true, force: true });
				throw err;
			}

			res.download(archivePath, `wrkq-export-${data.projectId}.tar.gz`, async (err) => {
				await fs.rm(exportDir, { recursive: true, force: true });
				if (err) {
					console.warn('Failed to send wrkq export archive', err);
				}
			});
		}),
	);

	router.post(
		'/sync/import',
		raw({ type: '*/*', limit: '500mb' }),
		asyncHandler(async (req, res) => {
			if (!Buffer.isBuffer(req.body)) {
				throw new WrkqNotSupportedError('Expected binary bundle archive');
			}
			const canonicalDbPath = getCanonicalWrkqDbPath();
			const fallbackProject = getWrkqEnabledProjects(registry)[0];
			const dbPath =
				canonicalDbPath ?? (fallbackProject ? resolveWrkqDbPath(fallbackProject) : undefined);
			if (!dbPath) throw new WrkqDbUnavailableError('No wrkq database configured');

			const importDir = await createTempDir(stateDir, 'import-');
			const archivePath = join(importDir, 'bundle.tar.gz');
			let responseBody: unknown;
			let status = 200;

			try {
				await fs.writeFile(archivePath, req.body as Buffer);
				await extractTarball(archivePath, importDir);
				const bundleDir = join(importDir, 'bundle');
				const bundleExists = await fs
					.stat(bundleDir)
					.then(() => true)
					.catch(() => false);
				const applyFrom = bundleExists ? bundleDir : importDir;

				try {
					await ensureProjectActor(wrkqCli, actorDirectory, dbPath, SYSTEM_ACTOR_SLUG);
					const result = (await wrkqCli.runAdmJson(['bundle', 'apply', '--from', applyFrom], {
						dbPath,
						actor: SYSTEM_ACTOR_SLUG,
					})) as Record<string, unknown> | null;
					responseBody = syncImportResponseSchema.parse({
						applied: Number(result?.tasks_applied ?? 0),
						skipped: Number(result?.tasks_failed ?? 0),
						conflicts: Number((result?.conflicts as string[] | undefined)?.length ?? 0),
						conflictTasks: (result?.conflicts as string[] | undefined) ?? [],
						message: (result?.errors as string[] | undefined)?.join('; ') ?? undefined,
					});
				} catch (err) {
					if (err instanceof WrkqCliError) {
						const parsed = parseJsonSafe(err.stdout) as Record<string, unknown> | null;
						if (parsed) {
							const conflicts = (parsed.conflicts as string[] | undefined) ?? [];
							status = err.code === 4 || conflicts.length > 0 ? 409 : 500;
							responseBody = syncImportResponseSchema.parse({
								applied: Number(parsed.tasks_applied ?? 0),
								skipped: Number(parsed.tasks_failed ?? 0),
								conflicts: Number(conflicts.length),
								conflictTasks: conflicts,
								message: (parsed.errors as string[] | undefined)?.join('; ') ?? err.message,
							});
						} else {
							throw err;
						}
					} else {
						throw err;
					}
				}
			} finally {
				await fs.rm(importDir, { recursive: true, force: true });
			}

			res.status(status).json(responseBody);
		}),
	);

	// ==========================================================================
	// METRICS / HEALTH
	// ==========================================================================

	router.get(
		'/metrics',
		asyncHandler(async (_req, res) => {
			const projects = getWrkqEnabledProjects(registry);
			const canonicalDbPath = getCanonicalWrkqDbPath();
			let health: Array<Record<string, unknown>>;

			if (canonicalDbPath) {
				let doctor: unknown;
				let error: string | null = null;
				try {
					doctor = await wrkqCli.runAdmJson(['doctor'], { dbPath: canonicalDbPath });
				} catch (err) {
					error = err instanceof Error ? err.message : 'unknown error';
				}
				health = projects.map((project) => ({
					projectId: project.projectId,
					projectName: project.wrkqDisplayName || project.projectId,
					dbPath: canonicalDbPath,
					...(error ? { error } : { doctor }),
				}));
			} else {
				health = await Promise.all(
					projects.map(async (project) => {
						const dbPath = resolveWrkqDbPath(project);
						try {
							const doctor = await wrkqCli.runAdmJson(['doctor'], { dbPath });
							return {
								projectId: project.projectId,
								projectName: project.wrkqDisplayName || project.projectId,
								dbPath,
								doctor,
							};
						} catch (err) {
							return {
								projectId: project.projectId,
								projectName: project.wrkqDisplayName || project.projectId,
								dbPath,
								error: err instanceof Error ? err.message : 'unknown error',
							};
						}
					}),
				);
			}

			res.json({
				cli: wrkqCli.getMetrics(),
				index: index?.getStatus() ?? null,
				projects: health,
			});
		}),
	);

	// ==========================================================================
	// CROSS-PROJECT MOVE/COPY
	// ==========================================================================

	router.post(
		'/tasks/:globalTaskId/move',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = crossProjectTaskMoveRequestSchema.parse(req.body);
			const { projectId: sourceProjectId, taskId: sourceTaskId } = parseGlobalTaskId(
				getParam(req, 'globalTaskId'),
			);
			const sourceProject = getWrkqProject(registry, sourceProjectId);
			const destProject = getWrkqProject(registry, data.toProjectId);
			const sourceDb = resolveWrkqDbPath(sourceProject);
			const destDb = resolveWrkqDbPath(destProject);
			const sameDb = sourceDb === destDb;
			const destRootPath = projectRootPath(destProject.projectId);
			await ensureRequestActor(wrkqCli, actorDirectory, sourceDb, actorSlug);
			await ensureRequestActor(wrkqCli, actorDirectory, destDb, actorSlug);

			if (data.copyAttachments) {
				throw new WrkqNotSupportedError('Cross-project attachment copy is not supported');
			}

			const sourceTask = await fetchTaskDetail(wrkqCli, registry, sourceProjectId, sourceTaskId);
			if (!sourceTask) throw new WrkqNotFoundError('Task not found');
			if (data.preserveAssignee && sourceTask.assignee?.slug) {
				await ensureProjectActor(wrkqCli, actorDirectory, destDb, sourceTask.assignee.slug);
			}

			const destContainers = await fetchContainers(wrkqCli, destDb, destRootPath);
			const destContainerMaps = buildContainerMaps(destContainers);
			const destPathInput = applyProjectPrefix(data.toContainerPath, destRootPath);
			const destContainer = destContainers.find((entry) => entry.path === destPathInput);
			if (!destContainer) throw new WrkqNotFoundError('Destination container not found');

			const destContainerPath = destContainer.path;
			let destSlug = sourceTask.slug;
			let destPath = `${destContainerPath}/${destSlug}`;

			// Check if UUID already exists in destination (for round-trip moves)
			let existingInDest: WrkqCatTask | null = null;
			if (!sameDb) {
				existingInDest = await findTaskByUuid(wrkqCli, destDb, sourceTask.uuid);
				if (
					existingInDest &&
					!destContainerMaps.byUuid.has(existingInDest.project_uuid) &&
					!destContainerMaps.byId.has(existingInDest.project_id)
				) {
					existingInDest = null;
				}
			}

			// If the destination path is already occupied, fetch it to determine if it matches our UUID.
			const existingByPath = await findTaskByPath(wrkqCli, destDb, destPath);
			if (existingByPath) {
				if (existingByPath.uuid === sourceTask.uuid) {
					if (!sameDb) existingInDest = existingByPath;
				} else {
					// Another task already uses this slug (even if deleted). Pick a unique path.
					({ slug: destSlug, path: destPath } = await resolveUniqueTaskPath(
						wrkqCli,
						destDb,
						destContainerPath,
						sourceTask.slug,
						sourceTask.id,
					));
				}
			}

			if (existingInDest) {
				// UUID exists in destination
				if (existingInDest.state !== 'deleted') {
					throw new WrkqConflictError(
						'Task with this UUID already exists and is active in destination project',
					);
				}
			}

			if (sameDb) {
				// Same-DB move: use wrkq mv for atomic move preserving all fields
				await withWriteQueue(writeQueue, sourceProject.projectId, async () => {
					await wrkqCli.runText(['mv', sourceTask.id, destPath], {
						dbPath: sourceDb,
						actor: actorSlug,
					});
					// Add comment noting the move
					await wrkqCli.runText(
						['comment', 'add', sourceTask.id, '-m', `Moved from project ${sourceProjectId}`],
						{ dbPath: sourceDb, actor: actorSlug },
					);
				});

				const destTask = await fetchTaskDetail(wrkqCli, registry, destProject.projectId, destPath);
				if (!destTask) throw new WrkqNotFoundError('Destination task not found');

				// For same-DB moves, source and destination are the same task (same UUID).
				// Return sourceTask (pre-move snapshot) as source for API consistency.
				res.json(
					crossProjectTaskMoveResponseSchema.parse({
						source: sourceTask,
						destination: destTask,
					}),
				);
				return;
			}

			// Collect comments before deleting source (we need this data for copying)
			const sourceComments = await listTaskComments(wrkqCli, sourceDb, sourceTaskId);

			// ==========================================================================
			// TWO-PHASE MOVE: Delete source FIRST, then create destination
			// This prevents duplicates if the operation is interrupted.
			// If interrupted after delete but before create, the task is recoverable
			// via restore (deleted state). If we did create-first, an interruption
			// would leave duplicates (both source and destination active).
			// ==========================================================================

			// Phase 1: Delete source task (mark as deleted, not permanent)
			await withWriteQueue(writeQueue, sourceProject.projectId, async () => {
				await wrkqCli.runText(['set', sourceTask.id, '--state', 'deleted'], {
					dbPath: sourceDb,
					actor: actorSlug,
				});
			});

			// Phase 2: Create/restore destination (with rollback to restore source if this fails)
			let destTaskRef: string;
			try {
				if (existingInDest) {
					// Task was previously moved here and deleted - restore it with updates
					const restoreSlug = existingInDest.slug || sourceTask.slug;
					const restorePath = `${destContainerPath}/${restoreSlug}`;
					await withWriteQueue(writeQueue, destProject.projectId, async () => {
						const args = [
							'restore',
							existingInDest.uuid,
							'--to',
							restorePath,
							'--title',
							sourceTask.title,
							...(sourceTask.description ? ['--description', sourceTask.description] : []),
							...(sourceTask.priority ? ['--priority', String(sourceTask.priority)] : []),
							...(sourceTask.labels.length ? ['--labels', JSON.stringify(sourceTask.labels)] : []),
							...(data.preserveAssignee && sourceTask.assignee?.slug
								? ['--assignee', sourceTask.assignee.slug]
								: []),
							...(data.preserveState !== false && sourceTask.state !== 'open'
								? ['--state', sourceTask.state]
								: []),
							'--comment',
							`Restored from project ${sourceProjectId}`,
						];
						await wrkqCli.runText(args, { dbPath: destDb, actor: actorSlug });
						const metaArgs = buildMetaArg(sourceTask.meta);
						if (metaArgs.length > 0) {
							await wrkqCli.runText(['set', existingInDest.uuid, ...metaArgs], {
								dbPath: destDb,
								actor: actorSlug,
							});
						}
					});
					destTaskRef = existingInDest.uuid;
				} else {
					// UUID doesn't exist in destination - create with force-uuid to preserve identity
					const createDestTask = async () => {
						const args = [
							'touch',
							destPath,
							'--force-uuid',
							sourceTask.uuid,
							'-t',
							sourceTask.title,
							...(sourceTask.description ? ['-d', sourceTask.description] : []),
							...(sourceTask.priority ? ['--priority', String(sourceTask.priority)] : []),
							...(sourceTask.kind ? ['--kind', sourceTask.kind] : []),
							...(sourceTask.due_at ? ['--due-at', sourceTask.due_at] : []),
							...(sourceTask.start_at ? ['--start-at', sourceTask.start_at] : []),
							...(sourceTask.labels.length ? ['--labels', JSON.stringify(sourceTask.labels)] : []),
							...buildMetaArg(sourceTask.meta),
							...(data.preserveAssignee && sourceTask.assignee?.slug
								? ['--assignee', sourceTask.assignee.slug]
								: []),
							...(data.preserveState !== false && sourceTask.state !== 'open'
								? ['--state', sourceTask.state]
								: []),
						];
						await wrkqCli.runText(args, { dbPath: destDb, actor: actorSlug });
					};

					// Retry with suffix if slug conflict (different UUID at same path)
					// biome-ignore lint/correctness/noUnreachable: loop exits via break/throw, increment unused but clarifies intent
					for (let attempt = 0; attempt < 3; attempt += 1) {
						try {
							await withWriteQueue(writeQueue, destProject.projectId, createDestTask);
							break;
						} catch (err) {
							if (attempt < 2 && isUniqueSlugConflict(err)) {
								// Slug conflict - try alternative path
								const altPath = `${destContainerPath}/${destSlug}-${sourceTask.id.toLowerCase()}`;
								const altArgs = [
									'touch',
									altPath,
									'--force-uuid',
									sourceTask.uuid,
									'-t',
									sourceTask.title,
									...(sourceTask.description ? ['-d', sourceTask.description] : []),
									...(sourceTask.priority ? ['--priority', String(sourceTask.priority)] : []),
									...(sourceTask.kind ? ['--kind', sourceTask.kind] : []),
									...(sourceTask.due_at ? ['--due-at', sourceTask.due_at] : []),
									...(sourceTask.start_at ? ['--start-at', sourceTask.start_at] : []),
									...(sourceTask.labels.length
										? ['--labels', JSON.stringify(sourceTask.labels)]
										: []),
									...buildMetaArg(sourceTask.meta),
									...(data.preserveAssignee && sourceTask.assignee?.slug
										? ['--assignee', sourceTask.assignee.slug]
										: []),
									...(data.preserveState !== false && sourceTask.state !== 'open'
										? ['--state', sourceTask.state]
										: []),
								];
								await wrkqCli.runText(altArgs, { dbPath: destDb, actor: actorSlug });
								break;
							}
							throw err;
						}
					}
					destTaskRef = sourceTask.uuid;
				}
			} catch (destCreateError) {
				// Rollback: restore the source task we just deleted
				try {
					await withWriteQueue(writeQueue, sourceProject.projectId, async () => {
						await wrkqCli.runText(['restore', sourceTask.uuid], {
							dbPath: sourceDb,
							actor: actorSlug,
						});
					});
				} catch (rollbackError) {
					console.error(
						'Failed to restore source task after destination creation failed:',
						rollbackError,
					);
				}
				throw destCreateError;
			}

			const destTask = await fetchTaskDetail(wrkqCli, registry, destProject.projectId, destTaskRef);
			if (!destTask) throw new WrkqNotFoundError('Destination task not found');

			// Copy comments with deduplication (skip if source_comment_id already exists)
			const destComments = await listTaskComments(wrkqCli, destDb, destTask.id);
			const existingCommentIds = new Set(
				destComments
					.filter((c) => c.meta && typeof c.meta === 'object' && 'source_comment_id' in c.meta)
					.map((c) => (c.meta as Record<string, unknown>).source_comment_id as string),
			);

			for (const comment of sourceComments) {
				// Skip if this comment was already copied
				if (existingCommentIds.has(comment.id)) continue;

				await ensureProjectActor(wrkqCli, actorDirectory, destDb, comment.actor_slug);
				const meta = {
					source_project_id: sourceProjectId,
					source_task_id: sourceTask.id,
					source_task_uuid: sourceTask.uuid,
					source_comment_id: comment.id,
					source_created_at: comment.created_at,
					copied_at: new Date().toISOString(),
				};
				await wrkqCli.runText(
					['comment', 'add', destTask.id, '-m', comment.body, '--meta', JSON.stringify(meta)],
					{ dbPath: destDb, actor: comment.actor_slug },
				);
			}

			// Link relation only for same-project moves (cross-project can't link)
			if (data.linkRelation !== false && sourceProjectId === destProject.projectId) {
				await wrkqCli.runText(['relation', 'add', sourceTask.id, 'relates_to', destTask.id], {
					dbPath: sourceDb,
					actor: actorSlug,
				});
			}

			const updatedSource = await fetchTaskDetail(
				wrkqCli,
				registry,
				sourceProjectId,
				sourceTask.id,
			);
			if (!updatedSource) throw new WrkqNotFoundError('Task not found');
			res.json(
				crossProjectTaskMoveResponseSchema.parse({ source: updatedSource, destination: destTask }),
			);
		}),
	);

	router.post(
		'/tasks/:globalTaskId/copy',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = crossProjectTaskMoveRequestSchema.parse(req.body);
			const { projectId: sourceProjectId, taskId: sourceTaskId } = parseGlobalTaskId(
				getParam(req, 'globalTaskId'),
			);
			const sourceProject = getWrkqProject(registry, sourceProjectId);
			const destProject = getWrkqProject(registry, data.toProjectId);
			const sourceDb = resolveWrkqDbPath(sourceProject);
			const destDb = resolveWrkqDbPath(destProject);
			const destRootPath = projectRootPath(destProject.projectId);
			await ensureRequestActor(wrkqCli, actorDirectory, sourceDb, actorSlug);
			await ensureRequestActor(wrkqCli, actorDirectory, destDb, actorSlug);

			if (data.copyAttachments) {
				throw new WrkqNotSupportedError('Cross-project attachment copy is not supported');
			}

			const sourceTask = await fetchTaskDetail(wrkqCli, registry, sourceProjectId, sourceTaskId);
			if (!sourceTask) throw new WrkqNotFoundError('Task not found');
			if (data.preserveAssignee && sourceTask.assignee?.slug) {
				await ensureProjectActor(wrkqCli, actorDirectory, destDb, sourceTask.assignee.slug);
			}

			const destContainers = await fetchContainers(wrkqCli, destDb, destRootPath);
			const destPathInput = applyProjectPrefix(data.toContainerPath, destRootPath);
			const destContainer = destContainers.find((entry) => entry.path === destPathInput);
			if (!destContainer) throw new WrkqNotFoundError('Destination container not found');

			let destSlug = sourceTask.slug;
			let destPath = `${destContainer.path}/${destSlug}`;
			({ slug: destSlug, path: destPath } = await resolveUniqueTaskPath(
				wrkqCli,
				destDb,
				destContainer.path,
				sourceTask.slug,
				sourceTask.id,
			));

			const createDestTask = async () => {
				const args = [
					'touch',
					destPath,
					'-t',
					sourceTask.title,
					...(sourceTask.description ? ['-d', sourceTask.description] : []),
					...(sourceTask.priority ? ['--priority', String(sourceTask.priority)] : []),
					...(sourceTask.kind ? ['--kind', sourceTask.kind] : []),
					...(sourceTask.due_at ? ['--due-at', sourceTask.due_at] : []),
					...(sourceTask.start_at ? ['--start-at', sourceTask.start_at] : []),
					...(sourceTask.labels.length ? ['--labels', JSON.stringify(sourceTask.labels)] : []),
					...buildMetaArg(sourceTask.meta),
					...(data.preserveAssignee && sourceTask.assignee?.slug
						? ['--assignee', sourceTask.assignee.slug]
						: []),
				];
				await wrkqCli.runText(args, { dbPath: destDb, actor: actorSlug });
			};

			for (let attempt = 0; attempt < 2; attempt += 1) {
				try {
					await withWriteQueue(writeQueue, destProject.projectId, createDestTask);
					break;
				} catch (err) {
					if (attempt === 0 && isUniqueSlugConflict(err)) {
						({ slug: destSlug, path: destPath } = await resolveUniqueTaskPath(
							wrkqCli,
							destDb,
							destContainer.path,
							sourceTask.slug,
							sourceTask.id,
						));
						continue;
					}
					throw err;
				}
			}

			const destTask = await fetchTaskDetail(wrkqCli, registry, destProject.projectId, destPath);
			if (!destTask) throw new WrkqNotFoundError('Destination task not found');

			const comments = await listTaskComments(wrkqCli, sourceDb, sourceTaskId);
			for (const comment of comments) {
				await ensureProjectActor(wrkqCli, actorDirectory, destDb, comment.actor_slug);
				const meta = {
					source_project_id: sourceProjectId,
					source_task_id: sourceTask.id,
					source_task_uuid: sourceTask.uuid,
					source_comment_id: comment.id,
					source_created_at: comment.created_at,
					copied_at: new Date().toISOString(),
				};
				await wrkqCli.runText(
					['comment', 'add', destTask.id, '-m', comment.body, '--meta', JSON.stringify(meta)],
					{ dbPath: destDb, actor: comment.actor_slug },
				);
			}

			if (data.linkRelation !== false && sourceProjectId === destProject.projectId) {
				await wrkqCli.runText(['relation', 'add', sourceTask.id, 'relates_to', destTask.id], {
					dbPath: sourceDb,
					actor: actorSlug,
				});
			}

			res.json(
				crossProjectTaskMoveResponseSchema.parse({ source: sourceTask, destination: destTask }),
			);
		}),
	);

	// ==========================================================================
	// ERROR HANDLER
	// ==========================================================================

	router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
		if (err instanceof WrkqCliError) {
			const mapped = mapCliError(err);
			if (mapped instanceof WrkqDbUnavailableError) {
				return res.status(503).json(wrkqApiErrorSchema.parse({ message: mapped.message }));
			}
			if (mapped instanceof WrkqNotFoundError) {
				return res.status(404).json(wrkqApiErrorSchema.parse({ message: mapped.message }));
			}
			if (mapped instanceof WrkqConflictError) {
				return res.status(409).json(wrkqApiErrorSchema.parse({ message: mapped.message }));
			}
		}

		if (err instanceof WrkqDbUnavailableError) {
			return res
				.status(503)
				.json(wrkqApiErrorSchema.parse({ message: err.message, details: err.cause?.message }));
		}

		if (err instanceof WrkqNotFoundError) {
			return res.status(404).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof WrkqConflictError) {
			return res.status(409).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof WrkqNotSupportedError) {
			return res.status(501).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof z.ZodError) {
			return res.status(400).json(
				wrkqApiErrorSchema.parse({
					message: 'Invalid request parameters',
					details: err.flatten(),
				}),
			);
		}

		console.error('Unhandled WRKQ API error', err);
		return res.status(500).json(wrkqApiErrorSchema.parse({ message: 'Unexpected server error' }));
	});

	return router;
}
