/**
 * WRKQ Router
 *
 * Express router for WRKQ task management endpoints.
 * Mounted at /admin/wrkq in the control-plane.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import type { Database as SqlJsDatabase } from 'sql.js';
import { z } from 'zod';
import {
	taskStateSchema,
	taskKindSchema,
	containerKindSchema,
	sectionRoleSchema,
	actorRoleSchema,
	taskListQuerySchema,
	createTaskRequestSchema,
	updateTaskRequestSchema,
	createCommentRequestSchema,
	createSectionRequestSchema,
	updateSectionRequestSchema,
	createTaskRelationRequestSchema,
	containersTreeResponseSchema,
	taskListResponseSchema,
	projectTasksResponseSchema,
	crossProjectTasksResponseSchema,
	taskDetailResponseSchema,
	taskCommentsResponseSchema,
	sectionListResponseSchema,
	sectionDetailResponseSchema,
	taskRelationsResponseSchema,
	crossProjectContainersTreeSchema,
	wrkqApiErrorSchema,
	type ContainerNode,
	type TaskListItem,
	type ProjectTaskListItem,
	type TaskDetail,
	type TaskComment,
	type Section,
	type TaskRelationWithTasks,
} from '@lherron/shared';
import type { ProjectRegistry } from './registry.js';
import {
	withWrkqDb,
	withWrkqDbWrite,
	runAll,
	parseLabels,
	parseMeta,
	generateNextId,
	getActorUuid,
	getWrkqEnabledProjects,
	WrkqDbUnavailableError,
	WrkqNotFoundError,
	WrkqConflictError,
} from './services/wrkq-db.js';

export interface WrkqRouterDeps {
	registry: ProjectRegistry;
	authToken: string;
}

function tokenOk(req: Request, authToken: string): boolean {
	const token = req.headers['x-rex-token'];
	return token === authToken;
}

function resolveActor(req: Request): string {
	return (req.headers['x-wrkq-actor'] as string) || process.env.WRKQ_ACTOR || 'codex-agent';
}

const asyncHandler =
	(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
	(req: Request, res: Response, next: NextFunction) =>
		Promise.resolve(fn(req, res, next)).catch(next);

// ============================================================================
// CONTAINER HELPERS
// ============================================================================

function findContainer(db: SqlJsDatabase, idOrUuid: string) {
	const rows = runAll<{
		uuid: string;
		id: string;
		slug: string;
		title: string;
		path: string;
		parent_uuid: string | null;
		etag: number;
	}>(
		db,
		`
      SELECT c.uuid,
             c.id,
             c.slug,
             COALESCE(c.title, c.slug) AS title,
             cp.path,
             c.parent_uuid,
             c.etag
        FROM containers c
        JOIN v_container_paths cp ON cp.uuid = c.uuid
       WHERE c.id = ? OR c.uuid = ?
       LIMIT 1
    `,
		[idOrUuid, idOrUuid]
	);

	return rows[0];
}

function computeContainerTree(db: SqlJsDatabase): ContainerNode[] {
	const containers = runAll<{
		uuid: string;
		id: string;
		slug: string;
		title: string;
		parent_uuid: string | null;
		kind: string;
		sort_index: number;
		section_uuid: string | null;
		etag: number;
		path: string;
	}>(
		db,
		`SELECT c.uuid,
            c.id,
            c.slug,
            COALESCE(c.title, c.slug) AS title,
            c.parent_uuid,
            c.kind,
            c.sort_index,
            c.section_uuid,
            c.etag,
            cp.path
       FROM containers c
       JOIN v_container_paths cp ON cp.uuid = c.uuid
       ORDER BY cp.path ASC`
	);

	const taskCounts = runAll<{ container_uuid: string; total_task_count: number; open_task_count: number }>(
		db,
		`SELECT project_uuid AS container_uuid,
            COUNT(*) AS total_task_count,
            SUM(CASE WHEN state IN ('open','in_progress','blocked') THEN 1 ELSE 0 END) AS open_task_count
       FROM tasks
   GROUP BY project_uuid`
	);

	const countMap = new Map(
		taskCounts.map((row) => [
			row.container_uuid,
			{ total: Number(row.total_task_count ?? 0), open: Number(row.open_task_count ?? 0) },
		])
	);

	const nodes = new Map<string, ContainerNode>();
	const roots: ContainerNode[] = [];

	containers.forEach((row) => {
		const counts = countMap.get(row.uuid) ?? { total: 0, open: 0 };
		nodes.set(row.uuid, {
			uuid: row.uuid,
			id: row.id,
			slug: row.slug,
			title: row.title,
			path: row.path,
			parent_uuid: row.parent_uuid,
			kind: containerKindSchema.parse(row.kind),
			sort_index: Number(row.sort_index),
			section_uuid: row.section_uuid,
			etag: row.etag,
			open_task_count: counts.open,
			total_task_count: counts.total,
			children: [],
		});
	});

	nodes.forEach((node) => {
		if (node.parent_uuid && nodes.has(node.parent_uuid)) {
			nodes.get(node.parent_uuid)!.children.push(node);
		} else {
			roots.push(node);
		}
	});

	nodes.forEach((node) => {
		node.children.sort((a: ContainerNode, b: ContainerNode) => a.path.localeCompare(b.path));
	});
	roots.sort((a, b) => a.path.localeCompare(b.path));

	const rollupCounts = (node: ContainerNode) => {
		let open = node.open_task_count;
		let total = node.total_task_count;
		node.children.forEach((child: ContainerNode) => {
			const childCounts = rollupCounts(child);
			open += childCounts.open;
			total += childCounts.total;
		});
		node.open_task_count = open;
		node.total_task_count = total;
		return { open, total };
	};

	roots.forEach((root) => rollupCounts(root));
	return roots;
}

// ============================================================================
// TASK HELPERS
// ============================================================================

type TaskListQuery = z.infer<typeof taskListQuerySchema>;

function orderByClause(sort: TaskListQuery['sort'], direction?: string, prefix = '') {
	const p = prefix ? `${prefix}.` : '';
	const dir = direction === 'desc' ? 'DESC' : 'ASC';
	switch (sort) {
		case 'priority':
			return `${p}priority ${dir}, ${p}updated_at DESC`;
		case 'due':
			return `CASE WHEN ${p}due_at IS NULL THEN 1 ELSE 0 END ASC, ${p}due_at ${dir}`;
		case 'updated_at':
			return `${p}updated_at ${dir === 'ASC' ? 'ASC' : 'DESC'}`;
		default:
			return `${p}priority ASC`;
	}
}

function buildStateFilterClause(states: string[], prefix = 't'): string {
	if (states.length === 0) return '';
	const quoted = states.map((s) => `'${s}'`).join(',');
	return `AND ${prefix}.state IN (${quoted})`;
}

function fetchTasksForContainer(db: SqlJsDatabase, containerUuid: string, query: TaskListQuery): TaskListItem[] {
	const orderClause = orderByClause(query.sort, query.direction, 't');
	const filterClause = buildStateFilterClause(query.filter, 't');

	const rows = runAll<{
		uuid: string;
		id: string;
		slug: string;
		title: string;
		state: string;
		priority: number;
		kind: string;
		parent_task_uuid: string | null;
		assignee_actor_uuid: string | null;
		assignee_slug: string | null;
		assignee_role: string | null;
		due_at: string | null;
		labels: string | null;
		updated_at: string;
		etag: number;
	}>(
		db,
		`SELECT t.uuid, t.id, t.slug, t.title, t.state, t.priority, t.kind,
            t.parent_task_uuid, t.assignee_actor_uuid,
            a.slug AS assignee_slug, a.role AS assignee_role,
            t.due_at, t.labels, t.updated_at, t.etag
       FROM tasks t
       LEFT JOIN actors a ON a.uuid = t.assignee_actor_uuid
      WHERE t.project_uuid = ?
        ${filterClause}
   ORDER BY ${orderClause}
      LIMIT ?`,
		[containerUuid, query.limit]
	);

	return rows.map<TaskListItem>((row) => ({
		uuid: row.uuid,
		id: row.id,
		slug: row.slug,
		title: row.title,
		state: taskStateSchema.parse(row.state),
		priority: Number(row.priority),
		kind: taskKindSchema.parse(row.kind),
		parent_task_uuid: row.parent_task_uuid,
		assignee: row.assignee_actor_uuid
			? {
					uuid: row.assignee_actor_uuid,
					slug: row.assignee_slug!,
					role: actorRoleSchema.parse(row.assignee_role),
				}
			: null,
		due_at: row.due_at ?? null,
		labels: parseLabels(row.labels),
		updated_at: row.updated_at,
		etag: Number(row.etag),
	}));
}

function fetchAllProjectTasks(db: SqlJsDatabase, query: TaskListQuery): ProjectTaskListItem[] {
	const orderClause = orderByClause(query.sort, query.direction, 't');
	const filterClause = buildStateFilterClause(query.filter, 't');

	const rows = runAll<{
		uuid: string;
		id: string;
		slug: string;
		title: string;
		state: string;
		priority: number;
		kind: string;
		parent_task_uuid: string | null;
		assignee_actor_uuid: string | null;
		assignee_slug: string | null;
		assignee_role: string | null;
		due_at: string | null;
		labels: string | null;
		updated_at: string;
		etag: number;
		project_uuid: string;
		project_id: string;
		project_slug: string;
		project_title: string;
		project_path: string;
	}>(
		db,
		`SELECT t.uuid, t.id, t.slug, t.title, t.state, t.priority, t.kind,
            t.parent_task_uuid, t.assignee_actor_uuid,
            a.slug AS assignee_slug, a.role AS assignee_role,
            t.due_at, t.labels, t.updated_at, t.etag,
            p.uuid AS project_uuid, p.id AS project_id, p.slug AS project_slug,
            COALESCE(p.title, p.slug) AS project_title, cp.path AS project_path
       FROM tasks t
       JOIN containers p ON p.uuid = t.project_uuid
       JOIN v_container_paths cp ON cp.uuid = p.uuid
       LEFT JOIN actors a ON a.uuid = t.assignee_actor_uuid
      WHERE 1=1
        ${filterClause}
   ORDER BY ${orderClause}
      LIMIT ?`,
		[query.limit]
	);

	return rows.map<ProjectTaskListItem>((row) => ({
		uuid: row.uuid,
		id: row.id,
		slug: row.slug,
		title: row.title,
		state: taskStateSchema.parse(row.state),
		priority: Number(row.priority),
		kind: taskKindSchema.parse(row.kind),
		parent_task_uuid: row.parent_task_uuid,
		assignee: row.assignee_actor_uuid
			? {
					uuid: row.assignee_actor_uuid,
					slug: row.assignee_slug!,
					role: actorRoleSchema.parse(row.assignee_role),
				}
			: null,
		due_at: row.due_at ?? null,
		labels: parseLabels(row.labels),
		updated_at: row.updated_at,
		etag: Number(row.etag),
		project: {
			uuid: row.project_uuid,
			id: row.project_id,
			slug: row.project_slug,
			title: row.project_title,
			path: row.project_path,
		},
	}));
}

function findTaskDetail(db: SqlJsDatabase, idOrUuid: string): TaskDetail | undefined {
	const rows = runAll<{
		uuid: string;
		id: string;
		slug: string;
		title: string;
		state: string;
		priority: number;
		kind: string;
		parent_task_uuid: string | null;
		parent_task_id: string | null;
		parent_task_slug: string | null;
		parent_task_title: string | null;
		assignee_actor_uuid: string | null;
		assignee_slug: string | null;
		assignee_role: string | null;
		start_at: string | null;
		due_at: string | null;
		labels: string | null;
		description: string;
		etag: number;
		created_at: string;
		updated_at: string;
		completed_at: string | null;
		archived_at: string | null;
		project_uuid: string;
		project_id: string;
		project_slug: string;
		project_title: string;
		project_path: string;
		task_path: string;
		created_by_slug: string;
		created_by_role: string;
		updated_by_slug: string;
		updated_by_role: string;
	}>(
		db,
		`
      SELECT t.uuid,
             t.id,
             t.slug,
             t.title,
             t.state,
             t.priority,
             t.kind,
             t.parent_task_uuid,
             pt.id AS parent_task_id,
             pt.slug AS parent_task_slug,
             pt.title AS parent_task_title,
             t.assignee_actor_uuid,
             ass.slug AS assignee_slug,
             ass.role AS assignee_role,
             t.start_at,
             t.due_at,
             t.labels,
             t.description,
             t.etag,
             t.created_at,
             t.updated_at,
             t.completed_at,
             t.archived_at,
             t.project_uuid,
             p.id AS project_id,
             p.slug AS project_slug,
             COALESCE(p.title, p.slug) AS project_title,
             cp.path AS project_path,
             tp.path AS task_path,
             c.slug AS created_by_slug,
             c.role AS created_by_role,
             u.slug AS updated_by_slug,
             u.role AS updated_by_role
        FROM tasks t
        JOIN containers p ON p.uuid = t.project_uuid
        JOIN v_container_paths cp ON cp.uuid = p.uuid
        JOIN v_task_paths tp ON tp.uuid = t.uuid
        JOIN actors c ON c.uuid = t.created_by_actor_uuid
        JOIN actors u ON u.uuid = t.updated_by_actor_uuid
        LEFT JOIN tasks pt ON pt.uuid = t.parent_task_uuid
        LEFT JOIN actors ass ON ass.uuid = t.assignee_actor_uuid
       WHERE t.id = ? OR t.uuid = ?
       LIMIT 1
    `,
		[idOrUuid, idOrUuid]
	);

	const row = rows[0];
	if (!row) return undefined;

	const subtasks = runAll<{
		uuid: string;
		id: string;
		slug: string;
		title: string;
		state: string;
		priority: number;
	}>(
		db,
		`SELECT uuid, id, slug, title, state, priority
       FROM tasks
      WHERE parent_task_uuid = ?
   ORDER BY priority ASC, updated_at DESC`,
		[row.uuid]
	);

	return {
		uuid: row.uuid,
		id: row.id,
		slug: row.slug,
		title: row.title,
		state: taskStateSchema.parse(row.state),
		priority: Number(row.priority),
		kind: taskKindSchema.parse(row.kind),
		parent_task: row.parent_task_uuid
			? {
					uuid: row.parent_task_uuid,
					id: row.parent_task_id!,
					slug: row.parent_task_slug!,
					title: row.parent_task_title!,
				}
			: null,
		subtasks: subtasks.map((st) => ({
			uuid: st.uuid,
			id: st.id,
			slug: st.slug,
			title: st.title,
			state: taskStateSchema.parse(st.state),
			priority: Number(st.priority),
		})),
		assignee: row.assignee_actor_uuid
			? {
					uuid: row.assignee_actor_uuid,
					slug: row.assignee_slug!,
					role: actorRoleSchema.parse(row.assignee_role),
				}
			: null,
		start_at: row.start_at ?? null,
		due_at: row.due_at ?? null,
		labels: parseLabels(row.labels),
		description: row.description ?? '',
		etag: Number(row.etag),
		created_at: row.created_at,
		updated_at: row.updated_at,
		completed_at: row.completed_at ?? null,
		archived_at: row.archived_at ?? null,
		path: row.task_path,
		project: {
			uuid: row.project_uuid,
			id: row.project_id,
			slug: row.project_slug,
			title: row.project_title,
			path: row.project_path,
		},
		created_by: {
			slug: row.created_by_slug,
			role: actorRoleSchema.parse(row.created_by_role),
		},
		updated_by: {
			slug: row.updated_by_slug,
			role: actorRoleSchema.parse(row.updated_by_role),
		},
	};
}

function findTaskIdentity(db: SqlJsDatabase, idOrUuid: string) {
	const rows = runAll<{ uuid: string; id: string }>(
		db,
		`SELECT uuid, id FROM tasks WHERE id = ? OR uuid = ? LIMIT 1`,
		[idOrUuid, idOrUuid]
	);
	return rows[0];
}

async function createTask(
	db: SqlJsDatabase,
	containerUuid: string,
	actorUuid: string,
	data: z.infer<typeof createTaskRequestSchema>
): Promise<TaskDetail | undefined> {
	const uuid = crypto.randomUUID();
	const id = generateNextId(db, 'T', 'tasks');
	const now = new Date().toISOString();
	const slug = data.slug || data.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
	const kind = data.kind ?? 'task';

	db.run(
		`INSERT INTO tasks (
      uuid, id, project_uuid, slug, title, description, state, priority, kind,
      parent_task_uuid, assignee_actor_uuid,
      due_at, start_at, labels, etag, created_at, updated_at,
      created_by_actor_uuid, updated_by_actor_uuid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		[
			uuid,
			id,
			containerUuid,
			slug,
			data.title,
			data.description || '',
			'open',
			data.priority ?? 3,
			kind,
			data.parent_task_uuid ?? null,
			data.assignee_actor_uuid ?? null,
			data.due_at ?? null,
			data.start_at ?? null,
			JSON.stringify(data.labels || []),
			1,
			now,
			now,
			actorUuid,
			actorUuid,
		]
	);

	return findTaskDetail(db, uuid);
}

async function updateTask(
	db: SqlJsDatabase,
	idOrUuid: string,
	actorUuid: string,
	data: z.infer<typeof updateTaskRequestSchema>,
	ifMatch?: string
): Promise<TaskDetail | undefined> {
	const current = findTaskDetail(db, idOrUuid);
	if (!current) throw new WrkqNotFoundError('Task not found');

	if (ifMatch && String(current.etag) !== ifMatch) {
		throw new WrkqConflictError('Task has been modified');
	}

	const now = new Date().toISOString();
	const updates: string[] = [];
	const params: (string | number | null)[] = [];

	if (data.title !== undefined) {
		updates.push('title = ?');
		params.push(data.title);
	}
	if (data.description !== undefined) {
		updates.push('description = ?');
		params.push(data.description);
	}
	if (data.state !== undefined) {
		updates.push('state = ?');
		params.push(data.state);
		if (data.state === 'completed') {
			updates.push('completed_at = ?');
			params.push(now);
		} else if (data.state === 'draft' || data.state === 'open' || data.state === 'in_progress' || data.state === 'blocked') {
			updates.push('completed_at = NULL');
			updates.push('archived_at = NULL');
		} else if (data.state === 'archived') {
			updates.push('archived_at = ?');
			params.push(now);
		} else if (data.state === 'cancelled') {
			if (!current.completed_at) {
				updates.push('completed_at = ?');
				params.push(now);
			}
		}
	}
	if (data.priority !== undefined) {
		updates.push('priority = ?');
		params.push(data.priority);
	}
	if (data.kind !== undefined) {
		updates.push('kind = ?');
		params.push(data.kind);
	}
	if (data.assignee_actor_uuid !== undefined) {
		updates.push('assignee_actor_uuid = ?');
		params.push(data.assignee_actor_uuid);
	}
	if (data.labels !== undefined) {
		updates.push('labels = ?');
		params.push(JSON.stringify(data.labels));
	}
	if (data.due_at !== undefined) {
		updates.push('due_at = ?');
		params.push(data.due_at);
	}
	if (data.start_at !== undefined) {
		updates.push('start_at = ?');
		params.push(data.start_at);
	}

	if (updates.length === 0) return current;

	updates.push('etag = etag + 1');
	updates.push('updated_at = ?');
	params.push(now);
	updates.push('updated_by_actor_uuid = ?');
	params.push(actorUuid);

	params.push(current.uuid);

	db.run(`UPDATE tasks SET ${updates.join(', ')} WHERE uuid = ?`, params);

	return findTaskDetail(db, current.uuid);
}

// ============================================================================
// COMMENT HELPERS
// ============================================================================

function fetchCommentsForTask(db: SqlJsDatabase, taskUuid: string): TaskComment[] {
	const rows = runAll<{
		uuid: string;
		id: string;
		task_uuid: string;
		actor_slug: string;
		actor_role: string;
		body: string;
		meta: string | null;
		created_at: string;
		updated_at: string | null;
	}>(
		db,
		`
      SELECT c.uuid,
             c.id,
             c.task_uuid,
             a.slug AS actor_slug,
             a.role AS actor_role,
             c.body,
             c.meta,
             c.created_at,
             c.updated_at
        FROM comments c
        JOIN actors a ON a.uuid = c.actor_uuid
       WHERE c.task_uuid = ?
         AND c.deleted_at IS NULL
    ORDER BY c.created_at ASC, c.id ASC
    `,
		[taskUuid]
	);

	return rows.map<TaskComment>((row) => ({
		uuid: row.uuid,
		id: row.id,
		task_uuid: row.task_uuid,
		actor_slug: row.actor_slug,
		actor_role: actorRoleSchema.parse(row.actor_role),
		body: row.body,
		meta: parseMeta(row.meta),
		created_at: row.created_at,
		updated_at: row.updated_at ?? null,
	}));
}

async function createComment(
	db: SqlJsDatabase,
	taskUuid: string,
	actorUuid: string,
	data: z.infer<typeof createCommentRequestSchema>
): Promise<TaskComment> {
	const uuid = crypto.randomUUID();
	const id = generateNextId(db, 'C', 'comments');
	const now = new Date().toISOString();

	db.run(
		`INSERT INTO comments (
      uuid, id, task_uuid, actor_uuid, body, meta, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		[uuid, id, taskUuid, actorUuid, data.body, data.meta ? JSON.stringify(data.meta) : null, now, now]
	);

	const rows = runAll<{
		uuid: string;
		id: string;
		task_uuid: string;
		actor_slug: string;
		actor_role: string;
		body: string;
		meta: string | null;
		created_at: string;
		updated_at: string | null;
	}>(
		db,
		`
      SELECT c.uuid,
             c.id,
             c.task_uuid,
             a.slug AS actor_slug,
             a.role AS actor_role,
             c.body,
             c.meta,
             c.created_at,
             c.updated_at
        FROM comments c
        JOIN actors a ON a.uuid = c.actor_uuid
       WHERE c.uuid = ?
    `,
		[uuid]
	);

	if (rows.length === 0) throw new Error('Failed to create comment');
	const row = rows[0];

	return {
		uuid: row.uuid,
		id: row.id,
		task_uuid: row.task_uuid,
		actor_slug: row.actor_slug,
		actor_role: actorRoleSchema.parse(row.actor_role),
		body: row.body,
		meta: parseMeta(row.meta),
		created_at: row.created_at,
		updated_at: row.updated_at ?? null,
	};
}

// ============================================================================
// SECTION HELPERS
// ============================================================================

function fetchSectionsForProject(db: SqlJsDatabase, projectUuid: string): Section[] {
	const rows = runAll<{
		uuid: string;
		id: string;
		project_uuid: string;
		slug: string;
		title: string;
		order_index: number;
		role: string;
		is_default: number;
		wip_limit: number | null;
		meta: string | null;
		created_at: string;
		updated_at: string;
		archived_at: string | null;
	}>(
		db,
		`SELECT uuid, id, project_uuid, slug, title, order_index, role,
            is_default, wip_limit, meta, created_at, updated_at, archived_at
       FROM sections
      WHERE project_uuid = ?
        AND archived_at IS NULL
   ORDER BY order_index ASC, created_at ASC`,
		[projectUuid]
	);

	return rows.map((row) => ({
		uuid: row.uuid,
		id: row.id,
		project_uuid: row.project_uuid,
		slug: row.slug,
		title: row.title,
		order_index: Number(row.order_index),
		role: sectionRoleSchema.parse(row.role),
		is_default: Boolean(row.is_default),
		wip_limit: row.wip_limit !== null ? Number(row.wip_limit) : null,
		meta: parseMeta(row.meta),
		created_at: row.created_at,
		updated_at: row.updated_at,
		archived_at: row.archived_at,
	}));
}

function findSection(db: SqlJsDatabase, idOrUuid: string): Section | undefined {
	const rows = runAll<{
		uuid: string;
		id: string;
		project_uuid: string;
		slug: string;
		title: string;
		order_index: number;
		role: string;
		is_default: number;
		wip_limit: number | null;
		meta: string | null;
		created_at: string;
		updated_at: string;
		archived_at: string | null;
	}>(
		db,
		`SELECT uuid, id, project_uuid, slug, title, order_index, role,
            is_default, wip_limit, meta, created_at, updated_at, archived_at
       FROM sections
      WHERE id = ? OR uuid = ?
      LIMIT 1`,
		[idOrUuid, idOrUuid]
	);

	const row = rows[0];
	if (!row) return undefined;

	return {
		uuid: row.uuid,
		id: row.id,
		project_uuid: row.project_uuid,
		slug: row.slug,
		title: row.title,
		order_index: Number(row.order_index),
		role: sectionRoleSchema.parse(row.role),
		is_default: Boolean(row.is_default),
		wip_limit: row.wip_limit !== null ? Number(row.wip_limit) : null,
		meta: parseMeta(row.meta),
		created_at: row.created_at,
		updated_at: row.updated_at,
		archived_at: row.archived_at,
	};
}

// ============================================================================
// RELATION HELPERS
// ============================================================================

function fetchTaskRelations(
	db: SqlJsDatabase,
	taskUuid: string
): { outgoing: TaskRelationWithTasks[]; incoming: TaskRelationWithTasks[] } {
	const outgoingRows = runAll<{
		from_uuid: string;
		from_id: string;
		from_slug: string;
		from_title: string;
		from_state: string;
		to_uuid: string;
		to_id: string;
		to_slug: string;
		to_title: string;
		to_state: string;
		kind: string;
		meta: string | null;
		created_at: string;
	}>(
		db,
		`SELECT ft.uuid AS from_uuid, ft.id AS from_id, ft.slug AS from_slug, ft.title AS from_title, ft.state AS from_state,
            tt.uuid AS to_uuid, tt.id AS to_id, tt.slug AS to_slug, tt.title AS to_title, tt.state AS to_state,
            tr.kind, tr.meta, tr.created_at
       FROM task_relations tr
       JOIN tasks ft ON ft.uuid = tr.from_task_uuid
       JOIN tasks tt ON tt.uuid = tr.to_task_uuid
      WHERE tr.from_task_uuid = ?
   ORDER BY tr.created_at ASC`,
		[taskUuid]
	);

	const incomingRows = runAll<{
		from_uuid: string;
		from_id: string;
		from_slug: string;
		from_title: string;
		from_state: string;
		to_uuid: string;
		to_id: string;
		to_slug: string;
		to_title: string;
		to_state: string;
		kind: string;
		meta: string | null;
		created_at: string;
	}>(
		db,
		`SELECT ft.uuid AS from_uuid, ft.id AS from_id, ft.slug AS from_slug, ft.title AS from_title, ft.state AS from_state,
            tt.uuid AS to_uuid, tt.id AS to_id, tt.slug AS to_slug, tt.title AS to_title, tt.state AS to_state,
            tr.kind, tr.meta, tr.created_at
       FROM task_relations tr
       JOIN tasks ft ON ft.uuid = tr.from_task_uuid
       JOIN tasks tt ON tt.uuid = tr.to_task_uuid
      WHERE tr.to_task_uuid = ?
   ORDER BY tr.created_at ASC`,
		[taskUuid]
	);

	const mapRelation = (row: (typeof outgoingRows)[0]): TaskRelationWithTasks => ({
		from_task: {
			uuid: row.from_uuid,
			id: row.from_id,
			slug: row.from_slug,
			title: row.from_title,
			state: taskStateSchema.parse(row.from_state),
		},
		to_task: {
			uuid: row.to_uuid,
			id: row.to_id,
			slug: row.to_slug,
			title: row.to_title,
			state: taskStateSchema.parse(row.to_state),
		},
		kind: row.kind as TaskRelationWithTasks['kind'],
		meta: parseMeta(row.meta),
		created_at: row.created_at,
	});

	return {
		outgoing: outgoingRows.map(mapRelation),
		incoming: incomingRows.map(mapRelation),
	};
}

// ============================================================================
// ROUTER
// ============================================================================

export function createWrkqRouter(deps: WrkqRouterDeps): Router {
	const router = Router();
	const { registry, authToken } = deps;

	// Auth middleware
	router.use((req, res, next) => {
		if (!tokenOk(req, authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}
		next();
	});

	// ============================================================================
	// CONTAINER ENDPOINTS (2 routes)
	// ============================================================================

	// GET /admin/wrkq/:projectId/containers/tree - Container tree for a project
	router.get(
		'/:projectId/containers/tree',
		asyncHandler(async (req, res) => {
			const containers = await withWrkqDb(registry, req.params.projectId, (db) => computeContainerTree(db));
			res.json(containersTreeResponseSchema.parse({ containers }));
		})
	);

	// GET /admin/wrkq/containers/tree - Container tree across all WRKQ projects
	router.get(
		'/containers/tree',
		asyncHandler(async (req, res) => {
			const projects = getWrkqEnabledProjects(registry);
			const result = await Promise.all(
				projects.map(async (project) => {
					try {
						const containers = await withWrkqDb(registry, project.projectId, (db) => computeContainerTree(db));
						return {
							projectId: project.projectId,
							projectName: project.wrkqDisplayName || project.projectId,
							containers,
						};
					} catch {
						return {
							projectId: project.projectId,
							projectName: project.wrkqDisplayName || project.projectId,
							containers: [] as ContainerNode[],
						};
					}
				})
			);
			res.json(crossProjectContainersTreeSchema.parse({ projects: result }));
		})
	);

	// ============================================================================
	// TASK ENDPOINTS (8 routes)
	// ============================================================================

	// GET /admin/wrkq/:projectId/tasks - List tasks for a project
	router.get(
		'/:projectId/tasks',
		asyncHandler(async (req, res) => {
			const parsedQuery = taskListQuerySchema.parse(req.query);
			const tasks = await withWrkqDb(registry, req.params.projectId, (db) => fetchAllProjectTasks(db, parsedQuery));
			res.json(projectTasksResponseSchema.parse({ tasks }));
		})
	);

	// GET /admin/wrkq/tasks - Cross-project task aggregation
	router.get(
		'/tasks',
		asyncHandler(async (req, res) => {
			const parsedQuery = taskListQuerySchema.parse(req.query);
			const projects = getWrkqEnabledProjects(registry);

			const allTasks: Array<ProjectTaskListItem & { projectId: string; projectName: string }> = [];
			let totalOpenTasks = 0;

			for (const project of projects) {
				try {
					await withWrkqDb(registry, project.projectId, (db) => {
						const tasks = fetchAllProjectTasks(db, parsedQuery);
						const tasksWithProject = tasks.map((task) => ({
							...task,
							projectId: project.projectId,
							projectName: project.wrkqDisplayName || project.projectId,
						}));
						allTasks.push(...tasksWithProject);

						const openCount = runAll<{ count: number }>(
							db,
							`SELECT COUNT(*) as count FROM tasks WHERE state IN ('open','in_progress','blocked')`
						);
						totalOpenTasks += openCount[0]?.count ?? 0;
					});
				} catch (err) {
					// Silently skip projects where DB hasn't been initialized yet
					if (!(err instanceof WrkqDbUnavailableError)) {
						console.warn(`Failed to fetch tasks from project ${project.projectId}:`, err);
					}
				}
			}

			// Sort combined tasks
			allTasks.sort((a, b) => {
				if (parsedQuery.sort === 'priority') {
					if (a.priority !== b.priority) return a.priority - b.priority;
					return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
				}
				if (parsedQuery.sort === 'due') {
					if (a.due_at && b.due_at) return new Date(a.due_at).getTime() - new Date(b.due_at).getTime();
					if (a.due_at) return -1;
					if (b.due_at) return 1;
					return 0;
				}
				return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
			});

			const limitedTasks = allTasks.slice(0, parsedQuery.limit);

			res.json(
				crossProjectTasksResponseSchema.parse({
					tasks: limitedTasks,
					projectCount: projects.length,
					totalOpenTasks,
				})
			);
		})
	);

	// GET /admin/wrkq/:projectId/tasks/:taskId - Task detail
	router.get(
		'/:projectId/tasks/:taskId',
		asyncHandler(async (req, res) => {
			const task = await withWrkqDb(registry, req.params.projectId, (db) => findTaskDetail(db, req.params.taskId));
			if (!task) {
				throw new WrkqNotFoundError('Task not found');
			}
			res.json(taskDetailResponseSchema.parse({ task }));
		})
	);

	// POST /admin/wrkq/:projectId/containers/:containerId/tasks - Create task
	router.post(
		'/:projectId/containers/:containerId/tasks',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createTaskRequestSchema.parse(req.body);

			const task = await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const container = findContainer(db, req.params.containerId);
				if (!container) {
					throw new WrkqNotFoundError('Container not found');
				}
				const actorUuid = await getActorUuid(db, actorSlug);
				return createTask(db, container.uuid, actorUuid, data);
			});

			res.status(201).json(taskDetailResponseSchema.parse({ task }));
		})
	);

	// PATCH /admin/wrkq/:projectId/tasks/:taskId - Update task
	router.patch(
		'/:projectId/tasks/:taskId',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = updateTaskRequestSchema.parse(req.body);
			const ifMatch = req.headers['if-match'] as string | undefined;

			const task = await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const actorUuid = await getActorUuid(db, actorSlug);
				return updateTask(db, req.params.taskId, actorUuid, data, ifMatch);
			});

			res.json(taskDetailResponseSchema.parse({ task }));
		})
	);

	// POST /admin/wrkq/:projectId/tasks/:taskId/archive - Archive task
	router.post(
		'/:projectId/tasks/:taskId/archive',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const ifMatch = req.headers['if-match'] as string | undefined;

			const task = await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const actorUuid = await getActorUuid(db, actorSlug);
				return updateTask(db, req.params.taskId, actorUuid, { state: 'archived' }, ifMatch);
			});

			res.json(taskDetailResponseSchema.parse({ task }));
		})
	);

	// POST /admin/wrkq/:projectId/tasks/:taskId/restore - Restore task
	router.post(
		'/:projectId/tasks/:taskId/restore',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const ifMatch = req.headers['if-match'] as string | undefined;

			const task = await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const actorUuid = await getActorUuid(db, actorSlug);
				return updateTask(db, req.params.taskId, actorUuid, { state: 'open' }, ifMatch);
			});

			res.json(taskDetailResponseSchema.parse({ task }));
		})
	);

	// DELETE /admin/wrkq/:projectId/tasks/:taskId - Delete task permanently
	router.delete(
		'/:projectId/tasks/:taskId',
		asyncHandler(async (req, res) => {
			await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const taskIdentity = findTaskIdentity(db, req.params.taskId);
				if (!taskIdentity) {
					throw new WrkqNotFoundError('Task not found');
				}

				// Delete related records first (comments, relations)
				db.run(`DELETE FROM comments WHERE task_uuid = ?`, [taskIdentity.uuid]);
				db.run(`DELETE FROM task_relations WHERE from_task_uuid = ? OR to_task_uuid = ?`, [
					taskIdentity.uuid,
					taskIdentity.uuid,
				]);

				// Delete the task
				db.run(`DELETE FROM tasks WHERE uuid = ?`, [taskIdentity.uuid]);
			});

			res.status(204).send();
		})
	);

	// ============================================================================
	// COMMENT ENDPOINTS (2 routes)
	// ============================================================================

	// GET /admin/wrkq/:projectId/tasks/:taskId/comments - List comments
	router.get(
		'/:projectId/tasks/:taskId/comments',
		asyncHandler(async (req, res) => {
			await withWrkqDb(registry, req.params.projectId, (db) => {
				const taskIdentity = findTaskIdentity(db, req.params.taskId);
				if (!taskIdentity) {
					throw new WrkqNotFoundError('Task not found');
				}
				const comments = fetchCommentsForTask(db, taskIdentity.uuid);
				res.json(taskCommentsResponseSchema.parse({ task: taskIdentity, comments }));
			});
		})
	);

	// POST /admin/wrkq/:projectId/tasks/:taskId/comments - Create comment
	router.post(
		'/:projectId/tasks/:taskId/comments',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createCommentRequestSchema.parse(req.body);

			const comment = await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const taskIdentity = findTaskIdentity(db, req.params.taskId);
				if (!taskIdentity) {
					throw new WrkqNotFoundError('Task not found');
				}
				const actorUuid = await getActorUuid(db, actorSlug);
				return createComment(db, taskIdentity.uuid, actorUuid, data);
			});

			res.status(201).json(comment);
		})
	);

	// ============================================================================
	// SECTION ENDPOINTS (4 routes)
	// ============================================================================

	// GET /admin/wrkq/:projectId/containers/:containerId/sections - List sections
	router.get(
		'/:projectId/containers/:containerId/sections',
		asyncHandler(async (req, res) => {
			await withWrkqDb(registry, req.params.projectId, (db) => {
				const container = findContainer(db, req.params.containerId);
				if (!container) {
					throw new WrkqNotFoundError('Container not found');
				}
				const sections = fetchSectionsForProject(db, container.uuid);
				res.json(
					sectionListResponseSchema.parse({
						project: {
							uuid: container.uuid,
							id: container.id,
							slug: container.slug,
							title: container.title,
						},
						sections,
					})
				);
			});
		})
	);

	// POST /admin/wrkq/:projectId/containers/:containerId/sections - Create section
	router.post(
		'/:projectId/containers/:containerId/sections',
		asyncHandler(async (req, res) => {
			const data = createSectionRequestSchema.parse(req.body);

			const section = await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const container = findContainer(db, req.params.containerId);
				if (!container) {
					throw new WrkqNotFoundError('Container not found');
				}

				const uuid = crypto.randomUUID();
				const now = new Date().toISOString();
				const slug = data.slug || data.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

				db.run(
					`INSERT INTO sections (
          uuid, project_uuid, slug, title, order_index, role, is_default, wip_limit, meta, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
					[
						uuid,
						container.uuid,
						slug,
						data.title,
						data.order_index ?? 0,
						data.role ?? 'ready',
						data.is_default ? 1 : 0,
						data.wip_limit ?? null,
						data.meta ? JSON.stringify(data.meta) : null,
						now,
						now,
					]
				);

				return findSection(db, uuid);
			});

			res.status(201).json(sectionDetailResponseSchema.parse({ section }));
		})
	);

	// GET /admin/wrkq/:projectId/sections/:sectionId - Section detail
	router.get(
		'/:projectId/sections/:sectionId',
		asyncHandler(async (req, res) => {
			const section = await withWrkqDb(registry, req.params.projectId, (db) =>
				findSection(db, req.params.sectionId)
			);
			if (!section) {
				throw new WrkqNotFoundError('Section not found');
			}
			res.json(sectionDetailResponseSchema.parse({ section }));
		})
	);

	// PATCH /admin/wrkq/:projectId/sections/:sectionId - Update section
	router.patch(
		'/:projectId/sections/:sectionId',
		asyncHandler(async (req, res) => {
			const data = updateSectionRequestSchema.parse(req.body);

			const section = await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const current = findSection(db, req.params.sectionId);
				if (!current) {
					throw new WrkqNotFoundError('Section not found');
				}

				const now = new Date().toISOString();
				const updates: string[] = [];
				const params: (string | number | null)[] = [];

				if (data.title !== undefined) {
					updates.push('title = ?');
					params.push(data.title);
				}
				if (data.order_index !== undefined) {
					updates.push('order_index = ?');
					params.push(data.order_index);
				}
				if (data.role !== undefined) {
					updates.push('role = ?');
					params.push(data.role);
				}
				if (data.is_default !== undefined) {
					updates.push('is_default = ?');
					params.push(data.is_default ? 1 : 0);
				}
				if (data.wip_limit !== undefined) {
					updates.push('wip_limit = ?');
					params.push(data.wip_limit);
				}
				if (data.meta !== undefined) {
					updates.push('meta = ?');
					params.push(JSON.stringify(data.meta));
				}

				if (updates.length === 0) {
					return current;
				}

				updates.push('updated_at = ?');
				params.push(now);
				params.push(current.uuid);

				db.run(`UPDATE sections SET ${updates.join(', ')} WHERE uuid = ?`, params);

				return findSection(db, current.uuid);
			});

			res.json(sectionDetailResponseSchema.parse({ section }));
		})
	);

	// ============================================================================
	// RELATION ENDPOINTS (3 routes)
	// ============================================================================

	// GET /admin/wrkq/:projectId/tasks/:taskId/relations - List relations
	router.get(
		'/:projectId/tasks/:taskId/relations',
		asyncHandler(async (req, res) => {
			await withWrkqDb(registry, req.params.projectId, (db) => {
				const taskIdentity = findTaskIdentity(db, req.params.taskId);
				if (!taskIdentity) {
					throw new WrkqNotFoundError('Task not found');
				}
				const relations = fetchTaskRelations(db, taskIdentity.uuid);
				res.json(
					taskRelationsResponseSchema.parse({
						task: taskIdentity,
						outgoing: relations.outgoing,
						incoming: relations.incoming,
					})
				);
			});
		})
	);

	// POST /admin/wrkq/:projectId/tasks/:taskId/relations - Create relation
	router.post(
		'/:projectId/tasks/:taskId/relations',
		asyncHandler(async (req, res) => {
			const actorSlug = resolveActor(req);
			const data = createTaskRelationRequestSchema.parse(req.body);

			await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const taskIdentity = findTaskIdentity(db, req.params.taskId);
				if (!taskIdentity) {
					throw new WrkqNotFoundError('Task not found');
				}
				const toTask = findTaskIdentity(db, data.to_task_uuid);
				if (!toTask) {
					throw new WrkqNotFoundError('Target task not found');
				}

				const actorUuid = await getActorUuid(db, actorSlug);
				const now = new Date().toISOString();

				db.run(
					`INSERT INTO task_relations (from_task_uuid, to_task_uuid, kind, meta, created_at, created_by_actor_uuid)
         VALUES (?, ?, ?, ?, ?, ?)`,
					[
						taskIdentity.uuid,
						toTask.uuid,
						data.kind,
						data.meta ? JSON.stringify(data.meta) : null,
						now,
						actorUuid,
					]
				);

				const relations = fetchTaskRelations(db, taskIdentity.uuid);
				res.status(201).json(
					taskRelationsResponseSchema.parse({
						task: taskIdentity,
						outgoing: relations.outgoing,
						incoming: relations.incoming,
					})
				);
			});
		})
	);

	// DELETE /admin/wrkq/:projectId/tasks/:taskId/relations/:toTaskId/:kind - Delete relation
	router.delete(
		'/:projectId/tasks/:taskId/relations/:toTaskId/:kind',
		asyncHandler(async (req, res) => {
			await withWrkqDbWrite(registry, req.params.projectId, async (db) => {
				const taskIdentity = findTaskIdentity(db, req.params.taskId);
				if (!taskIdentity) {
					throw new WrkqNotFoundError('Task not found');
				}
				const toTask = findTaskIdentity(db, req.params.toTaskId);
				if (!toTask) {
					throw new WrkqNotFoundError('Target task not found');
				}

				db.run(`DELETE FROM task_relations WHERE from_task_uuid = ? AND to_task_uuid = ? AND kind = ?`, [
					taskIdentity.uuid,
					toTask.uuid,
					req.params.kind,
				]);

				const relations = fetchTaskRelations(db, taskIdentity.uuid);
				res.json(
					taskRelationsResponseSchema.parse({
						task: taskIdentity,
						outgoing: relations.outgoing,
						incoming: relations.incoming,
					})
				);
			});
		})
	);

	// ============================================================================
	// ERROR HANDLER
	// ============================================================================

	router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
		if (err instanceof WrkqDbUnavailableError) {
			return res.status(503).json(wrkqApiErrorSchema.parse({ message: err.message, details: err.cause?.message }));
		}

		if (err instanceof WrkqNotFoundError) {
			return res.status(404).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof WrkqConflictError) {
			return res.status(409).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof z.ZodError) {
			return res.status(400).json(wrkqApiErrorSchema.parse({ message: 'Invalid request parameters', details: err.flatten() }));
		}

		console.error('Unhandled WRKQ API error', err);
		return res.status(500).json(wrkqApiErrorSchema.parse({ message: 'Unexpected server error' }));
	});

	return router;
}
