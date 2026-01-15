import type { Router } from 'express';
import {
	WrkqNotFoundError,
	type WrkqRouterDeps,
	asyncHandler,
	createTaskRelationRequestSchema,
	ensureRequestActor,
	fetchTaskSummary,
	getParam,
	getWrkqProject,
	listTaskRelations,
	projectRootPath,
	resolveActor,
	resolveTaskRef,
	resolveWrkqDbPath,
	taskRelationsResponseSchema,
	withWriteQueue,
} from './shared.js';

export function registerWrkqRelationRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { registry, wrkqCli, actorDirectory, writeQueue } = deps;

	router.get(
		'/:projectId/tasks/:taskId/relations',
		asyncHandler(async (req, res) => {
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
}
