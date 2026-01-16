import type { Router } from 'express';
import { applyPromptPatches } from '../prompt-patches.js';
import { handleSessionEventsStream } from '../session-events-sse.js';
import {
	type AdminRouterDeps,
	HookInjectionSchema,
	SkillInjectionSchema,
	ToolInjectionSchema,
	handleValidationError,
} from './shared.js';

export function registerAdminSessionRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/sessions', (req, res) => {
		const { projectId } = req.query as { projectId?: string };
		const sessions = projectId
			? deps.sessionRepo.listSessionsForProject(projectId)
			: deps.sessionRepo.listSessions();
		return res.json(sessions);
	});

	router.get('/sessions/:sessionId', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		return res.json(session);
	});

	router.post('/sessions/:sessionId/prompt/preview', async (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const space = deps.registry.getProject(session.projectId);
		if (!space) return res.status(404).json({ error: 'space not found' });

		try {
			await deps.sessionBackends.ensureStarted(space, session);
			const backend = deps.sessionBackends.getBackendForKind(session.backendKind);
			const previewPrompt = (backend as { previewPrompt?: Function }).previewPrompt;
			const supportsPreview =
				space.sessionBackend?.kind === 'asp' && space.sessionBackend.harness === 'pi-sdk';
			if (!supportsPreview || typeof previewPrompt !== 'function') {
				return res.status(400).json({ error: 'prompt preview not supported for backend' });
			}
			const userPrompt = typeof req.body?.userPrompt === 'string' ? req.body.userPrompt : undefined;
			const preview = await previewPrompt(session.projectId, session.sessionId, userPrompt);

			const sessionPatches = deps.runtimePatches.getSessionPatches(session.sessionId);
			const composedPatches = sessionPatches.filter(
				(patch) => (patch.target ?? 'composedPrompt') === 'composedPrompt',
			);
			const userPatches = sessionPatches.filter(
				(patch) => (patch.target ?? 'composedPrompt') === 'userPrompt',
			);

			if (composedPatches.length > 0) {
				const applied = applyPromptPatches(preview.composedPrompt, composedPatches);
				preview.composedPrompt = applied.after;
				preview.requestMessages = [
					{ role: 'system', content: preview.composedPrompt },
					{ role: 'user', content: preview.userPrompt ?? '' },
				];
			}

			if (userPatches.length > 0 && preview.userPrompt) {
				const applied = applyPromptPatches(preview.userPrompt, userPatches);
				preview.userPrompt = applied.after;
				preview.requestMessages = [
					{ role: 'system', content: preview.composedPrompt },
					{ role: 'user', content: preview.userPrompt ?? '' },
				];
			}

			const injections = deps.injectionRegistry.list(session.sessionId);
			preview.injections = {
				skills: injections
					.filter((entry) => entry.kind === 'skill')
					.map((entry) => ({
						injectionId: entry.injectionId,
						name: entry.name,
						description: entry.description,
						contentHash: entry.contentHash,
						filePath: '',
						scope: entry.scope,
						expiresAt: entry.expiresAt,
						actor: entry.actor,
					})),
				hooks: injections
					.filter((entry) => entry.kind === 'hook')
					.map((entry) => ({
						injectionId: entry.injectionId,
						name: entry.name,
						events: entry.events,
						contentHash: entry.contentHash,
						scope: entry.scope,
						expiresAt: entry.expiresAt,
						actor: entry.actor,
					})),
				tools: injections
					.filter((entry) => entry.kind === 'tool')
					.map((entry) => ({
						injectionId: entry.injectionId,
						name: entry.name,
						description: entry.description,
						schema: entry.schema,
						contentHash: entry.contentHash,
						scope: entry.scope,
						expiresAt: entry.expiresAt,
						actor: entry.actor,
					})),
			};

			return res.json(preview);
		} catch (error) {
			return res.status(500).json({
				error: error instanceof Error ? error.message : 'Failed to preview prompt',
			});
		}
	});

	router.post('/sessions/:sessionId/prompt/patch', async (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });

		try {
			const patch = req.body;
			const stored = deps.runtimePatches.addPatch(session.sessionId, patch);
			const target = stored.target ?? 'composedPrompt';

			let promptBefore = '';
			let promptAfter = '';
			let tokenDelta = 0;

			const space = deps.registry.getProject(session.projectId);
			if (space) {
				await deps.sessionBackends.ensureStarted(space, session);
				const backend = deps.sessionBackends.getBackendForKind(session.backendKind);
				const previewPrompt = (backend as { previewPrompt?: Function }).previewPrompt;
				const supportsPreview =
					space.sessionBackend?.kind === 'asp' && space.sessionBackend.harness === 'pi-sdk';
				if (supportsPreview && typeof previewPrompt === 'function') {
					const userPrompt =
						typeof req.body?.userPrompt === 'string' ? req.body.userPrompt : undefined;
					const preview = await previewPrompt(session.projectId, session.sessionId, userPrompt);
					const baseText =
						target === 'userPrompt' ? (preview.userPrompt ?? '') : preview.composedPrompt;
					const applied = applyPromptPatches(baseText, [patch]);
					promptBefore = applied.before;
					promptAfter = applied.after;
					tokenDelta = applied.tokenDelta;
				}
			}

			return res.json({
				success: true,
				target,
				promptBefore,
				promptAfter,
				tokenDelta,
				patchId: stored.patchId,
			});
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to apply patch',
			});
		}
	});

	router.get('/sessions/:sessionId/prompt/patches', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		return res.json(deps.runtimePatches.listPatches(session.sessionId));
	});

	router.delete('/sessions/:sessionId/prompt/patches/:patchId', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const ok = deps.runtimePatches.deletePatch(session.sessionId, req.params.patchId);
		return res.status(ok ? 204 : 404).end();
	});

	router.post('/sessions/:sessionId/inject/skill', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const parseResult = SkillInjectionSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		try {
			const data = parseResult.data;
			const result = deps.injectionRegistry.create(session.sessionId, {
				kind: 'skill',
				name: data.name,
				description: data.description,
				markdown: data.markdown,
				scope: data.scope,
				reason: data.reason,
				actor: data.actor,
				ttl: data.ttl,
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create skill injection',
			});
		}
	});

	router.post('/sessions/:sessionId/inject/hook', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const parseResult = HookInjectionSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		try {
			const data = parseResult.data;
			const result = deps.injectionRegistry.create(session.sessionId, {
				kind: 'hook',
				name: data.name,
				events: data.events,
				typescript: data.typescript,
				scope: data.scope,
				reason: data.reason,
				actor: data.actor,
				ttl: data.ttl,
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create hook injection',
			});
		}
	});

	router.post('/sessions/:sessionId/inject/tool', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const parseResult = ToolInjectionSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		try {
			const data = parseResult.data;
			const result = deps.injectionRegistry.create(session.sessionId, {
				kind: 'tool',
				name: data.name,
				description: data.description,
				schema: data.schema,
				typescript: data.typescript,
				scope: data.scope,
				reason: data.reason,
				actor: data.actor,
				ttl: data.ttl,
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create tool injection',
			});
		}
	});

	router.get('/sessions/:sessionId/injections', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		return res.json(deps.injectionRegistry.list(session.sessionId));
	});

	router.get('/sessions/:sessionId/injections/:injectionId', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const injection = deps.injectionRegistry.get(session.sessionId, req.params.injectionId);
		if (!injection) return res.status(404).json({ error: 'injection not found' });
		return res.json(injection);
	});

	router.delete('/sessions/:sessionId/injections/:injectionId', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const ok = deps.injectionRegistry.remove(session.sessionId, req.params.injectionId);
		return res.status(ok ? 204 : 404).end();
	});

	router.get('/sessions/:sessionId/runs', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });

		const sessionId = req.params.sessionId;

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

		const runSummaries = deps.runs.getRunSummaries(session.projectId);
		for (const run of runSummaries) {
			if (run.sessionId === sessionId) {
				runMap.set(run.runId, {
					runId: run.runId,
					projectId: session.projectId,
					sessionId: run.sessionId,
					status: run.status,
					createdAt: run.createdAt,
					completedAt: run.completedAt,
					inputPreview: run.inputPreview ?? '',
				});
			}
		}

		if (deps.runHistory) {
			const historyRuns = deps.runHistory.listIndexEntries({ sessionId });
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

		const sessionRuns = [...runMap.values()].sort((a, b) => b.createdAt - a.createdAt);

		return res.json({ runs: sessionRuns });
	});

	router.get('/sessions/:sessionId/events', (req, res) => {
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });

		const allEvents = deps.ledger.tail(500);
		const sessionEvents = allEvents.filter(
			(e) =>
				e.projectId === session.projectId &&
				(e as { sessionId?: string }).sessionId === req.params.sessionId,
		);

		return res.json({ events: sessionEvents });
	});

	router.get('/sessions/:sessionId/events/stream', (req, res) => {
		handleSessionEventsStream(req, res, {
			authToken: deps.authToken,
			eventHub: deps.eventHub,
			sessionRepo: deps.sessionRepo,
		});
	});
}
