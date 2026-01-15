import type { Router } from 'express';
import {
	type WrkqCatTask,
	WrkqConflictError,
	WrkqNotFoundError,
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	applyProjectPrefix,
	asyncHandler,
	buildContainerMaps,
	buildMetaArg,
	crossProjectTaskMoveRequestSchema,
	crossProjectTaskMoveResponseSchema,
	ensureProjectActor,
	ensureRequestActor,
	fetchContainers,
	fetchTaskDetail,
	findTaskByPath,
	findTaskByUuid,
	getParam,
	getWrkqProject,
	isUniqueSlugConflict,
	listTaskComments,
	parseGlobalTaskId,
	projectRootPath,
	resolveActor,
	resolveUniqueTaskPath,
	resolveWrkqDbPath,
	withWriteQueue,
} from './shared.js';

export function registerWrkqCrossProjectRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { registry, wrkqCli, actorDirectory, writeQueue } = deps;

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

			const existingByPath = await findTaskByPath(wrkqCli, destDb, destPath);
			if (existingByPath) {
				if (existingByPath.uuid === sourceTask.uuid) {
					if (!sameDb) existingInDest = existingByPath;
				} else {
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
				if (existingInDest.state !== 'deleted') {
					throw new WrkqConflictError(
						'Task with this UUID already exists and is active in destination project',
					);
				}
			}

			if (sameDb) {
				await withWriteQueue(writeQueue, sourceProject.projectId, async () => {
					await wrkqCli.runText(['mv', sourceTask.id, destPath], {
						dbPath: sourceDb,
						actor: actorSlug,
					});
					await wrkqCli.runText(
						['comment', 'add', sourceTask.id, '-m', `Moved from project ${sourceProjectId}`],
						{ dbPath: sourceDb, actor: actorSlug },
					);
				});

				const destTask = await fetchTaskDetail(wrkqCli, registry, destProject.projectId, destPath);
				if (!destTask) throw new WrkqNotFoundError('Destination task not found');

				res.json(
					crossProjectTaskMoveResponseSchema.parse({
						source: sourceTask,
						destination: destTask,
					}),
				);
				return;
			}

			const sourceComments = await listTaskComments(wrkqCli, sourceDb, sourceTaskId);

			await withWriteQueue(writeQueue, sourceProject.projectId, async () => {
				await wrkqCli.runText(['set', sourceTask.id, '--state', 'deleted'], {
					dbPath: sourceDb,
					actor: actorSlug,
				});
			});

			let destTaskRef: string;
			try {
				if (existingInDest) {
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

					// biome-ignore lint/correctness/noUnreachable: loop exits via break/throw, increment unused but clarifies intent
					for (let attempt = 0; attempt < 3; attempt += 1) {
						try {
							await withWriteQueue(writeQueue, destProject.projectId, createDestTask);
							break;
						} catch (err) {
							if (attempt < 2 && isUniqueSlugConflict(err)) {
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

			const destComments = await listTaskComments(wrkqCli, destDb, destTask.id);
			const existingCommentIds = new Set(
				destComments
					.filter((c) => c.meta && typeof c.meta === 'object' && 'source_comment_id' in c.meta)
					.map((c) => (c.meta as Record<string, unknown>).source_comment_id as string),
			);

			for (const comment of sourceComments) {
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
				crossProjectTaskMoveResponseSchema.parse({
					source: updatedSource,
					destination: destTask,
				}),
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
}
