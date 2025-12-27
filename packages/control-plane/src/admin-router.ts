import { randomUUID } from 'node:crypto';
import { BindingSchema } from '@lherron/protocol';
import type { Binding, ProjectConfig, RunStatus, SessionRecord } from '@lherron/shared';
import express from 'express';
import type { EventHub } from './event-hub.js';
import type { GatewayServer, GatewayConnection } from './gateway-server.js';
import type { Ledger } from './ledger.js';
import type { ProjectCodeStore } from './project-code-store.js';
import type { RunHistoryRepository } from './run-history-repository.js';
import type { ProjectRegistry } from './registry.js';
import type { RunManager } from './run-manager.js';
import type { SessionRepository } from './session-repository.js';
import type { SessionBackendRouter } from './session-backend-router.js';
import type { RuntimePatchStore } from './runtime-patch-store.js';
import { applyPromptPatches } from './prompt-patches.js';
import type { InjectionRegistry } from './injection-registry.js';
import type { ProjectCodeMaterializer } from './project-code-materializer.js';
import type { CatalogIntegrityChecker } from './catalog-integrity.js';

function tokenOk(req: express.Request, expected: string): boolean {
	const token = req.header('x-rex-token');
	return Boolean(token && token === expected);
}

export function createAdminRouter(deps: {
	registry: ProjectRegistry;
	runs: RunManager;
	runHistory?: RunHistoryRepository;
	ledger: Ledger;
	authToken: string;
	stateDir: string;
	gatewayServer: GatewayServer;
	sessionRepo: SessionRepository;
	eventHub: EventHub;
	getConnectedGateways: () => GatewayConnection[];
	projectCodeStore: ProjectCodeStore;
	sessionBackends: SessionBackendRouter;
	runtimePatches: RuntimePatchStore;
	injectionRegistry: InjectionRegistry;
	projectMaterializer: ProjectCodeMaterializer;
	integrityChecker: CatalogIntegrityChecker;
}): express.Router {
	const router = express.Router();

	router.get('/projects', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.registry.listProjects());
	});

	router.post('/projects', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId, rootDir, sessionBackend, permissionPolicy } = (req.body ??
			{}) as Partial<ProjectConfig> & {
			rootDir?: string;
		};
		if (!rootDir) return res.status(400).json({ error: 'rootDir required' });
		const project = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
		});
		return res.json(project);
	});

	router.delete('/projects/:projectId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const ok = deps.registry.removeProject(req.params.projectId);
		return res.status(ok ? 204 : 404).end();
	});

	// GET /projects/:projectId - Get single project
	router.get('/projects/:projectId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const project = deps.registry.getProject(req.params.projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });
		return res.json(project);
	});

	router.get('/projects/:projectId/integrity', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = await deps.integrityChecker.checkProject(req.params.projectId);
			return res.json(result);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to check integrity';
			return res.status(400).json({ error: message });
		}
	});

	// PATCH /projects/:projectId - Update project config
	router.patch('/projects/:projectId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId } = req.params;
		const existing = deps.registry.getProject(projectId);
		if (!existing) return res.status(404).json({ error: 'project not found' });

		const { rootDir, sessionBackend, permissionPolicy } = req.body as Partial<ProjectConfig>;
		try {
			const updated = deps.registry.updateProject(projectId, {
				...(rootDir ? { rootDir } : {}),
				...(sessionBackend ? { sessionBackend } : {}),
				...(permissionPolicy ? { permissionPolicy } : {}),
			});
			return res.json(updated);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to update project',
			});
		}
	});

	const handleProjectCodeError = (res: express.Response, error: unknown) => {
		const message = error instanceof Error ? error.message : 'Failed to update project code';
		const status = message.includes('not found') ? 404 : 400;
		return res.status(status).json({ error: message });
	};

	router.post('/projects/:projectId/code', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = await deps.projectCodeStore.create(req.params.projectId, req.body);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'create',
				codeId: result.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.get('/projects/:projectId/code', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			return res.json(deps.projectCodeStore.list(req.params.projectId));
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.get('/projects/:projectId/code/:codeId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const code = deps.projectCodeStore.get(req.params.projectId, req.params.codeId);
			if (!code) return res.status(404).json({ error: 'code not found' });
			return res.json(code);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.put('/projects/:projectId/code/:codeId', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = await deps.projectCodeStore.update(
				req.params.projectId,
				req.params.codeId,
				req.body,
			);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'update',
				codeId: result.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.delete('/projects/:projectId/code/:codeId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = deps.projectCodeStore.delete(req.params.projectId, req.params.codeId);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'delete',
				codeId: req.params.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.post('/projects/:projectId/code/:codeId/enable', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = deps.projectCodeStore.setEnabled(
				req.params.projectId,
				req.params.codeId,
				true,
			);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'enable',
				codeId: req.params.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.post('/projects/:projectId/code/:codeId/disable', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = deps.projectCodeStore.setEnabled(
				req.params.projectId,
				req.params.codeId,
				false,
			);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'disable',
				codeId: req.params.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.post('/projects/:projectId/materialize', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const manifest = await deps.projectMaterializer.materialize(req.params.projectId, {
				outputDir: req.body?.outputDir,
			});
			return res.json({ manifest });
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to materialize project',
			});
		}
	});

	router.post('/projects/:projectId/dematerialize', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = await deps.projectMaterializer.dematerialize(req.params.projectId, {
				inputDir: req.body?.inputDir,
				deleteMissing: req.body?.deleteMissing,
				actor: req.body?.actor,
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to dematerialize project',
			});
		}
	});

	router.get('/bindings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.registry.listBindings());
	});

	router.post('/bindings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { binding } = (req.body ?? {}) as { binding?: Partial<Binding> };
		const withDefaults = {
			bindingId: randomUUID(),
			createdAt: Date.now(),
			...binding,
		};
		const parsed = BindingSchema.parse(withDefaults);
		const stored = deps.registry.upsertBinding(parsed);
		return res.json(stored);
	});

	router.delete('/bindings/:bindingId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const ok = deps.registry.removeBinding(req.params.bindingId);
		return res.status(ok ? 204 : 404).end();
	});

	router.get('/sessions', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId } = req.query as { projectId?: string };
		const sessions = projectId
			? deps.sessionRepo.listSessionsForProject(projectId)
			: deps.sessionRepo.listSessions();
		return res.json(sessions);
	});

	// GET /sessions/:sessionId - Get single session
	router.get('/sessions/:sessionId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		return res.json(session);
	});

	// POST /sessions/:sessionId/prompt/preview - Preview prompt context
	router.post('/sessions/:sessionId/prompt/preview', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const project = deps.registry.getProject(session.projectId);
		if (!project) return res.status(404).json({ error: 'project not found' });

		try {
			await deps.sessionBackends.ensureStarted(project, session);
			const backend = deps.sessionBackends.getBackendForProjectId(session.projectId);
			if (!('previewPrompt' in backend)) {
				return res.status(400).json({ error: 'prompt preview not supported for backend' });
			}
			const userPrompt = typeof req.body?.userPrompt === 'string' ? req.body.userPrompt : undefined;
			const preview = await (backend as { previewPrompt: Function }).previewPrompt(
				session.projectId,
				session.sessionId,
				userPrompt,
			);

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
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });

		try {
			const patch = req.body;
			const stored = deps.runtimePatches.addPatch(session.sessionId, patch);
			const target = stored.target ?? 'composedPrompt';

			let promptBefore = '';
			let promptAfter = '';
			let tokenDelta = 0;

			const project = deps.registry.getProject(session.projectId);
			if (project) {
				await deps.sessionBackends.ensureStarted(project, session);
				const backend = deps.sessionBackends.getBackendForProjectId(session.projectId);
				if ('previewPrompt' in backend) {
					const userPrompt = typeof req.body?.userPrompt === 'string' ? req.body.userPrompt : undefined;
					const preview = await (backend as { previewPrompt: Function }).previewPrompt(
						session.projectId,
						session.sessionId,
						userPrompt,
					);
					const baseText =
						target === 'userPrompt' ? preview.userPrompt ?? '' : preview.composedPrompt;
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
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		return res.json(deps.runtimePatches.listPatches(session.sessionId));
	});

	router.delete('/sessions/:sessionId/prompt/patches/:patchId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const ok = deps.runtimePatches.deletePatch(session.sessionId, req.params.patchId);
		return res.status(ok ? 204 : 404).end();
	});

	router.post('/sessions/:sessionId/inject/skill', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		try {
			const result = deps.injectionRegistry.create(session.sessionId, {
				...req.body,
				kind: 'skill',
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create skill injection',
			});
		}
	});

	router.post('/sessions/:sessionId/inject/hook', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		try {
			const result = deps.injectionRegistry.create(session.sessionId, {
				...req.body,
				kind: 'hook',
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create hook injection',
			});
		}
	});

	router.post('/sessions/:sessionId/inject/tool', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		try {
			const result = deps.injectionRegistry.create(session.sessionId, {
				...req.body,
				kind: 'tool',
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create tool injection',
			});
		}
	});

	router.get('/sessions/:sessionId/injections', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		return res.json(deps.injectionRegistry.list(session.sessionId));
	});

	router.get('/sessions/:sessionId/injections/:injectionId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const injection = deps.injectionRegistry.get(session.sessionId, req.params.injectionId);
		if (!injection) return res.status(404).json({ error: 'injection not found' });
		return res.json(injection);
	});

	router.delete('/sessions/:sessionId/injections/:injectionId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });
		const ok = deps.injectionRegistry.remove(session.sessionId, req.params.injectionId);
		return res.status(ok ? 204 : 404).end();
	});

	// GET /sessions/:sessionId/runs - Get runs for a session
	router.get('/sessions/:sessionId/runs', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });

		const sessionId = req.params.sessionId;

		// Collect runs from live manager + persisted history
		const runMap = new Map<string, {
			runId: string;
			projectId: string;
			sessionId?: string;
			status: string;
			createdAt: number;
			completedAt?: number;
			inputPreview?: string;
		}>();

		// Get live runs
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

		// Get historical runs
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

		// Sort by createdAt descending
		const sessionRuns = [...runMap.values()].sort((a, b) => b.createdAt - a.createdAt);

		return res.json({ runs: sessionRuns });
	});

	// GET /sessions/:sessionId/events - Get historical events for a session
	router.get('/sessions/:sessionId/events', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });

		// Get events from ledger filtered by session
		const allEvents = deps.ledger.tail(500);
		const sessionEvents = allEvents.filter(
			(e) => e.projectId === session.projectId && (e as { sessionId?: string }).sessionId === req.params.sessionId,
		);

		return res.json({ events: sessionEvents });
	});

	// GET /sessions/:sessionId/events/stream - SSE stream for session events
	router.get('/sessions/:sessionId/events/stream', (req, res) => {
		// Check token from query param (EventSource doesn't support headers)
		const token = req.query.token as string | undefined;
		if (token !== deps.authToken && !tokenOk(req, deps.authToken)) {
			return res.status(401).json({ error: 'unauthorized' });
		}

		const session = deps.sessionRepo.getSession(req.params.sessionId);
		if (!session) return res.status(404).json({ error: 'session not found' });

		// Set up SSE headers
		res.setHeader('Content-Type', 'text/event-stream');
		res.setHeader('Cache-Control', 'no-cache');
		res.setHeader('Connection', 'keep-alive');
		res.setHeader('X-Accel-Buffering', 'no');
		res.flushHeaders();

		// Send initial connection event
		res.write(`event: connected\ndata: ${JSON.stringify({ sessionId: req.params.sessionId })}\n\n`);

		// Create a unique subscription ID for this SSE client
		const subscriptionId = `sse-${randomUUID()}`;

		// Subscribe to EventHub for session-specific events
		const projectId = session.projectId;
		const streamId = req.params.sessionId;

		// Use the EventHub to subscribe (creates a virtual gateway for SSE)
		deps.eventHub.subscribe(subscriptionId, {
			projectId,
			mode: 'watch',
			streamId,
			wantSnapshot: true,
		});

		// Set up periodic keepalive
		const keepaliveInterval = setInterval(() => {
			res.write(`: keepalive\n\n`);
		}, 30000);

		// Clean up on client disconnect
		req.on('close', () => {
			clearInterval(keepaliveInterval);
			deps.eventHub.unsubscribe(subscriptionId, projectId);
		});
	});

	// GET /gateways - List connected gateways
	router.get('/gateways', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const gateways = deps.getConnectedGateways().map((conn) => ({
			gatewayId: conn.gatewayId,
			kind: conn.kind,
			status: 'online' as const,
			capabilities: [],
			lastSeen: new Date().toISOString(),
		}));
		return res.json({ gateways });
	});

	// GET /runs - List runs with optional filters
	router.get('/runs', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });

		const { status, projectId, sessionId, limit } = req.query as {
			status?: string;
			projectId?: string;
			sessionId?: string;
			limit?: string;
		};

		// Collect runs from live manager + persisted history (if available)
		const runMap = new Map<string, {
			runId: string;
			projectId: string;
			sessionId?: string;
			status: string;
			createdAt: number;
			completedAt?: number;
			inputPreview?: string;
		}>();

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

		// Filter by status (history list already filtered, but live list isn't)
		if (status) {
			allRuns = allRuns.filter((r) => r.status === status);
		}

		// Filter by sessionId (history list already filtered, but live list isn't)
		if (sessionId) {
			allRuns = allRuns.filter((r) => r.sessionId === sessionId);
		}

		// Sort by createdAt descending
		allRuns.sort((a, b) => b.createdAt - a.createdAt);

		// Apply limit
		if (limit) {
			const limitNum = parseInt(limit, 10);
			if (!isNaN(limitNum) && limitNum > 0) {
				allRuns = allRuns.slice(0, limitNum);
			}
		}

		return res.json({ runs: allRuns });
	});

	// GET /runs/:runId - Get single run
	router.get('/runs/:runId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const runDetail = deps.runs.getRunDetail(req.params.runId) ?? deps.runHistory?.getRunDetail(req.params.runId);
		if (!runDetail) return res.status(404).json({ error: 'run not found' });

		return res.json(runDetail);
	});

	// POST /runs/:runId/cancel - Cancel a run
	router.post('/runs/:runId/cancel', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const run = deps.runs.getRun(req.params.runId);
		if (!run) return res.status(404).json({ error: 'run not found' });

		// Only allow cancelling queued or running runs
		if (run.status !== 'queued' && run.status !== 'running') {
			return res.status(400).json({ error: `Cannot cancel run with status: ${run.status}` });
		}

		// Update run status to cancelled
		deps.runs.setStatus(run.projectId, run.runId, 'cancelled');

		return res.json({ ok: true, runId: run.runId, status: 'cancelled' });
	});

	router.get('/status', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const projects = deps.registry.listProjects().map((p) => ({
			projectId: p.projectId,
			rootDir: p.rootDir,
			activeRun: deps.runs.getActiveRun(p.projectId) ?? null,
		}));
		return res.json({ serverTime: Date.now(), projects });
	});

	router.post('/send', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { gatewayId, channelId, threadId, content } = req.body as {
			gatewayId?: string;
			channelId?: string;
			threadId?: string;
			content?: string;
		};
		if (!gatewayId) return res.status(400).json({ error: 'gatewayId required' });
		if (!channelId) return res.status(400).json({ error: 'channelId required' });
		if (!content) return res.status(400).json({ error: 'content required' });

		const sent = deps.gatewayServer.sendMessage(gatewayId, channelId, content, threadId);
		if (!sent) {
			return res.status(404).json({ error: 'gateway not connected' });
		}
		return res.json({ ok: true });
	});

	return router;
}
