import type { Router } from 'express';
import {
	ASYNC_TRIAGE_COMMENT_MAX_CHARS,
	WrkqNotFoundError,
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	asyncHandler,
	buildTriageMeta,
	buildTriagePrompt,
	ensureRequestActor,
	fetchTaskDetail,
	formatRunResult,
	getParam,
	getWrkqProject,
	mapRunStatus,
	normalizeMeta,
	normalizeTriageStatus,
	resolveActor,
	resolveWrkqDbPath,
	triageWrkqRequestSchema,
	triageWrkqResponseSchema,
	truncateForComment,
	updateTaskFieldsWithRetry,
	waitForRunCompletion,
	withWriteQueue,
	wrkqApiErrorSchema,
} from './shared.js';

export function registerWrkqTriageRoutes(router: Router, deps: WrkqRouterDeps): void {
	const {
		registry,
		wrkqCli,
		actorDirectory,
		writeQueue,
		runs,
		runHistory,
		sessionBackends,
		sessionRepo,
		workItemCoordinator,
	} = deps;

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

			// Create/ensure WorkItem via coordinator if available
			let workItemId: string | undefined;
			let run: ReturnType<typeof runs.enqueue>;
			if (workItemCoordinator) {
				const result = await workItemCoordinator.ensureWorkItemForWrkqTask({
					projectId: project.projectId,
					sourceRef: {
						dbPath,
						taskUuid: task.uuid,
						taskId: task.id,
						path: task.path,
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
						// Include work item ID if available (new model)
						...(workItemId ? { cp_work_item_id: workItemId } : {}),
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
												triageAgent,
												triageModel,
												triagedAt,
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
					// Include work item ID if created (new model)
					...(workItemId ? { workItemId } : {}),
				}),
			);
		}),
	);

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

			// Create/ensure WorkItem via coordinator if available
			let workItemId: string | undefined;
			let run: ReturnType<typeof runs.enqueue>;
			if (workItemCoordinator) {
				const result = await workItemCoordinator.ensureWorkItemForWrkqTask({
					projectId: project.projectId,
					sourceRef: {
						dbPath,
						taskUuid: task.uuid,
						taskId: task.id,
						path: task.path,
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
						// Include work item ID if available (new model)
						...(workItemId ? { cp_work_item_id: workItemId } : {}),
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
												triageAgent,
												triageModel,
												triagedAt,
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
					// Include work item ID if created (new model)
					...(workItemId ? { workItemId } : {}),
				}),
			);
		}),
	);
}
