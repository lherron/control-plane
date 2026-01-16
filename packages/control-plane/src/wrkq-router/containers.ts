import type { Router } from 'express';
import {
	ASYNC_TRIAGE_COMMENT_MAX_CHARS,
	type BatchTriageBlockedItem,
	type BatchTriageSkippedItem,
	type BatchTriageStartedItem,
	type ContainerNode,
	WrkqNotFoundError,
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	applyProjectPrefix,
	asyncHandler,
	batchTriageRequestSchema,
	batchTriageResponseSchema,
	buildContainerMaps,
	buildContainerTree,
	buildTriageMeta,
	buildTriagePrompt,
	containerDetailResponseSchema,
	containersTreeResponseSchema,
	createContainerRequestSchema,
	crossProjectContainersTreeSchema,
	ensureProjectRoot,
	ensureRequestActor,
	fetchArchivedTasks,
	fetchContainers,
	fetchTaskDetail,
	fetchTaskDetails,
	fetchTaskSummary,
	fetchTasks,
	formatRunResult,
	getParam,
	getWrkqEnabledProjects,
	getWrkqProject,
	mapRunStatus,
	normalizeMeta,
	normalizeTriageStatus,
	projectRootPath,
	pruneProjectRoot,
	resolveActor,
	resolveWrkqDbPath,
	stripProjectPrefix,
	truncateForComment,
	updateTaskFieldsWithRetry,
	waitForRunCompletion,
	withWriteQueue,
	wrkqApiErrorSchema,
} from './shared.js';

export function registerWrkqContainerRoutes(router: Router, deps: WrkqRouterDeps): void {
	const {
		registry,
		wrkqCli,
		actorDirectory,
		index,
		writeQueue,
		runs,
		runHistory,
		sessionBackends,
		sessionRepo,
		workItemCoordinator,
	} = deps;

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

			const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
			const created = containers.find((c) => c.path === containerPath);
			if (!created) throw new WrkqNotFoundError('Container not found after creation');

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
						kind: 'feature',
						etag: created.etag ?? 1,
					},
				}),
			);
		}),
	);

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

			const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
			const containerId = getParam(req, 'containerId');
			let parentContainer = containers.find(
				(entry) => entry.id === containerId || entry.uuid === containerId,
			);
			if (!parentContainer && (containerId === project.projectId || containerId === rootPath)) {
				parentContainer = containers.find((entry) => entry.path === rootPath);
			}
			if (!parentContainer) {
				const fullPath = applyProjectPrefix(containerId, rootPath);
				parentContainer = containers.find((entry) => entry.path === fullPath);
			}
			if (!parentContainer) throw new WrkqNotFoundError('Parent container not found');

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
				const fullPath = applyProjectPrefix(containerId, rootPath);
				const containerByPath = containerMaps.byPath.get(fullPath);
				if (containerByPath) {
					containerPath = containerByPath.path;
				} else {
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

			const allTasks = await fetchTasks(wrkqCli, dbPath, containerPath);
			const tasksInContainer = allTasks.filter((task) => {
				if (task.type !== 'task') return false;
				const parts = task.path.split('/');
				const parentPath = parts.slice(0, -1).join('/');
				return parentPath === containerPath;
			});

			const started: BatchTriageStartedItem[] = [];
			const skipped: BatchTriageSkippedItem[] = [];
			const blocked: BatchTriageBlockedItem[] = [];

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

				if (state !== 'open') {
					skipped.push({ taskId, reason: 'not_eligible' });
					continue;
				}

				if (runStatus === 'queued' || runStatus === 'running') {
					skipped.push({ taskId, reason: 'already_running' });
					continue;
				}

				const relations = detail?.relations ?? [];
				const incomingBlocks = relations.filter(
					(rel) => rel.direction === 'incoming' && rel.kind === 'blocks',
				);

				const blockerIds: string[] = [];
				for (const rel of incomingBlocks) {
					const blocker = await fetchTaskSummary(wrkqCli, dbPath, rel.task_id);
					if (blocker && !COMPLETED_STATES.has(blocker.state)) {
						blockerIds.push(blocker.id);
					}
				}

				if (blockerIds.length > 0) {
					blocked.push({ taskId, blockedBy: blockerIds });
					continue;
				}

				if (dryRun) {
					started.push({ taskId, runId: 'dry-run', sessionId: 'dry-run' });
					continue;
				}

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

				// Create/ensure WorkItem via coordinator if available
				let workItemId: string | undefined;
				let run: ReturnType<typeof runs.enqueue>;
				if (workItemCoordinator) {
					const result = await workItemCoordinator.ensureWorkItemForWrkqTask({
						projectId: project.projectId,
						sourceRef: {
							dbPath,
							taskUuid: fullTask.uuid,
							taskId: fullTask.id,
							path: fullTask.path,
						},
					});
					workItemId = result.workItem.workItemId;

					// Start run via coordinator with triager role
					const { run: coordRun } = workItemCoordinator.startRun({
						workItemId,
						roleName: 'triager',
						kind: 'triage',
						createRun: () => runs.enqueue(normalizedInput),
					});
					run = coordRun;
				} else {
					// Fallback to direct run creation when coordinator not available
					run = runs.enqueue(normalizedInput);
				}
				const initialStatus = mapRunStatus(run.status) ?? 'queued';
				const initialTriageStatus = normalizeTriageStatus(initialStatus) ?? 'queued';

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
								// Include work item ID if available (new model)
								...(workItemId ? { cp_work_item_id: workItemId } : {}),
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
}
