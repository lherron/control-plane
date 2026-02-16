/**
 * WrkqIndexServiceDb: SQLite-backed implementation of wrkq index service.
 *
 * Data is stored in wrkq_index_* tables.
 *
 * Key behaviors:
 * - Tasks and containers stored in normalized SQLite tables
 * - Maintains watch processes for real-time updates
 * - Query methods read from DB for cross-project aggregation
 * - Batch writes wrapped in transactions for consistency
 */

import type { Database } from 'bun:sqlite';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ContainerNode, ProjectTaskListItem, TaskRunStatus } from '@lherron/shared';
import {
	actorRoleSchema,
	taskKindSchema,
	taskRunStatusSchema,
	taskStateSchema,
} from '@lherron/shared';
import type { IProjectRepository } from '../../repository-interfaces.js';
import type { WrkqCli } from '../../services/wrkq-cli.js';
import { getWrkqEnabledProjects, resolveWrkqDbPath } from '../../services/wrkq-utils.js';
import { parseLabels, parseMeta } from '../../services/wrkq-utils.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Types
// =============================================================================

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
	due_at?: string;
	updated_at?: string;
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
	etag: number;
	updated_at: string;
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
	relations?: WrkqCatTaskRelation[];
};

type WrkqAdmActor = {
	uuid: string;
	id: string;
	slug: string;
	role: string;
	display_name?: string;
};

type IndexedTask = ProjectTaskListItem & {
	projectId: string;
	projectName: string;
	global_task_id: string;
	path: string;
};

// =============================================================================
// Row Types
// =============================================================================

interface ProjectIndexRow {
	project_id: string;
	project_name: string;
	last_event_id: number;
	last_event_at_ms: number | null;
	last_event_at_iso: string | null;
	last_sync_at_ms: number | null;
	last_sync_at_iso: string | null;
}

interface TaskRow {
	project_id: string;
	task_uuid: string;
	task_id: string;
	slug: string;
	title: string;
	state: string;
	priority: number;
	kind: string;
	parent_task_uuid: string | null;
	assignee_json: string | null;
	due_at_ms: number | null;
	due_at_iso: string | null;
	labels_json: string | null;
	meta_json: string | null;
	updated_at_ms: number;
	updated_at_iso: string | null;
	etag: number;
	requested_by_project_id: string | null;
	assigned_project_id: string | null;
	acknowledged_at_ms: number | null;
	acknowledged_at_iso: string | null;
	resolution: string | null;
	cp_project_id: string | null;
	cp_run_id: string | null;
	cp_session_id: string | null;
	sdk_session_id: string | null;
	run_status: string | null;
	blocked_by_json: string | null;
	project_ref_json: string | null;
	project_id_ref: string | null;
	project_name_ref: string | null;
	global_task_id: string;
	path: string;
}

interface ContainerRow {
	project_id: string;
	container_uuid: string;
	id: string;
	slug: string;
	title: string;
	path: string;
	parent_uuid: string | null;
	kind: string;
	sort_index: number;
	section_uuid: string | null;
	etag: number;
	open_task_count: number;
	total_task_count: number;
}

// =============================================================================
// Helper Functions
// =============================================================================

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

function taskRowToIndexedTask(row: TaskRow, projectName: string): IndexedTask {
	return {
		uuid: row.task_uuid,
		id: row.task_id,
		slug: row.slug,
		title: row.title,
		state: taskStateSchema.parse(row.state),
		priority: row.priority,
		kind: taskKindSchema.parse(row.kind),
		parent_task_uuid: row.parent_task_uuid,
		assignee: row.assignee_json ? JSON.parse(row.assignee_json) : null,
		due_at: row.due_at_iso,
		labels: row.labels_json ? JSON.parse(row.labels_json) : [],
		meta: row.meta_json ? JSON.parse(row.meta_json) : {},
		updated_at: row.updated_at_iso || new Date(row.updated_at_ms).toISOString(),
		etag: row.etag,
		requested_by_project_id: row.requested_by_project_id,
		assigned_project_id: row.assigned_project_id,
		acknowledged_at: row.acknowledged_at_iso,
		resolution: row.resolution,
		cp_project_id: row.cp_project_id,
		cp_run_id: row.cp_run_id,
		cp_session_id: row.cp_session_id,
		sdk_session_id: row.sdk_session_id,
		run_status: normalizeRunStatus(row.run_status),
		blocked_by: row.blocked_by_json ? JSON.parse(row.blocked_by_json) : [],
		project: row.project_ref_json
			? JSON.parse(row.project_ref_json)
			: {
					uuid: '',
					id: row.project_id_ref || '',
					slug: '',
					title: row.project_name_ref || '',
					path: '',
				},
		projectId: row.project_id,
		projectName: projectName,
		global_task_id: row.global_task_id,
		path: row.path,
	};
}

function containerRowToNode(row: ContainerRow): ContainerNode {
	return {
		uuid: row.container_uuid,
		id: row.id,
		slug: row.slug,
		title: row.title,
		path: row.path,
		parent_uuid: row.parent_uuid,
		kind: row.kind as 'project' | 'feature',
		sort_index: row.sort_index,
		section_uuid: row.section_uuid,
		etag: row.etag,
		open_task_count: row.open_task_count,
		total_task_count: row.total_task_count,
		children: [],
	};
}

// =============================================================================
// WrkqIndexServiceDb Class
// =============================================================================

export class WrkqIndexServiceDb {
	private readonly projectNames = new Map<string, string>();
	/** Watchers keyed by dbPath (not projectId) to avoid duplicate watchers on same DB */
	private readonly watchProcessesByDb = new Map<string, ChildProcessWithoutNullStreams>();
	/** Map from dbPath to set of projectIds using that database */
	private readonly projectsByDb = new Map<string, Set<string>>();
	/** Debounce timers for syncing all projects on a dbPath */
	private readonly dbSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly migrated = new Set<string>();

	constructor(
		private readonly db: SqliteDatabase,
		private readonly registry: IProjectRepository,
		private readonly wrkqCli: WrkqCli,
		private readonly stateDir: string,
	) {}

	/**
	 * Load project names from DB into memory cache.
	 */
	async load(): Promise<void> {
		const rows = this.db
			.prepare('SELECT project_id, project_name FROM wrkq_index_projects')
			.all() as ProjectIndexRow[];

		this.projectNames.clear();
		for (const row of rows) {
			this.projectNames.set(row.project_id, row.project_name);
		}
	}

	async start(): Promise<void> {
		await this.load();
		await this.syncAllProjects();
		this.startWatchers();
	}

	async upsertProject(projectId: string): Promise<void> {
		const project = this.registry.getProject(projectId);
		if (!project || project.wrkqEnabled === false) {
			this.removeProject(projectId);
			return;
		}
		let dbPath: string;
		try {
			dbPath = resolveWrkqDbPath(project);
		} catch {
			this.removeProject(projectId);
			return;
		}
		// Get all projects using this dbPath and sync them together
		const projectIds = this.projectsByDb.get(dbPath);
		if (projectIds) {
			projectIds.add(projectId);
			await this.syncDbProjects(dbPath, [...projectIds]);
		} else {
			await this.syncDbProjects(dbPath, [projectId]);
		}
		this.startWatcher(projectId);
	}

	removeProject(projectId: string): void {
		this.stopWatcherForProject(projectId);
		this.migrated.delete(projectId);

		// Remove from DB
		this.db.prepare('DELETE FROM wrkq_index_projects WHERE project_id = ?').run(projectId);
		this.projectNames.delete(projectId);
	}

	getContainersTree(): { projectId: string; projectName: string; containers: ContainerNode[] }[] {
		const projectRows = this.db
			.prepare('SELECT project_id, project_name FROM wrkq_index_projects')
			.all() as ProjectIndexRow[];

		return projectRows.map((proj) => {
			const containerRows = this.db
				.prepare('SELECT * FROM wrkq_index_containers WHERE project_id = ? ORDER BY path')
				.all(proj.project_id) as ContainerRow[];

			const containers = this.buildContainerTreeFromRows(containerRows);
			return {
				projectId: proj.project_id,
				projectName: proj.project_name,
				containers,
			};
		});
	}

	getStatus(): {
		projects: Array<{
			projectId: string;
			projectName: string;
			lastEventId: number;
			lastEventAt?: string;
			lastSyncAt?: string;
			indexLagMs?: number | null;
		}>;
	} {
		const now = Date.now();
		const rows = this.db.prepare('SELECT * FROM wrkq_index_projects').all() as ProjectIndexRow[];

		return {
			projects: rows.map((row) => ({
				projectId: row.project_id,
				projectName: row.project_name,
				lastEventId: row.last_event_id,
				lastEventAt: row.last_event_at_iso || undefined,
				lastSyncAt: row.last_sync_at_iso || undefined,
				indexLagMs: row.last_sync_at_ms ? now - row.last_sync_at_ms : null,
			})),
		};
	}

	getTasks(options: {
		filter: string[];
		sort: 'priority' | 'due' | 'updated_at';
		direction?: 'asc' | 'desc';
		limit: number;
	}): { tasks: IndexedTask[]; projectCount: number; totalOpenTasks: number } {
		// Build query with filters
		let query =
			'SELECT t.*, p.project_name FROM wrkq_index_tasks t JOIN wrkq_index_projects p ON t.project_id = p.project_id';
		const params: (string | number)[] = [];

		if (options.filter.length > 0) {
			const placeholders = options.filter.map(() => '?').join(', ');
			query += ` WHERE t.state IN (${placeholders})`;
			params.push(...options.filter);
		}

		// Sort
		const dir = options.direction === 'desc' ? 'DESC' : 'ASC';
		if (options.sort === 'priority') {
			query += ` ORDER BY t.priority ${dir}, t.updated_at_ms DESC`;
		} else if (options.sort === 'due') {
			query += ` ORDER BY CASE WHEN t.due_at_ms IS NULL THEN 1 ELSE 0 END, t.due_at_ms ${dir}`;
		} else {
			query += ` ORDER BY t.updated_at_ms ${dir}`;
		}

		query += ' LIMIT ?';
		params.push(options.limit);

		const rows = this.db.prepare(query).all(...params) as (TaskRow & { project_name: string })[];

		const tasks = rows.map((row) => taskRowToIndexedTask(row, row.project_name));

		// Get total counts
		const projectCount = (
			this.db
				.prepare('SELECT COUNT(DISTINCT project_id) as cnt FROM wrkq_index_projects')
				.get() as { cnt: number }
		).cnt;
		const openCount = (
			this.db
				.prepare(
					`SELECT COUNT(*) as cnt FROM wrkq_index_tasks WHERE state IN ('open', 'in_progress', 'blocked')`,
				)
				.get() as { cnt: number }
		).cnt;

		return {
			tasks: tasks.map((task) => ({ ...task, meta: task.meta ?? {} })),
			projectCount,
			totalOpenTasks: openCount,
		};
	}

	getInbox(options: {
		filter: string[];
		sort: 'priority' | 'due' | 'updated_at';
		direction?: 'asc' | 'desc';
		limit: number;
	}): { tasks: IndexedTask[]; projectCount: number } {
		// Build query for inbox tasks (path starts with 'inbox/')
		let query = `SELECT t.*, p.project_name FROM wrkq_index_tasks t JOIN wrkq_index_projects p ON t.project_id = p.project_id WHERE t.path LIKE 'inbox/%'`;
		const params: (string | number)[] = [];

		if (options.filter.length > 0) {
			const placeholders = options.filter.map(() => '?').join(', ');
			query += ` AND t.state IN (${placeholders})`;
			params.push(...options.filter);
		}

		// Sort
		const dir = options.direction === 'desc' ? 'DESC' : 'ASC';
		if (options.sort === 'priority') {
			query += ` ORDER BY t.priority ${dir}, t.updated_at_ms DESC`;
		} else if (options.sort === 'due') {
			query += ` ORDER BY CASE WHEN t.due_at_ms IS NULL THEN 1 ELSE 0 END, t.due_at_ms ${dir}`;
		} else {
			query += ` ORDER BY t.updated_at_ms ${dir}`;
		}

		query += ' LIMIT ?';
		params.push(options.limit);

		const rows = this.db.prepare(query).all(...params) as (TaskRow & { project_name: string })[];

		const tasks = rows.map((row) => taskRowToIndexedTask(row, row.project_name));
		const projectCount = (
			this.db
				.prepare('SELECT COUNT(DISTINCT project_id) as cnt FROM wrkq_index_projects')
				.get() as { cnt: number }
		).cnt;

		return {
			tasks: tasks.map((task) => ({ ...task, meta: task.meta ?? {} })),
			projectCount,
		};
	}

	private async syncAllProjects(): Promise<void> {
		const enabled = getWrkqEnabledProjects(this.registry);

		// Group projects by dbPath to sync efficiently
		const projectsByDb = new Map<string, string[]>();
		for (const project of enabled) {
			const dbPath = resolveWrkqDbPath(project);
			const existing = projectsByDb.get(dbPath) ?? [];
			existing.push(project.projectId);
			projectsByDb.set(dbPath, existing);
		}

		// Sync each dbPath once (covers all its projects)
		for (const [dbPath, projectIds] of projectsByDb) {
			await this.syncDbProjects(dbPath, projectIds);
		}
	}

	private startWatchers(): void {
		const enabled = getWrkqEnabledProjects(this.registry);
		for (const project of enabled) {
			this.startWatcher(project.projectId);
		}
	}

	private startWatcher(projectId: string): void {
		const project = this.registry.getProject(projectId);
		if (!project || project.wrkqEnabled === false) {
			this.stopWatcherForProject(projectId);
			return;
		}
		let dbPath: string;
		try {
			dbPath = resolveWrkqDbPath(project);
		} catch {
			this.stopWatcherForProject(projectId);
			return;
		}

		// Register this project with its dbPath
		let projectsForDb = this.projectsByDb.get(dbPath);
		if (!projectsForDb) {
			projectsForDb = new Set();
			this.projectsByDb.set(dbPath, projectsForDb);
		}
		projectsForDb.add(projectId);

		// If watcher already exists for this dbPath, nothing more to do
		if (this.watchProcessesByDb.has(dbPath)) return;

		// Find maximum lastEventId across all projects using this dbPath
		let maxSince = 0;
		for (const pid of projectsForDb) {
			const row = this.db
				.prepare('SELECT last_event_id FROM wrkq_index_projects WHERE project_id = ?')
				.get(pid) as { last_event_id: number } | undefined;
			if (row && row.last_event_id > maxSince) {
				maxSince = row.last_event_id;
			}
		}

		const child = this.wrkqCli.spawnWrkq(
			['watch', '--ndjson', '--since', String(maxSince), '--follow=true'],
			{ dbPath },
		);
		this.watchProcessesByDb.set(dbPath, child);
		let buffer = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			buffer += chunk;
			let idx = buffer.indexOf('\n');
			while (idx >= 0) {
				const line = buffer.slice(0, idx).trim();
				buffer = buffer.slice(idx + 1);
				if (line) {
					this.handleWatchLine(dbPath, line);
				}
				idx = buffer.indexOf('\n');
			}
		});
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (chunk: string) => {
			console.error(`[WrkqIndexDb] watch stderr (${dbPath}):`, chunk.trim());
		});
		child.on('close', (code: number) => {
			console.warn(`[WrkqIndexDb] watch exited for db ${dbPath} with code ${code}`);
			this.watchProcessesByDb.delete(dbPath);
		});
	}

	private stopWatcherForProject(projectId: string): void {
		// Find which dbPath this project uses and remove it from that set
		for (const [dbPath, projectSet] of this.projectsByDb) {
			if (projectSet.has(projectId)) {
				projectSet.delete(projectId);
				// If no more projects use this dbPath, stop the watcher
				if (projectSet.size === 0) {
					const proc = this.watchProcessesByDb.get(dbPath);
					if (proc) {
						proc.kill('SIGTERM');
						this.watchProcessesByDb.delete(dbPath);
					}
					this.projectsByDb.delete(dbPath);
				}
				break;
			}
		}
	}

	private handleWatchLine(dbPath: string, line: string): void {
		try {
			const event = JSON.parse(line) as { id?: number; timestamp?: string };
			const projectIds = this.projectsByDb.get(dbPath);
			if (!projectIds) return;

			// Update lastEventId for all projects using this dbPath
			if (typeof event.id === 'number') {
				for (const projectId of projectIds) {
					const updateStmt = this.db.prepare(`
						UPDATE wrkq_index_projects
						SET last_event_id = MAX(last_event_id, ?),
						    last_event_at_ms = ?,
						    last_event_at_iso = ?
						WHERE project_id = ?
					`);
					const now = Date.now();
					updateStmt.run(event.id, now, event.timestamp || new Date(now).toISOString(), projectId);
				}
			}

			// Debounce sync at the dbPath level
			this.scheduleSyncForDb(dbPath);
		} catch (err) {
			console.error(`[WrkqIndexDb] Failed to parse watch line for db ${dbPath}:`, err);
		}
	}

	private scheduleSyncForDb(dbPath: string): void {
		// If already scheduled, skip
		if (this.dbSyncTimers.has(dbPath)) return;

		const handle = setTimeout(() => {
			this.dbSyncTimers.delete(dbPath);
			const projectIds = this.projectsByDb.get(dbPath);
			if (!projectIds || projectIds.size === 0) return;

			void this.syncDbProjects(dbPath, [...projectIds]);
		}, 100);
		this.dbSyncTimers.set(dbPath, handle);
	}

	/**
	 * Sync all projects using a single dbPath by fetching data once and applying to each.
	 */
	private async syncDbProjects(dbPath: string, projectIds: string[]): Promise<void> {
		try {
			// Ensure at least one project is migrated
			const firstProjectId = projectIds[0];
			if (firstProjectId) {
				await this.ensureMigrated(firstProjectId, dbPath);
			}

			// Fetch all data ONCE for this dbPath
			const containers = (await this.wrkqCli.runJson(['find', '--type', 'p'], { dbPath })) as
				| WrkqFindEntry[]
				| null;
			const containerList = containers ?? [];
			const containerByPath = new Map(containerList.map((c) => [c.path, c]));
			const containerByUuid = new Map(containerList.map((c) => [c.uuid, c]));

			const taskEntries = (await this.wrkqCli.runJson(['find'], { dbPath })) as
				| WrkqFindEntry[]
				| null;
			const ideaEntries = (await this.wrkqCli.runJson(['find', '--state', 'idea'], { dbPath })) as
				| WrkqFindEntry[]
				| null;
			const archivedEntries = (await this.wrkqCli.runJson(['find', '--state', 'archived'], {
				dbPath,
			})) as WrkqFindEntry[] | null;
			const tasks = [
				...(taskEntries ?? []),
				...(ideaEntries ?? []),
				...(archivedEntries ?? []),
			].filter((t) => t.type === 'task');

			const actorRows = (await this.wrkqCli.runAdmJson(['actors', 'ls'], { dbPath })) as
				| WrkqAdmActor[]
				| null;
			const actors = actorRows ?? [];
			const actorBySlug = new Map(actors.map((actor) => [actor.slug, actor]));
			const actorByUuid = new Map(actors.map((actor) => [actor.uuid, actor]));

			const detailedTasks = await this.fetchTaskDetails(
				dbPath,
				tasks.map((task) => task.uuid),
			);
			const detailedByUuid = new Map(detailedTasks.map((task) => [task.uuid, task]));

			// Build container tree once (it's the same for all projects)
			const containerTree = this.buildContainerTree(containerList, tasks);

			// Now apply to each project in a transaction
			this.db.exec('BEGIN IMMEDIATE');
			try {
				for (const projectId of projectIds) {
					const project = this.registry.getProject(projectId);
					if (!project || project.wrkqEnabled === false) continue;
					const projectName = project.wrkqDisplayName || project.projectId;

					// Upsert project index
					const existingRow = this.db
						.prepare(
							'SELECT last_event_id, last_event_at_iso FROM wrkq_index_projects WHERE project_id = ?',
						)
						.get(projectId) as
						| { last_event_id: number; last_event_at_iso: string | null }
						| undefined;

					const now = Date.now();
					const nowIso = new Date(now).toISOString();

					this.db
						.prepare(`
							INSERT OR REPLACE INTO wrkq_index_projects (
								project_id, project_name, last_event_id, last_event_at_ms, last_event_at_iso,
								last_sync_at_ms, last_sync_at_iso
							) VALUES (?, ?, ?, ?, ?, ?, ?)
						`)
						.run(
							projectId,
							projectName,
							existingRow?.last_event_id ?? 0,
							existingRow ? now : null,
							existingRow?.last_event_at_iso ?? null,
							now,
							nowIso,
						);

					this.projectNames.set(projectId, projectName);

					// Delete existing tasks and containers for this project
					this.db.prepare('DELETE FROM wrkq_index_tasks WHERE project_id = ?').run(projectId);
					this.db.prepare('DELETE FROM wrkq_index_containers WHERE project_id = ?').run(projectId);

					// Insert tasks
					const indexedTasks = this.buildIndexedTasks(
						tasks,
						detailedByUuid,
						containerByPath,
						containerByUuid,
						actorBySlug,
						actorByUuid,
						projectId,
						projectName,
					);

					const insertTask = this.db.prepare(`
						INSERT INTO wrkq_index_tasks (
							project_id, task_uuid, task_id, slug, title, state, priority, kind,
							parent_task_uuid, assignee_json, due_at_ms, due_at_iso, labels_json, meta_json,
							updated_at_ms, updated_at_iso, etag, requested_by_project_id, assigned_project_id,
							acknowledged_at_ms, acknowledged_at_iso, resolution, cp_project_id, cp_run_id,
							cp_session_id, sdk_session_id, run_status, blocked_by_json, project_ref_json,
							project_id_ref, project_name_ref, global_task_id, path
						) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					`);

					for (const task of indexedTasks) {
						const dueMs = task.due_at ? new Date(task.due_at).getTime() : null;
						const updatedMs = new Date(task.updated_at).getTime();
						const ackMs = task.acknowledged_at ? new Date(task.acknowledged_at).getTime() : null;

						insertTask.run(
							projectId,
							task.uuid,
							task.id,
							task.slug,
							task.title,
							task.state,
							task.priority,
							task.kind,
							task.parent_task_uuid ?? null,
							task.assignee ? JSON.stringify(task.assignee) : null,
							dueMs,
							task.due_at ?? null,
							task.labels.length > 0 ? JSON.stringify(task.labels) : null,
							Object.keys(task.meta).length > 0 ? JSON.stringify(task.meta) : null,
							updatedMs,
							task.updated_at,
							task.etag ?? null,
							task.requested_by_project_id ?? null,
							task.assigned_project_id ?? null,
							ackMs,
							task.acknowledged_at ?? null,
							task.resolution ?? null,
							task.cp_project_id ?? null,
							task.cp_run_id ?? null,
							task.cp_session_id ?? null,
							null, // sdk_session_id deprecated - always null
							task.run_status ?? null,
							task.blocked_by.length > 0 ? JSON.stringify(task.blocked_by) : null,
							JSON.stringify(task.project),
							task.project.id,
							task.project.title ?? null,
							task.global_task_id ?? null,
							task.path,
						);
					}

					// Insert containers (flatten the tree)
					const insertContainer = this.db.prepare(`
						INSERT INTO wrkq_index_containers (
							project_id, container_uuid, id, slug, title, path, parent_uuid,
							kind, sort_index, section_uuid, etag, open_task_count, total_task_count
						) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					`);

					const flattenContainers = (nodes: ContainerNode[]): void => {
						for (const node of nodes) {
							insertContainer.run(
								projectId,
								node.uuid,
								node.id,
								node.slug,
								node.title,
								node.path,
								node.parent_uuid,
								node.kind,
								node.sort_index,
								node.section_uuid,
								node.etag,
								node.open_task_count,
								node.total_task_count,
							);
							flattenContainers(node.children);
						}
					};

					flattenContainers(containerTree);
				}

				this.db.exec('COMMIT');
			} catch (err) {
				this.db.exec('ROLLBACK');
				throw err;
			}
		} catch (err) {
			console.warn(`[WrkqIndexDb] Failed to sync projects for db ${dbPath}:`, err);
		}
	}

	private buildIndexedTasks(
		tasks: WrkqFindEntry[],
		detailedByUuid: Map<string, WrkqCatTask>,
		containerByPath: Map<string, WrkqFindEntry>,
		containerByUuid: Map<string, WrkqFindEntry>,
		actorBySlug: Map<string, WrkqAdmActor>,
		actorByUuid: Map<string, WrkqAdmActor>,
		projectId: string,
		projectName: string,
	): IndexedTask[] {
		return tasks.map((task) => {
			const detail = detailedByUuid.get(task.uuid);
			const containerPath = task.path.split('/').slice(0, -1).join('/');
			const container = containerByPath.get(containerPath);
			const projectNode = container ? containerByUuid.get(container.uuid) : null;
			const assigneeSlug = detail?.assignee ?? null;
			const assigneeActor = assigneeSlug ? (actorBySlug.get(assigneeSlug) ?? null) : null;
			const assigneeUuid = detail?.assignee_actor_uuid ?? null;
			const assigneeActorByUuid = assigneeUuid ? (actorByUuid.get(assigneeUuid) ?? null) : null;
			const assignee =
				assigneeActor || assigneeActorByUuid
					? {
							uuid: assigneeActorByUuid?.uuid ?? assigneeActor?.uuid ?? assigneeUuid ?? '',
							slug: assigneeActor?.slug ?? assigneeActorByUuid?.slug ?? assigneeSlug ?? '',
							role: actorRoleSchema.parse(
								assigneeActor?.role ?? assigneeActorByUuid?.role ?? 'agent',
							),
						}
					: null;

			const projectRef = projectNode ?? container;

			// Build blocked_by from incoming "blocks" relations
			const COMPLETED_STATES = new Set(['completed', 'archived', 'deleted']);
			const incomingBlocks = (detail?.relations ?? []).filter(
				(rel) => rel.direction === 'incoming' && rel.kind === 'blocks',
			);
			const blockedBy = incomingBlocks
				.filter((rel) => {
					const blockerDetail = detailedByUuid.get(rel.task_uuid);
					const currentState = blockerDetail?.state ?? rel.task_state;
					return !currentState || !COMPLETED_STATES.has(currentState);
				})
				.map((rel) => {
					const blockerDetail = detailedByUuid.get(rel.task_uuid);
					return {
						uuid: rel.task_uuid,
						id: rel.task_id,
						slug: rel.task_slug,
						title: rel.task_title,
						state: taskStateSchema.parse(blockerDetail?.state ?? rel.task_state ?? 'open'),
					};
				});

			return {
				uuid: task.uuid,
				id: task.id,
				slug: task.slug,
				title: task.title,
				state: taskStateSchema.parse(task.state ?? detail?.state ?? 'open'),
				priority: Number(detail?.priority ?? task.priority ?? 3),
				kind: taskKindSchema.parse(detail?.kind ?? task.kind ?? 'task'),
				parent_task_uuid: detail?.parent_task_uuid ?? null,
				assignee,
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
				sdk_session_id: null, // deprecated - always null
				run_status: normalizeRunStatus(detail?.run_status ?? task.run_status),
				blocked_by: blockedBy,
				project: {
					uuid: projectRef?.uuid ?? '',
					id: projectRef?.id ?? '',
					slug: projectRef?.slug ?? '',
					title: projectRef?.title ?? projectRef?.slug ?? '',
					path: projectRef?.path ?? containerPath,
				},
				projectId,
				projectName,
				global_task_id: `${projectId}:${task.id}`,
				path: task.path,
			};
		});
	}

	private buildContainerTree(containers: WrkqFindEntry[], tasks: WrkqFindEntry[]): ContainerNode[] {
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

	private buildContainerTreeFromRows(rows: ContainerRow[]): ContainerNode[] {
		const nodes = new Map<string, ContainerNode>();
		const roots: ContainerNode[] = [];

		for (const row of rows) {
			nodes.set(row.container_uuid, containerRowToNode(row));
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

		return roots;
	}

	private async fetchTaskDetails(dbPath: string, ids: string[]): Promise<WrkqCatTask[]> {
		const results: WrkqCatTask[] = [];
		const chunkSize = 40;
		for (let i = 0; i < ids.length; i += chunkSize) {
			const chunk = ids.slice(i, i + chunkSize);
			if (chunk.length === 0) continue;
			const data = (await this.wrkqCli.runNdjson(['cat', ...chunk], { dbPath })) as WrkqCatTask[];
			results.push(...data);
		}
		return results;
	}

	private async ensureMigrated(projectId: string, dbPath: string): Promise<void> {
		if (this.migrated.has(projectId)) return;
		await this.wrkqCli.runAdmText(['migrate'], { dbPath });
		this.migrated.add(projectId);
	}
}
