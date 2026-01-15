import type { RunStatus, SessionBackendKind, SessionRecord } from '@lherron/shared';
import type { Router } from 'express';
import {
	type AdminRouterDeps,
	PostRunSchema,
	handleValidationError,
	log,
	normalizeSpaceBody,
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

		const sessionPolicy = sessionReq?.policy ?? 'new';
		let sessionRecord: SessionRecord | undefined;

		if (sessionPolicy === 'new') {
			const backendKind = (sessionReq?.backendKind ?? 'agent-sdk-session') as SessionBackendKind;
			if (!deps.sessionBackends.isKindSupported(backendKind)) {
				return res.status(400).json({ error: `Unsupported backendKind: ${backendKind}` });
			}

			const backendConfig: SessionRecord['backend'] | undefined =
				maxTurns || sessionReq?.model
					? {
							config: {
								...(maxTurns ? { maxTurns } : {}),
								...(sessionReq?.model ? { model: sessionReq.model } : {}),
							},
						}
					: undefined;

			sessionRecord = deps.sessionRepo.createSession({
				projectId,
				backendKind,
				name:
					sessionReq?.name ?? `Batch ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
				source: { kind: 'batch' },
				backend: backendConfig,
			});
		} else if (sessionPolicy === 'resume') {
			const resumeSessionId = sessionReq?.sessionId;
			if (!resumeSessionId) {
				return res.status(400).json({ error: 'sessionId is required for resume' });
			}
			const existing = deps.sessionRepo.getSession(resumeSessionId);
			if (!existing) return res.status(404).json({ error: 'session not found' });
			if (existing.projectId !== projectId) {
				return res.status(400).json({ error: 'session does not belong to project' });
			}
			if (sessionReq?.backendKind && sessionReq.backendKind !== existing.backendKind) {
				return res.status(400).json({ error: 'session backendKind mismatch' });
			}
			if (sessionReq?.model) {
				const existingModel = existing.backend?.config?.model;
				if (existingModel && existingModel !== sessionReq.model) {
					return res.status(400).json({ error: 'session model mismatch' });
				}
			}
			if (!deps.sessionBackends.isKindSupported(existing.backendKind)) {
				return res.status(400).json({ error: `Unsupported backendKind: ${existing.backendKind}` });
			}
			sessionRecord = existing;

			const latestRuns = new Map<string, { createdAt: number; status: string }>();
			for (const run of deps.runs.getRunSummaries(projectId)) {
				if (run.sessionId !== resumeSessionId) continue;
				latestRuns.set(run.runId, { createdAt: run.createdAt, status: run.status });
			}
			if (deps.runHistory) {
				for (const entry of deps.runHistory.listIndexEntries({
					projectId,
					sessionId: resumeSessionId,
				})) {
					if (!latestRuns.has(entry.runId)) {
						latestRuns.set(entry.runId, { createdAt: entry.createdAt, status: entry.status });
					}
				}
			}

			const sorted = [...latestRuns.values()].sort((a, b) => b.createdAt - a.createdAt);
			const latest = sorted[0];
			if (!latest || latest.status !== 'completed') {
				return res
					.status(409)
					.json({ error: 'session cannot be resumed until last run is completed' });
			}

			const status = await deps.sessionBackends.status(projectId, resumeSessionId);
			if (!status.healthy) {
				return res.status(409).json({ error: 'session backend not available for resume' });
			}
		} else {
			return res.status(400).json({ error: `Unsupported session policy: ${sessionPolicy}` });
		}

		if (!sessionRecord) {
			return res.status(500).json({ error: 'Failed to resolve session' });
		}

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
		const { status, projectId, sessionId, limit } = req.query as {
			status?: string;
			projectId?: string;
			sessionId?: string;
			limit?: string;
		};

		const runMap = new Map<
			string,
			{
				runId: string;
				projectId: string;
				sessionId?: string;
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
				status: status as RunStatus | undefined,
			});
			for (const run of historyRuns) {
				if (runMap.has(run.runId)) continue;
				runMap.set(run.runId, {
					runId: run.runId,
					projectId: run.projectId,
					sessionId: run.sessionId,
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
