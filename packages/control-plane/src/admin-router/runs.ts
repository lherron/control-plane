import type { RunStatus } from '@lherron/shared';
import type { Router } from 'express';
import {
	type AdminRouterDeps,
	PostRunSchema,
	handleValidationError,
	log,
	normalizeSpaceBody,
	resolveRunSession,
} from './shared.js';

export function registerAdminRunRoutes(router: Router, deps: AdminRouterDeps): void {
	router.post('/runs', async (req, res) => {
		const normalized = normalizeSpaceBody(req.body as Record<string, unknown>);
		const parseResult = PostRunSchema.safeParse(normalized);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const {
			projectId,
			prompt,
			mode,
			session: sessionReq,
			maxTurns,
			metadata,
			attachments,
		} = parseResult.data;

		if (!projectId) {
			return res.status(400).json({ error: 'projectId is required' });
		}

		const space = deps.registry.getProject(projectId);
		if (!space) return res.status(404).json({ error: 'space not found' });

		const runMode = mode ?? 'detached';
		if (runMode !== 'detached') {
			return res.status(400).json({ error: `Unsupported mode: ${runMode}` });
		}

		const sessionResult = await resolveRunSession(deps, {
			projectId,
			session: sessionReq,
			maxTurns,
		});
		if (!sessionResult.ok) {
			return res.status(sessionResult.status).json({ error: sessionResult.error });
		}
		const sessionRecord = sessionResult.session;

		const normalizedInput = {
			gatewayId: 'internal',
			conversation: { kind: 'terminal' as const },
			projectId,
			ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'batch' },
			content: prompt,
			attachments,
			metadata: {
				...(metadata ?? {}),
				sessionId: sessionRecord.sessionId,
				mode: 'detached',
				origin: metadata?.origin ?? 'batch',
			},
			receivedAt: Date.now(),
		};

		const run = deps.runs.enqueue(normalizedInput);
		return res.json({ runId: run.runId, sessionId: sessionRecord.sessionId, status: run.status });
	});

	router.get('/runs', (req, res) => {
		const { status, projectId, sessionId, parentRunId, limit } = req.query as {
			status?: string;
			projectId?: string;
			sessionId?: string;
			parentRunId?: string;
			limit?: string;
		};

		const runMap = new Map<
			string,
			{
				runId: string;
				projectId: string;
				sessionId?: string;
				workItemId?: string;
				kind?: string;
				roleName?: string;
				agentId?: string;
				parentRunId?: string;
				workspaceId?: string;
				lastHeartbeatAt?: number;
				status: string;
				createdAt: number;
				completedAt?: number;
				inputPreview?: string;
			}
		>();

		const projects = deps.registry.listProjects();
		for (const project of projects) {
			if (projectId && project.projectId !== projectId) continue;
			const projectRuns = deps.runs.getRunSummaries(project.projectId);
			for (const run of projectRuns) {
				runMap.set(run.runId, {
					runId: run.runId,
					projectId: project.projectId,
					sessionId: run.sessionId,
					workItemId: run.workItemId,
					kind: run.kind,
					roleName: run.roleName,
					agentId: run.agentId,
					parentRunId: run.parentRunId,
					workspaceId: run.workspaceId,
					lastHeartbeatAt: run.lastHeartbeatAt,
					status: run.status,
					createdAt: run.createdAt,
					completedAt: run.completedAt,
					inputPreview: run.inputPreview ?? '',
				});
			}
		}

		if (deps.runHistory) {
			const historyRuns = deps.runHistory.listIndexEntries({
				projectId: projectId || undefined,
				sessionId: sessionId || undefined,
				parentRunId: parentRunId || undefined,
				status: status as RunStatus | undefined,
			});
			for (const run of historyRuns) {
				if (runMap.has(run.runId)) continue;
				runMap.set(run.runId, {
					runId: run.runId,
					projectId: run.projectId,
					sessionId: run.sessionId,
					workItemId: run.workItemId,
					kind: run.kind,
					roleName: run.roleName,
					agentId: run.agentId,
					parentRunId: run.parentRunId,
					workspaceId: run.workspaceId,
					status: run.status,
					createdAt: run.createdAt,
					completedAt: run.completedAt,
					inputPreview: run.inputPreview ?? '',
				});
			}
		}

		let allRuns = [...runMap.values()];

		if (status) {
			allRuns = allRuns.filter((r) => r.status === status);
		}

		if (sessionId) {
			allRuns = allRuns.filter((r) => r.sessionId === sessionId);
		}

		if (parentRunId) {
			allRuns = allRuns.filter((r) => r.parentRunId === parentRunId);
		}

		allRuns.sort((a, b) => b.createdAt - a.createdAt);

		if (limit) {
			const limitNum = Number.parseInt(limit, 10);
			if (!Number.isNaN(limitNum) && limitNum > 0) {
				allRuns = allRuns.slice(0, limitNum);
			}
		}

		return res.json({ runs: allRuns });
	});

	router.get('/runs/:runId', (req, res) => {
		const runDetail =
			deps.runs.getRunDetail(req.params.runId) ?? deps.runHistory?.getRunDetail(req.params.runId);
		if (!runDetail) return res.status(404).json({ error: 'run not found' });

		return res.json(runDetail);
	});

	router.get('/runs/:runId/events', (req, res) => {
		const { runId } = req.params;
		const {
			types,
			limit = '100',
			offset = '0',
		} = req.query as {
			types?: string;
			limit?: string;
			offset?: string;
		};

		// Check if run exists
		const run = deps.runs.getRun(runId) ?? deps.runHistory?.getRunDetail(runId);
		if (!run) {
			return res.status(404).json({ error: 'run not found' });
		}

		// Check if runEvents repository is available
		if (!deps.runEvents) {
			return res.status(501).json({ error: 'run events not enabled' });
		}

		const typesList = types?.split(',').filter(Boolean);
		const limitNum = Math.min(Number.parseInt(limit, 10) || 100, 1000);
		const offsetNum = Number.parseInt(offset, 10) || 0;

		const result = deps.runEvents.listEvents({
			runId,
			types: typesList,
			limit: limitNum,
			offset: offsetNum,
		});

		return res.json({
			events: result.events,
			total: result.total,
			hasMore: result.events.length + offsetNum < result.total,
		});
	});

	router.get('/runs/:runId/wait', async (req, res) => {
		const { runId } = req.params;
		const timeoutMsParam = req.query.timeoutMs as string | undefined;

		const DEFAULT_TIMEOUT_MS = 30000;
		const MAX_TIMEOUT_MS = 300000;
		let timeoutMs = DEFAULT_TIMEOUT_MS;
		if (timeoutMsParam !== undefined) {
			const parsed = Number.parseInt(timeoutMsParam, 10);
			if (Number.isNaN(parsed) || parsed <= 0) {
				return res.status(400).json({ error: 'timeoutMs must be a positive integer' });
			}
			timeoutMs = Math.min(parsed, MAX_TIMEOUT_MS);
		}

		const runDetail = deps.runs.getRunDetail(runId) ?? deps.runHistory?.getRunDetail(runId);
		if (!runDetail) {
			return res.status(404).json({ error: 'run not found' });
		}

		const terminalStates: RunStatus[] = ['completed', 'failed', 'cancelled'];
		if (terminalStates.includes(runDetail.status)) {
			const response: {
				status: 'completed' | 'failed' | 'cancelled';
				completedAt?: number;
				finalOutput?: string;
				sdkSessionId?: string;
				error?: { code: string; message: string };
			} = {
				status: runDetail.status as 'completed' | 'failed' | 'cancelled',
				completedAt: runDetail.completedAt,
			};
			if (runDetail.status === 'completed') {
				if (runDetail.response?.content) {
					response.finalOutput = runDetail.response.content;
				}
				if (runDetail.sessionId) {
					const session = deps.sessionRepo?.getSession(runDetail.sessionId);
					if (session?.backend?.sessionId) {
						response.sdkSessionId = session.backend.sessionId;
					}
				}
			}
			if (runDetail.status === 'failed' && runDetail.error) {
				response.error = runDetail.error;
			}
			return res.json(response);
		}

		let subscriptionId: string | undefined;
		let cleanedUp = false;

		const cleanup = () => {
			if (cleanedUp) return;
			cleanedUp = true;
			if (subscriptionId) {
				deps.eventHub.unsubscribe(subscriptionId);
			}
		};

		req.on('close', cleanup);

		try {
			const result = await new Promise<{
				status: 'completed' | 'failed' | 'cancelled' | 'timeout';
				completedAt?: number;
				finalOutput?: string;
				sdkSessionId?: string;
				error?: { code: string; message: string };
			}>((resolve) => {
				const timeoutHandle = setTimeout(() => {
					cleanup();
					resolve({ status: 'timeout' });
				}, timeoutMs);

				const { subscriptionId: subId } = deps.eventHub.subscribeExternal(
					{
						projectId: runDetail.projectId,
						mode: 'attach',
						runId,
						wantSnapshot: false,
					},
					(payload) => {
						const event = payload.event;
						if (event.type === 'run_completed' && payload.runId === runId) {
							clearTimeout(timeoutHandle);
							cleanup();
							resolve({
								status: 'completed',
								completedAt: event.completedAt,
								finalOutput: event.finalOutput,
								sdkSessionId: event.sdkSessionId,
							});
						} else if (event.type === 'run_failed' && payload.runId === runId) {
							clearTimeout(timeoutHandle);
							cleanup();
							resolve({
								status: 'failed',
								completedAt: event.failedAt,
								error: event.error,
							});
						} else if (event.type === 'run_cancelled' && payload.runId === runId) {
							clearTimeout(timeoutHandle);
							cleanup();
							resolve({
								status: 'cancelled',
								completedAt: event.cancelledAt,
							});
						}
					},
				);
				subscriptionId = subId;
			});

			return res.json(result);
		} catch (error) {
			cleanup();
			log.error('admin.runs.wait.error', {
				message: 'Error waiting for run',
				trace: { runId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(500).json({ error: 'Internal error waiting for run' });
		}
	});

	router.post('/runs/:runId/cancel', (req, res) => {
		const run = deps.runs.getRun(req.params.runId);
		if (!run) return res.status(404).json({ error: 'run not found' });

		if (run.status !== 'queued' && run.status !== 'running') {
			return res.status(400).json({ error: `Cannot cancel run with status: ${run.status}` });
		}

		deps.runs.setStatus(run.projectId, run.runId, 'cancelled');

		return res.json({ ok: true, runId: run.runId, status: 'cancelled' });
	});
}
