import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	taskStateSchema,
	taskKindSchema,
	actorRoleSchema,
	type ContainerNode,
	type ProjectTaskListItem,
} from '@lherron/shared';
import { atomicWriteJson, ensureDir } from '../fs.js';
import type { ProjectRegistry } from '../registry.js';
import { WrkqCli } from './wrkq-cli.js';
import { getWrkqEnabledProjects, resolveWrkqDbPath } from './wrkq-utils.js';
import { parseLabels } from './wrkq-utils.js';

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
	etag: number;
	updated_at: string;
	requested_by_project_id?: string | null;
	assigned_project_id?: string | null;
	acknowledged_at?: string | null;
	resolution?: string | null;
	project_uuid: string;
	project_id: string;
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

export class WrkqIndexService {
	private readonly projects = new Map<string, ProjectIndex>();
	private readonly watchers = new Map<string, ReturnType<typeof setTimeout> | null>();
	private readonly watchProcesses = new Map<string, ChildProcessWithoutNullStreams>();
	private readonly migrated = new Set<string>();

	constructor(
		private readonly registry: ProjectRegistry,
		private readonly wrkqCli: WrkqCli,
		private readonly stateDir: string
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
		await this.syncProject(projectId);
		this.persist();
		this.startWatcher(projectId);
	}

	removeProject(projectId: string): void {
		this.stopWatcher(projectId);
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
			['open', 'in_progress', 'blocked'].includes(task.state)
		).length;

		return {
			tasks: limited,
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
			project.tasks.filter((task) => task.path.startsWith('inbox/'))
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
			tasks: sorted.slice(0, options.limit),
			projectCount: this.projects.size,
		};
	}

	private async syncAllProjects(): Promise<void> {
		const enabled = getWrkqEnabledProjects(this.registry);
		for (const project of enabled) {
			try {
				await this.syncProject(project.projectId);
			} catch (err) {
				console.warn(`[WrkqIndex] Failed to sync project ${project.projectId}:`, err);
			}
		}
		this.persist();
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
			this.stopWatcher(projectId);
			return;
		}
		if (this.watchProcesses.has(projectId)) return;
		const dbPath = resolveWrkqDbPath(project);
		const existing = this.projects.get(projectId);
		const since = existing?.lastEventId ?? 0;
		const child = this.wrkqCli.spawnWrkq(['watch', '--ndjson', '--since', String(since), '--follow=true'], {
			dbPath,
		});
		this.watchProcesses.set(projectId, child);
		let buffer = '';
		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (chunk) => {
			buffer += chunk;
			let idx = buffer.indexOf('\n');
			while (idx >= 0) {
				const line = buffer.slice(0, idx).trim();
				buffer = buffer.slice(idx + 1);
				if (line) {
					this.handleWatchLine(projectId, line);
				}
				idx = buffer.indexOf('\n');
			}
		});
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (chunk) => {
			console.error(`[WrkqIndex] watch stderr (${projectId}):`, chunk.trim());
		});
		child.on('close', (code) => {
			console.warn(`[WrkqIndex] watch exited for ${projectId} with code ${code}`);
			this.watchProcesses.delete(projectId);
		});
	}

	private stopWatcher(projectId: string): void {
		const proc = this.watchProcesses.get(projectId);
		if (proc) {
			proc.kill('SIGTERM');
			this.watchProcesses.delete(projectId);
		}
	}

	private handleWatchLine(projectId: string, line: string): void {
		try {
			const event = JSON.parse(line) as { id?: number; timestamp?: string };
			if (typeof event.id === 'number') {
				const project = this.projects.get(projectId);
				if (project && event.id > project.lastEventId) {
					project.lastEventId = event.id;
				}
				if (project && event.timestamp) {
					project.lastEventAt = event.timestamp;
				}
			}
			this.scheduleSync(projectId);
		} catch (err) {
			console.error(`[WrkqIndex] Failed to parse watch line for ${projectId}:`, err);
		}
	}

	private scheduleSync(projectId: string): void {
		if (this.watchers.get(projectId)) return;
		const handle = setTimeout(() => {
			this.watchers.set(projectId, null);
			void this.syncProject(projectId)
				.then(() => this.persist())
				.catch((err) => {
					console.warn(`[WrkqIndex] Failed to sync project ${projectId}:`, err);
				});
		}, 50);
		this.watchers.set(projectId, handle);
	}

	private async syncProject(projectId: string): Promise<void> {
		const project = this.registry.getProject(projectId);
		if (!project?.wrkqDbPath || !project.wrkqEnabled) return;
		const dbPath = resolveWrkqDbPath(project);
		await this.ensureMigrated(projectId, dbPath);
		const projectName = project.wrkqDisplayName || project.projectId;

		const containers = (await this.wrkqCli.runJson(['find', '--type', 'p'], { dbPath })) as WrkqFindEntry[] | null;
		const containerList = containers ?? [];
		const containerByPath = new Map(containerList.map((c) => [c.path, c]));
		const containerByUuid = new Map(containerList.map((c) => [c.uuid, c]));

		const taskEntries = (await this.wrkqCli.runJson(['find'], { dbPath })) as WrkqFindEntry[] | null;
		const archivedEntries = (await this.wrkqCli.runJson(['find', '--state', 'archived'], { dbPath })) as
			| WrkqFindEntry[]
			| null;
		const tasks = [...(taskEntries ?? []), ...(archivedEntries ?? [])].filter((t) => t.type === 'task');

		const actorRows = (await this.wrkqCli.runAdmJson(['actors', 'ls'], { dbPath })) as WrkqAdmActor[] | null;
		const actors = actorRows ?? [];
		const actorBySlug = new Map(actors.map((actor) => [actor.slug, actor]));
		const actorByUuid = new Map(actors.map((actor) => [actor.uuid, actor]));

		const detailedTasks = await this.fetchTaskDetails(dbPath, tasks.map((task) => task.uuid));
		const detailedByUuid = new Map(detailedTasks.map((task) => [task.uuid, task]));

		const indexedTasks: IndexedTask[] = tasks.map((task) => {
			const detail = detailedByUuid.get(task.uuid);
			const containerPath = task.path.split('/').slice(0, -1).join('/');
			const container = containerByPath.get(containerPath);
			const projectNode = container ? containerByUuid.get(container.uuid) : null;
			const assigneeSlug = detail?.assignee ?? null;
			const assigneeActor = assigneeSlug ? actorBySlug.get(assigneeSlug) ?? null : null;
			const assigneeUuid = detail?.assignee_actor_uuid ?? null;
			const assigneeActorByUuid = assigneeUuid ? actorByUuid.get(assigneeUuid) ?? null : null;
			const assignee = assigneeActor || assigneeActorByUuid
				? {
						uuid: assigneeActorByUuid?.uuid ?? assigneeActor?.uuid ?? assigneeUuid ?? '',
						slug: assigneeActor?.slug ?? assigneeActorByUuid?.slug ?? assigneeSlug ?? '',
						role: actorRoleSchema.parse(
							assigneeActor?.role ?? assigneeActorByUuid?.role ?? 'agent'
						),
					}
				: null;

			const projectRef = projectNode ?? container;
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
				updated_at: detail?.updated_at ?? task.updated_at ?? new Date().toISOString(),
				etag: Number(detail?.etag ?? task.etag ?? 1),
				requested_by_project_id:
					detail?.requested_by_project_id ?? task.requested_by_project_id ?? null,
				assigned_project_id: detail?.assigned_project_id ?? task.assigned_project_id ?? null,
				acknowledged_at: normalizeDate(detail?.acknowledged_at ?? task.acknowledged_at),
				resolution: detail?.resolution ?? task.resolution ?? null,
				project: {
					uuid: projectRef?.uuid ?? '',
					id: projectRef?.id ?? '',
					slug: projectRef?.slug ?? '',
					title: projectRef?.title ?? projectRef?.slug ?? '',
					path: projectRef?.path ?? containerPath,
				},
				projectId: projectId,
				projectName,
				global_task_id: `${projectId}:${task.id}`,
				path: task.path,
			};
		});

		const containerTree = this.buildContainerTree(containerList, tasks);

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
				nodes.get(node.parent_uuid)!.children.push(node);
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
