import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	type ContainerNode,
	type ProjectTaskListItem,
	type TaskRunStatus,
	actorRoleSchema,
	taskKindSchema,
	taskRunStatusSchema,
	taskStateSchema,
} from '@lherron/shared';
import { atomicWriteJson, ensureDir } from '../fs.js';
import type { IProjectRepository } from '../repository-interfaces.js';
import type { WrkqCli } from './wrkq-cli.js';
import { getWrkqEnabledProjects, resolveWrkqDbPath } from './wrkq-utils.js';
import { parseLabels, parseMeta } from './wrkq-utils.js';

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

interface ProjectIndex {
	projectId: string;
	projectName: string;
	lastEventId: number;
	lastEventAt?: string;
	lastSyncAt?: string;
	tasks: IndexedTask[];
	containers: ContainerNode[];
}

interface WrkqIndexFile {
	v: 1;
	projects: Record<string, ProjectIndex>;
}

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

export class WrkqIndexService {
	private readonly projects = new Map<string, ProjectIndex>();
	private readonly watchers = new Map<string, ReturnType<typeof setTimeout> | null>();
	/** Watchers keyed by dbPath (not projectId) to avoid duplicate watchers on same DB */
	private readonly watchProcessesByDb = new Map<string, ChildProcessWithoutNullStreams>();
	/** Map from dbPath to set of projectIds using that database */
	private readonly projectsByDb = new Map<string, Set<string>>();
	/** Debounce timers for syncing all projects on a dbPath */
	private readonly dbSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly migrated = new Set<string>();

	constructor(
		private readonly registry: IProjectRepository,
		private readonly wrkqCli: WrkqCli,
		private readonly stateDir: string,
	) {}

	private filePath(): string {
		return join(this.stateDir, 'wrkq-index.json');
	}

	async load(): Promise<void> {
		ensureDir(this.stateDir);
		if (!existsSync(this.filePath())) return;
		try {
			const raw = JSON.parse(readFileSync(this.filePath(), 'utf-8')) as WrkqIndexFile;
			if (raw.v !== 1 || !raw.projects) return;
			this.projects.clear();
			for (const [projectId, project] of Object.entries(raw.projects)) {
				this.projects.set(projectId, project);
			}
		} catch (err) {
			console.error('[WrkqIndex] Failed to load index:', err);
		}
	}

	async start(): Promise<void> {
		await this.load();
		await this.syncAllProjects();
		this.startWatchers();
	}

	async upsertProject(projectId: string): Promise<void> {
		const project = this.registry.getProject(projectId);
		if (!project?.wrkqDbPath || !project.wrkqEnabled) {
			this.removeProject(projectId);
			return;
		}
		const dbPath = resolveWrkqDbPath(project);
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
		const pending = this.watchers.get(projectId);
		if (pending) clearTimeout(pending);
		this.watchers.delete(projectId);
		this.projects.delete(projectId);
		this.migrated.delete(projectId);
		this.persist();
	}

	getContainersTree(): { projectId: string; projectName: string; containers: ContainerNode[] }[] {
		return [...this.projects.values()].map((project) => ({
			projectId: project.projectId,
			projectName: project.projectName,
			containers: project.containers,
		}));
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
		return {
			projects: [...this.projects.values()].map((project) => ({
				projectId: project.projectId,
				projectName: project.projectName,
				lastEventId: project.lastEventId,
				lastEventAt: project.lastEventAt,
				lastSyncAt: project.lastSyncAt,
				indexLagMs: project.lastSyncAt ? now - new Date(project.lastSyncAt).getTime() : null,
			})),
		};
	}

	getTasks(options: {
		filter: string[];
		sort: 'priority' | 'due' | 'updated_at';
		direction?: 'asc' | 'desc';
		limit: number;
	}): { tasks: IndexedTask[]; projectCount: number; totalOpenTasks: number } {
		const allTasks = [...this.projects.values()].flatMap((project) => project.tasks);
		const filtered = options.filter.length
			? allTasks.filter((task) => options.filter.includes(task.state))
			: allTasks;

		const sorted = [...filtered].sort((a, b) => {
			const dir = options.direction === 'desc' ? -1 : 1;
			if (options.sort === 'priority') {
				if (a.priority !== b.priority) return (a.priority - b.priority) * dir;
				return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
			}
			if (options.sort === 'due') {
				const aDue = a.due_at ? new Date(a.due_at).getTime() : Number.POSITIVE_INFINITY;
				const bDue = b.due_at ? new Date(b.due_at).getTime() : Number.POSITIVE_INFINITY;
				return (aDue - bDue) * dir;
			}
			return (new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime()) * dir;
		});

		const limited = sorted.slice(0, options.limit);
		const totalOpenTasks = allTasks.filter((task) =>
			['open', 'in_progress', 'blocked'].includes(task.state),
		).length;

		return {
			tasks: limited.map((task) => ({ ...task, meta: task.meta ?? {} })),
			projectCount: this.projects.size,
			totalOpenTasks,
		};
	}

	getInbox(options: {
		filter: string[];
		sort: 'priority' | 'due' | 'updated_at';
		direction?: 'asc' | 'desc';
		limit: number;
	}): { tasks: IndexedTask[]; projectCount: number } {
		const tasks = [...this.projects.values()].flatMap((project) =>
			project.tasks.filter((task) => task.path.startsWith('inbox/')),
		);
		const filtered = options.filter.length
			? tasks.filter((task) => options.filter.includes(task.state))
			: tasks;
		const sorted = [...filtered].sort((a, b) => {
			const dir = options.direction === 'desc' ? -1 : 1;
			if (options.sort === 'priority') {
				if (a.priority !== b.priority) return (a.priority - b.priority) * dir;
				return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
			}
			if (options.sort === 'due') {
				const aDue = a.due_at ? new Date(a.due_at).getTime() : Number.POSITIVE_INFINITY;
				const bDue = b.due_at ? new Date(b.due_at).getTime() : Number.POSITIVE_INFINITY;
				return (aDue - bDue) * dir;
			}
			return (new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime()) * dir;
		});
		return {
			tasks: sorted.slice(0, options.limit).map((task) => ({ ...task, meta: task.meta ?? {} })),
			projectCount: this.projects.size,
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
		if (!project?.wrkqDbPath || !project.wrkqEnabled) {
			this.stopWatcherForProject(projectId);
			return;
		}
		const dbPath = resolveWrkqDbPath(project);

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
		// Use MAX to avoid replaying old events (all projects share the same DB)
		let maxSince = 0;
		for (const pid of projectsForDb) {
			const existing = this.projects.get(pid);
			const since = existing?.lastEventId ?? 0;
			if (since > maxSince) maxSince = since;
		}

		const child = this.wrkqCli.spawnWrkq(
			['watch', '--ndjson', '--since', String(maxSince), '--follow=true'],
			{
				dbPath,
			},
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
			console.error(`[WrkqIndex] watch stderr (${dbPath}):`, chunk.trim());
		});
		child.on('close', (code: number) => {
			console.warn(`[WrkqIndex] watch exited for db ${dbPath} with code ${code}`);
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
					const project = this.projects.get(projectId);
					if (project && event.id > project.lastEventId) {
						project.lastEventId = event.id;
					}
					if (project && event.timestamp) {
						project.lastEventAt = event.timestamp;
					}
				}
			}

			// Debounce sync at the dbPath level - only one sync batch per dbPath
			this.scheduleSyncForDb(dbPath);
		} catch (err) {
			console.error(`[WrkqIndex] Failed to parse watch line for db ${dbPath}:`, err);
		}
	}

	private scheduleSyncForDb(dbPath: string): void {
		// If already scheduled, skip
		if (this.dbSyncTimers.has(dbPath)) return;

		const handle = setTimeout(() => {
			this.dbSyncTimers.delete(dbPath);
			const projectIds = this.projectsByDb.get(dbPath);
			if (!projectIds || projectIds.size === 0) return;

			// Fetch data ONCE for the dbPath, then apply to all projects
			void this.syncDbProjects(dbPath, [...projectIds]);
		}, 100); // Longer debounce to batch more events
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

			// Now apply to each project (just metadata differs)
			for (const projectId of projectIds) {
				const project = this.registry.getProject(projectId);
				if (!project?.wrkqDbPath || !project.wrkqEnabled) continue;
				const projectName = project.wrkqDisplayName || project.projectId;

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

				this.projects.set(projectId, {
					projectId,
					projectName,
					lastEventId: this.projects.get(projectId)?.lastEventId ?? 0,
					lastEventAt: this.projects.get(projectId)?.lastEventAt,
					lastSyncAt: new Date().toISOString(),
					tasks: indexedTasks,
					containers: containerTree,
				});
			}

			this.persist();
		} catch (err) {
			console.warn(`[WrkqIndex] Failed to sync projects for db ${dbPath}:`, err);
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
			// Filter out completed/archived/deleted tasks (they no longer block)
			// Look up current state from detailedByUuid for accurate filtering
			const COMPLETED_STATES = new Set(['completed', 'archived', 'deleted']);
			const incomingBlocks = (detail?.relations ?? []).filter(
				(rel) => rel.direction === 'incoming' && rel.kind === 'blocks',
			);
			const blockedBy = incomingBlocks
				.filter((rel) => {
					// Look up the blocker's current state from the detailed tasks map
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
				sdk_session_id: detail?.sdk_session_id ?? task.sdk_session_id ?? null,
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

	private persist(): void {
		const payload: WrkqIndexFile = {
			v: 1,
			projects: Object.fromEntries(this.projects.entries()),
		};
		atomicWriteJson(this.filePath(), payload);
	}

	private async ensureMigrated(projectId: string, dbPath: string): Promise<void> {
		if (this.migrated.has(projectId)) return;
		await this.wrkqCli.runAdmText(['migrate'], { dbPath });
		this.migrated.add(projectId);
	}
}
