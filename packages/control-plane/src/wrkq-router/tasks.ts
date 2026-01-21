import type { Router } from 'express';
import {
	type ProjectTaskListItem,
	WrkqDbUnavailableError,
	WrkqNotFoundError,
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	ackTasksRequestSchema,
	applyProjectPrefix,
	asyncHandler,
	buildContainerMaps,
	createTaskRequestSchema,
	crossProjectTasksResponseSchema,
	ensureProjectActor,
	ensureProjectRoot,
	ensureRequestActor,
	fetchArchivedTasks,
	fetchContainers,
	fetchTaskDetail,
	fetchTaskDetails,
	fetchTaskSummary,
	fetchTasks,
	getActorMaps,
	getCanonicalWrkqDbPath,
	getParam,
	getWrkqEnabledProjects,
	getWrkqProject,
	listProjectTasks,
	mapAssignee,
	normalizeDate,
	normalizeMeta,
	parseLabels,
	projectRootPath,
	projectTasksResponseSchema,
	resolveActor,
	resolveAssigneeSlug,
	resolveFindStates,
	resolveTaskRef,
	resolveWrkqDbPath,
	restoreTaskRequestSchema,
	sortTasks,
	stripProjectPrefix,
	taskDetailResponseSchema,
	taskKindSchema,
	taskListQuerySchema,
	taskStateSchema,
	updateTaskRequestSchema,
	withWriteQueue,
} from './shared.js';

export function registerWrkqTaskRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { registry, wrkqCli, actorDirectory, index, writeQueue } = deps;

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
				const COMPLETED_STATES = new Set(['completed', 'archived', 'deleted']);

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
					...(data.specification ? ['--specification', data.specification] : []),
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
					...(data.specification !== undefined ? ['--specification', data.specification] : []),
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

			let assigneeSlug: string | undefined;
			if (data.assignee_actor_uuid) {
				assigneeSlug =
					(await resolveAssigneeSlug(wrkqCli, dbPath, data.assignee_actor_uuid)) ?? undefined;
				if (assigneeSlug) {
					await ensureProjectActor(wrkqCli, actorDirectory, dbPath, assigneeSlug);
				}
			}

			await withWriteQueue(writeQueue, project.projectId, async () => {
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
}
