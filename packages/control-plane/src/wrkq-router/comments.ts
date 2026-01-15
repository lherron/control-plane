import type { Router } from 'express';
import {
	WrkqNotFoundError,
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	asyncHandler,
	createCommentRequestSchema,
	ensureRequestActor,
	fetchTaskSummary,
	getParam,
	getWrkqProject,
	listTaskComments,
	projectRootPath,
	resolveActor,
	resolveTaskRef,
	resolveWrkqDbPath,
	taskCommentsResponseSchema,
	withWriteQueue,
} from './shared.js';

export function registerWrkqCommentRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { registry, wrkqCli, actorDirectory, writeQueue } = deps;

	router.get(
		'/:projectId/tasks/:taskId/comments',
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
}
