import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
	type Binding,
	BindingSchema,
	type ProjectConfig,
	type RunStatus,
	type SessionBackendKind,
	type SessionRecord,
	createLogger,
} from '@lherron/shared';
import express from 'express';
import { type ZodError, z } from 'zod';

const log = createLogger({ component: 'control-plane' });

const withSpaceId = <T extends { projectId: string }>(item: T) => ({
	...item,
	spaceId: item.projectId,
});

const normalizeSpaceBody = (body: Record<string, unknown>) => {
	const projectId = (body.projectId as string | undefined) ?? (body.spaceId as string | undefined);
	return projectId ? { ...body, projectId } : body;
};

// ============================================================================
// Request Body Schemas
// ============================================================================

// Use passthrough() to allow additional fields that TypeScript will validate
const SessionBackendConfigSchema = z
	.object({
		kind: z.enum(['mock', 'pi', 'agent-sdk', 'agent-sdk-session', 'playback']),
	})
	.passthrough()
	.optional();

const PermissionPolicySchema = z
	.object({
		mode: z.enum(['ask', 'auto-allow', 'acceptlist']).optional(),
	})
	.passthrough()
	.optional();

const PersonaSchema = z.object({
	id: z.string(),
	displayName: z.string(),
	avatarUrl: z.string().optional(),
});

const PersonaConfigSchema = z
	.object({
		master: PersonaSchema.optional(),
		blaster: PersonaSchema.optional(),
	})
	.optional();

const MasterConfigSchema = z
	.object({
		model: z.string().optional(),
		provider: z.string().optional(),
		maxTokens: z.number().optional(),
		systemPrompt: z.string().optional(),
	})
	.optional();

const SidecarConfigSchema = z
	.object({
		enabled: z.boolean(),
		mode: z.enum(['rules', 'llm', 'hybrid']),
		triageModel: z.string().optional(),
		alwaysHandlePatterns: z.array(z.string()).optional(),
		neverHandlePatterns: z.array(z.string()).optional(),
		master: MasterConfigSchema.optional(),
	})
	.optional();

const AspTargetSchema = z
	.object({
		projectPath: z.string(),
		target: z.string(),
	})
	.optional();

const CreateSpaceSchema = z.object({
	projectId: z.string().optional(),
	rootDir: z.string({ required_error: 'rootDir is required' }),
	sessionBackend: SessionBackendConfigSchema,
	permissionPolicy: PermissionPolicySchema,
	agentSpaces: z.array(z.string()).optional(),
	aspTarget: AspTargetSchema,
	personas: PersonaConfigSchema,
	sidecar: SidecarConfigSchema,
	// WRKQ workspace fields
	wrkqDbPath: z.string().optional(),
	wrkqEnabled: z.boolean().optional(),
	wrkqDisplayName: z.string().optional(),
});

const UpdateSpaceSchema = z.object({
	rootDir: z.string().optional(),
	sessionBackend: SessionBackendConfigSchema,
	permissionPolicy: PermissionPolicySchema,
	agentSpaces: z.array(z.string()).optional(),
	aspTarget: AspTargetSchema,
	personas: PersonaConfigSchema,
	sidecar: SidecarConfigSchema,
	// WRKQ workspace fields
	wrkqDbPath: z.string().optional(),
	wrkqEnabled: z.boolean().optional(),
	wrkqDisplayName: z.string().optional(),
});

const CreateBindingSchema = z.object({
	binding: z
		.object({
			bindingId: z.string().optional(),
			gatewayId: z.string(),
			projectId: z.string().optional(),
			spaceId: z.string().optional(),
			conversation: z
				.object({
					kind: z.string(),
				})
				.passthrough(),
		})
		.passthrough()
		.refine((binding) => Boolean(binding.projectId || binding.spaceId), {
			message: 'projectId or spaceId is required',
			path: ['projectId'],
		}),
});

const MaterializeSchema = z.object({
	outputDir: z.string().optional(),
});

const DematerializeSchema = z.object({
	inputDir: z.string().optional(),
	deleteMissing: z.boolean().optional(),
	actor: z.string().optional(),
});

const SendMessageSchema = z.object({
	gatewayId: z.string({ required_error: 'gatewayId required' }),
	channelId: z.string({ required_error: 'channelId required' }),
	threadId: z.string().optional(),
	content: z.string({ required_error: 'content required' }),
});

const RunAttachmentSchema = z.object({
	kind: z.enum(['url', 'file']),
	url: z.string().optional(),
	filename: z.string().optional(),
	contentType: z.string().optional(),
	sizeBytes: z.number().int().nonnegative().optional(),
	sha256: z.string().optional(),
});

const PostRunSchema = z.object({
	projectId: z.string().optional(),
	spaceId: z.string().optional(),
	prompt: z.string({ required_error: 'prompt required' }),
	mode: z.enum(['detached']).optional(),
	session: z
		.object({
			policy: z.enum(['new', 'resume']).optional(),
			sessionId: z.string().optional(),
			backendKind: z.string().optional(),
			model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5']).optional(),
			name: z.string().optional(),
		})
		.optional(),
	maxTurns: z.number().int().positive().optional(),
	metadata: z.record(z.string()).optional(),
	attachments: z.array(RunAttachmentSchema).optional(),
});

// Injection schemas - validate required fields, passthrough extras for TypeScript validation
const SkillInjectionSchema = z.object({
	name: z.string(),
	description: z.string(),
	markdown: z.string(),
	scope: z.enum(['session', 'run']),
	reason: z.string(),
	actor: z.string(),
	ttl: z.number().optional(),
});

const HookInjectionSchema = z.object({
	name: z.string(),
	events: z.array(z.string()),
	typescript: z.string(),
	scope: z.enum(['session', 'run']),
	reason: z.string(),
	actor: z.string(),
	ttl: z.number().optional(),
});

const ToolInjectionSchema = z.object({
	name: z.string(),
	description: z.string(),
	schema: z.record(z.unknown()),
	typescript: z.string(),
	scope: z.enum(['session', 'run']),
	reason: z.string(),
	actor: z.string(),
	ttl: z.number().optional(),
});

// Helper to handle Zod validation errors
function handleValidationError(res: express.Response, error: ZodError): express.Response {
	return res.status(400).json({
		error: 'Validation error',
		details: error.errors.map((e) => ({
			path: e.path.join('.'),
			message: e.message,
		})),
	});
}
import type { CatalogIntegrityChecker } from './catalog-integrity.js';
import { resolveStorageRoot } from './db/index.js';
import type { EventHub } from './event-hub.js';
import type { GatewayConnection, GatewayServer } from './gateway-server.js';
import type { InjectionRegistry } from './injection-registry.js';
import type { Ledger } from './ledger.js';
import type { ProjectCodeMaterializer } from './project-code-materializer.js';
import type { ProjectCodeStore } from './project-code-store.js';
import { applyPromptPatches } from './prompt-patches.js';
import type { IRecordingsRepository } from './recordings/types.js';
import type {
	IMediaRepository,
	IProjectRepository,
	IRunHistoryRepository,
	ISessionOutputsRepository,
	ISessionRepository,
} from './repository-interfaces.js';
import type { RunManager } from './run-manager.js';
import type { RuntimePatchStore } from './runtime-patch-store.js';
import type { WrkqIndexService } from './services/wrkq-index.js';
import { getCanonicalWrkqDbPath } from './services/wrkq-utils.js';
import type { SessionBackendRouter } from './session-backend-router.js';
import { handleSessionEventsStream } from './session-events-sse.js';

function tokenOk(req: express.Request, expected: string): boolean {
	const token = req.header('x-cp-token');
	return Boolean(token && token === expected);
}

export function createAdminRouter(deps: {
	registry: IProjectRepository;
	runs: RunManager;
	runHistory?: IRunHistoryRepository;
	recordingsRepo?: IRecordingsRepository;
	sessionOutputsRepo?: ISessionOutputsRepository;
	mediaRepo?: IMediaRepository;
	ledger: Ledger;
	authToken: string;
	stateDir: string;
	gatewayServer: GatewayServer;
	sessionRepo: ISessionRepository;
	eventHub: EventHub;
	getConnectedGateways: () => GatewayConnection[];
	projectCodeStore: ProjectCodeStore;
	sessionBackends: SessionBackendRouter;
	runtimePatches: RuntimePatchStore;
	injectionRegistry: InjectionRegistry;
	projectMaterializer: ProjectCodeMaterializer;
	integrityChecker: CatalogIntegrityChecker;
	wrkqIndex?: WrkqIndexService;
}): express.Router {
	const router = express.Router();

	router.get('/projects', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.registry.listProjects().map(withSpaceId));
	});

	// GET /projects/wrkq - List WRKQ-enabled projects in webwrkq-compatible format
	router.get('/projects/wrkq', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const canonicalDbPath = getCanonicalWrkqDbPath();
		const wrkqProjects = deps.registry
			.listProjects()
			.filter((p) => p.wrkqEnabled !== false && (canonicalDbPath || p.wrkqDbPath));
		const workspaces = wrkqProjects.map((p) => ({
			id: p.projectId,
			name: p.wrkqDisplayName || p.projectId,
			root: p.rootDir,
			dbPath: canonicalDbPath ?? p.wrkqDbPath ?? '',
			enabled: p.wrkqEnabled ?? true,
		}));
		return res.json({ workspaces });
	});

	router.post('/projects', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const parseResult = CreateSpaceSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const {
			projectId,
			rootDir,
			agentSpaces,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;
		// Pass through sessionBackend and permissionPolicy with full types from req.body
		const space = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend: req.body?.sessionBackend,
			permissionPolicy: req.body?.permissionPolicy,
			agentSpaces,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		});
		if (deps.wrkqIndex && projectId) {
			try {
				await deps.wrkqIndex.upsertProject(projectId);
			} catch (err) {
				console.warn(`[WrkqIndex] Failed to index project ${projectId}:`, err);
			}
		}
		return res.json(withSpaceId(space));
	});

	router.delete('/projects/:projectId', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const ok = deps.registry.removeProject(req.params.projectId);
		if (ok && deps.wrkqIndex) {
			deps.wrkqIndex.removeProject(req.params.projectId);
		}
		return res.status(ok ? 204 : 404).end();
	});

	// GET /projects/:projectId - Get single space
	router.get('/projects/:projectId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const space = deps.registry.getProject(req.params.projectId);
		if (!space) return res.status(404).json({ error: 'space not found' });
		return res.json(withSpaceId(space));
	});

	// Legacy alias: /spaces -> /projects
	router.get('/spaces', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.registry.listProjects().map(withSpaceId));
	});

	router.post('/spaces', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const body = normalizeSpaceBody(req.body ?? {});
		const parseResult = CreateSpaceSchema.safeParse(body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const {
			projectId,
			rootDir,
			agentSpaces,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;
		const sessionBackend = (body as { sessionBackend?: ProjectConfig['sessionBackend'] })
			.sessionBackend;
		const permissionPolicy = (body as { permissionPolicy?: ProjectConfig['permissionPolicy'] })
			.permissionPolicy;
		const space = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
			agentSpaces,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		});
		if (deps.wrkqIndex && projectId) {
			try {
				await deps.wrkqIndex.upsertProject(projectId);
			} catch (err) {
				console.warn(`[WrkqIndex] Failed to index project ${projectId}:`, err);
			}
		}
		return res.json(withSpaceId(space));
	});

	router.get('/spaces/:spaceId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const space = deps.registry.getProject(req.params.spaceId);
		if (!space) return res.status(404).json({ error: 'space not found' });
		return res.json(withSpaceId(space));
	});

	router.patch('/spaces/:spaceId', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { spaceId } = req.params;
		const existing = deps.registry.getProject(spaceId);
		if (!existing) return res.status(404).json({ error: 'space not found' });

		const parseResult = UpdateSpaceSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const { rootDir, agentSpaces, personas, sidecar, wrkqDbPath, wrkqEnabled, wrkqDisplayName } =
			parseResult.data;
		try {
			const updated = deps.registry.updateProject(spaceId, {
				...(rootDir ? { rootDir } : {}),
				...(req.body?.sessionBackend ? { sessionBackend: req.body.sessionBackend } : {}),
				...(req.body?.permissionPolicy ? { permissionPolicy: req.body.permissionPolicy } : {}),
				...(agentSpaces ? { agentSpaces } : {}),
				...(personas ? { personas } : {}),
				...(sidecar ? { sidecar } : {}),
				...(wrkqDbPath !== undefined ? { wrkqDbPath } : {}),
				...(wrkqEnabled !== undefined ? { wrkqEnabled } : {}),
				...(wrkqDisplayName !== undefined ? { wrkqDisplayName } : {}),
			});
			if (deps.wrkqIndex) {
				try {
					await deps.wrkqIndex.upsertProject(spaceId);
				} catch (err) {
					console.warn(`[WrkqIndex] Failed to index project ${spaceId}:`, err);
				}
			}
			return res.json(withSpaceId(updated));
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to update space',
			});
		}
	});

	router.delete('/spaces/:spaceId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const ok = deps.registry.removeProject(req.params.spaceId);
		if (ok && deps.wrkqIndex) {
			deps.wrkqIndex.removeProject(req.params.spaceId);
		}
		return res.status(ok ? 204 : 404).end();
	});

	router.get('/projects/:projectId/integrity', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		try {
			const result = await deps.integrityChecker.checkSpace(req.params.projectId);
			return res.json(result);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to check integrity';
			return res.status(400).json({ error: message });
		}
	});

	// PATCH /projects/:projectId - Update space config
	router.patch('/projects/:projectId', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId } = req.params;
		const existing = deps.registry.getProject(projectId);
		if (!existing) return res.status(404).json({ error: 'space not found' });

		const parseResult = UpdateSpaceSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const { rootDir, agentSpaces, personas, sidecar, wrkqDbPath, wrkqEnabled, wrkqDisplayName } =
			parseResult.data;
		try {
			// Pass through sessionBackend and permissionPolicy with full types from req.body
			const updated = deps.registry.updateProject(projectId, {
				...(rootDir ? { rootDir } : {}),
				...(req.body?.sessionBackend ? { sessionBackend: req.body.sessionBackend } : {}),
				...(req.body?.permissionPolicy ? { permissionPolicy: req.body.permissionPolicy } : {}),
				...(agentSpaces ? { agentSpaces } : {}),
				...(personas ? { personas } : {}),
				...(sidecar ? { sidecar } : {}),
				...(wrkqDbPath !== undefined ? { wrkqDbPath } : {}),
				...(wrkqEnabled !== undefined ? { wrkqEnabled } : {}),
				...(wrkqDisplayName !== undefined ? { wrkqDisplayName } : {}),
			});
			if (deps.wrkqIndex) {
				try {
					await deps.wrkqIndex.upsertProject(projectId);
				} catch (err) {
					console.warn(`[WrkqIndex] Failed to index project ${projectId}:`, err);
				}
			}
			return res.json(withSpaceId(updated));
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to update space',
			});
		}
	});

	const handleProjectCodeError = (res: express.Response, error: unknown) => {
		const message = error instanceof Error ? error.message : 'Failed to update space code';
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
		const parseResult = MaterializeSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		try {
			const manifest = await deps.projectMaterializer.materialize(req.params.projectId, {
				outputDir: parseResult.data.outputDir,
			});
			return res.json({ manifest });
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to materialize space',
			});
		}
	});

	router.post('/projects/:projectId/dematerialize', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const parseResult = DematerializeSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		try {
			const result = await deps.projectMaterializer.dematerialize(req.params.projectId, {
				inputDir: parseResult.data.inputDir,
				deleteMissing: parseResult.data.deleteMissing,
				actor: parseResult.data.actor,
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to dematerialize space',
			});
		}
	});

	router.get('/bindings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.registry.listBindings().map(withSpaceId));
	});

	router.post('/bindings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const bodyResult = CreateBindingSchema.safeParse(req.body);
		if (!bodyResult.success) {
			return handleValidationError(res, bodyResult.error);
		}
		const { binding } = bodyResult.data;
		const normalized = normalizeSpaceBody(binding as Record<string, unknown>);
		const withDefaults = {
			bindingId: binding.bindingId ?? randomUUID(),
			createdAt: binding.createdAt ?? Date.now(),
			...normalized,
		};
		const parseResult = BindingSchema.safeParse(withDefaults);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const stored = deps.registry.upsertBinding(parseResult.data);
		return res.json(withSpaceId(stored));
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
		const space = deps.registry.getProject(session.projectId);
		if (!space) return res.status(404).json({ error: 'space not found' });

		try {
			await deps.sessionBackends.ensureStarted(space, session);
			const backend = deps.sessionBackends.getBackendForKind(session.backendKind);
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

			const space = deps.registry.getProject(session.projectId);
			if (space) {
				await deps.sessionBackends.ensureStarted(space, session);
				const backend = deps.sessionBackends.getBackendForKind(session.backendKind);
				if ('previewPrompt' in backend) {
					const userPrompt =
						typeof req.body?.userPrompt === 'string' ? req.body.userPrompt : undefined;
					const preview = await (backend as { previewPrompt: Function }).previewPrompt(
						session.projectId,
						session.sessionId,
						userPrompt,
					);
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
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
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
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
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
			(e) =>
				e.projectId === session.projectId &&
				(e as { sessionId?: string }).sessionId === req.params.sessionId,
		);

		return res.json({ events: sessionEvents });
	});

	// GET /sessions/:sessionId/events/stream - SSE stream for session events
	router.get('/sessions/:sessionId/events/stream', (req, res) => {
		handleSessionEventsStream(req, res, {
			authToken: deps.authToken,
			eventHub: deps.eventHub,
			sessionRepo: deps.sessionRepo,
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

	// POST /runs - Create a detached/batch run
	router.post('/runs', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });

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
			const limitNum = Number.parseInt(limit, 10);
			if (!Number.isNaN(limitNum) && limitNum > 0) {
				allRuns = allRuns.slice(0, limitNum);
			}
		}

		return res.json({ runs: allRuns });
	});

	// GET /runs/:runId - Get single run
	router.get('/runs/:runId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const runDetail =
			deps.runs.getRunDetail(req.params.runId) ?? deps.runHistory?.getRunDetail(req.params.runId);
		if (!runDetail) return res.status(404).json({ error: 'run not found' });

		return res.json(runDetail);
	});

	// GET /runs/:runId/wait - Wait for run to complete
	router.get('/runs/:runId/wait', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });

		const { runId } = req.params;
		const timeoutMsParam = req.query.timeoutMs as string | undefined;

		// Parse and validate timeoutMs
		const DEFAULT_TIMEOUT_MS = 30000;
		const MAX_TIMEOUT_MS = 300000; // 5 minutes
		let timeoutMs = DEFAULT_TIMEOUT_MS;
		if (timeoutMsParam !== undefined) {
			const parsed = Number.parseInt(timeoutMsParam, 10);
			if (Number.isNaN(parsed) || parsed <= 0) {
				return res.status(400).json({ error: 'timeoutMs must be a positive integer' });
			}
			timeoutMs = Math.min(parsed, MAX_TIMEOUT_MS);
		}

		// Check if run exists
		const runDetail = deps.runs.getRunDetail(runId) ?? deps.runHistory?.getRunDetail(runId);
		if (!runDetail) {
			return res.status(404).json({ error: 'run not found' });
		}

		// Terminal states - return immediately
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
				// Look up sdkSessionId from session if available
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

		// Run is still active - subscribe to events and wait
		let subscriptionId: string | undefined;
		let cleanedUp = false;

		const cleanup = () => {
			if (cleanedUp) return;
			cleanedUp = true;
			if (subscriptionId) {
				deps.eventHub.unsubscribe(subscriptionId);
			}
		};

		// Handle client disconnect
		req.on('close', cleanup);

		try {
			const result = await new Promise<{
				status: 'completed' | 'failed' | 'cancelled' | 'timeout';
				completedAt?: number;
				finalOutput?: string;
				sdkSessionId?: string;
				error?: { code: string; message: string };
			}>((resolve) => {
				// Set up timeout
				const timeoutHandle = setTimeout(() => {
					cleanup();
					resolve({ status: 'timeout' });
				}, timeoutMs);

				// Subscribe to events for this run
				const { subscriptionId: subId } = deps.eventHub.subscribeExternal(
					{
						projectId: runDetail.projectId,
						mode: 'attach',
						runId,
						wantSnapshot: false,
					},
					(payload) => {
						const event = payload.event;
						// Check for terminal events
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
		const projects = deps.registry.listProjects().map((project) => ({
			projectId: project.projectId,
			rootDir: project.rootDir,
			activeRun: deps.runs.getActiveRun(project.projectId) ?? null,
		}));
		return res.json({ serverTime: Date.now(), projects, spaces: projects.map(withSpaceId) });
	});

	router.post('/send', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const parseResult = SendMessageSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const { gatewayId, channelId, threadId, content } = parseResult.data;

		const sent = deps.gatewayServer.sendMessage(gatewayId, channelId, content, threadId);
		if (!sent) {
			return res.status(404).json({ error: 'gateway not connected' });
		}
		return res.json({ ok: true });
	});

	// GET /recordings - List all recordings
	router.get('/recordings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.recordingsRepo) {
			return res.status(503).json({ error: 'recordings not available' });
		}
		return res.json({ recordings: deps.recordingsRepo.list() });
	});

	// GET /recordings/:recordingId - Get recording metadata
	router.get('/recordings/:recordingId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.recordingsRepo) {
			return res.status(503).json({ error: 'recordings not available' });
		}
		const recording = deps.recordingsRepo.get(req.params.recordingId);
		if (!recording) return res.status(404).json({ error: 'recording not found' });
		return res.json(recording);
	});

	// GET /recordings/:recordingId/events - Stream JSONL events file for a recording
	// This endpoint validates the recording exists and streams the events file securely.
	// Security: Uses realpath() to ensure the file stays within the recordings directory.
	router.get('/recordings/:recordingId/events', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.recordingsRepo) {
			return res.status(503).json({ error: 'recordings not available' });
		}

		const { recordingId } = req.params;

		// Validate recording ID format (basic alphanumeric + dashes check)
		if (!/^[a-zA-Z0-9_-]+$/.test(recordingId)) {
			return res.status(400).json({ error: 'invalid recording id format' });
		}

		// Look up recording metadata
		const recording = deps.recordingsRepo.get(recordingId);
		if (!recording) {
			return res.status(404).json({ error: 'recording not found' });
		}

		// Resolve events file path
		const eventsPath = deps.recordingsRepo.eventsPath(recordingId);

		// Security check: ensure path is within recordings directory
		// Use realpath to resolve symlinks and normalize the path
		const recordingsBaseDir = join(deps.stateDir, 'recordings');
		try {
			// Check if file exists first
			if (!existsSync(eventsPath)) {
				return res.status(404).json({
					error: 'events file not found',
					recordingId,
					status: recording.status,
				});
			}

			const resolvedEventsPath = realpathSync(eventsPath);
			const resolvedBaseDir = realpathSync(recordingsBaseDir);

			// Ensure the resolved path starts with the base directory
			if (!resolvedEventsPath.startsWith(resolvedBaseDir)) {
				log.warn('admin.recordings.events.path_traversal', {
					message: 'Path traversal attempt detected',
					data: { recordingId, eventsPath, resolvedEventsPath, resolvedBaseDir },
				});
				return res.status(403).json({ error: 'access denied' });
			}

			// Stream the file with appropriate headers
			res.setHeader('Content-Type', 'application/x-ndjson');
			res.setHeader('Cache-Control', 'private');
			return res.sendFile(resolvedEventsPath);
		} catch (err) {
			log.error('admin.recordings.events.error', {
				message: 'Error streaming events file',
				data: { recordingId },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
			return res.status(500).json({ error: 'failed to read events file' });
		}
	});

	// ==========================================================================
	// Session Outputs Endpoints (Task 6.6)
	// ==========================================================================

	// GET /session-outputs - List session outputs
	router.get('/session-outputs', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.sessionOutputsRepo) {
			return res.status(503).json({ error: 'session outputs not available' });
		}

		const sessionId = req.query.sessionId as string | undefined;
		const kind = req.query.kind as string | undefined;
		const limit = req.query.limit ? Number.parseInt(req.query.limit as string, 10) : undefined;

		const outputs = deps.sessionOutputsRepo.listOutputs({ sessionId, kind, limit });
		return res.json({ outputs });
	});

	// GET /session-outputs/:outputId - Get session output metadata
	router.get('/session-outputs/:outputId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.sessionOutputsRepo) {
			return res.status(503).json({ error: 'session outputs not available' });
		}

		const { outputId } = req.params;

		// Validate output ID format (basic alphanumeric + dashes check)
		if (!/^[a-zA-Z0-9_-]+$/.test(outputId)) {
			return res.status(400).json({ error: 'invalid output id format' });
		}

		const output = deps.sessionOutputsRepo.getOutput(outputId);
		if (!output) return res.status(404).json({ error: 'session output not found' });
		return res.json(output);
	});

	// GET /session-outputs/:outputId/content - Stream session output file
	// This endpoint validates the output exists and streams the file securely.
	// Security: Uses realpath() to ensure the file stays within allowed directories.
	router.get('/session-outputs/:outputId/content', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.sessionOutputsRepo) {
			return res.status(503).json({ error: 'session outputs not available' });
		}

		const { outputId } = req.params;

		// Validate output ID format
		if (!/^[a-zA-Z0-9_-]+$/.test(outputId)) {
			return res.status(400).json({ error: 'invalid output id format' });
		}

		// Look up output metadata
		const output = deps.sessionOutputsRepo.getOutput(outputId);
		if (!output) {
			return res.status(404).json({ error: 'session output not found' });
		}

		// Resolve the storage root
		const rootDir = resolveStorageRoot(output.storageRootKind, deps.stateDir);
		if (!rootDir) {
			log.warn('admin.session_outputs.unknown_root', {
				message: 'Unknown storage root kind',
				data: { outputId, storageRootKind: output.storageRootKind },
			});
			return res.status(500).json({ error: 'unknown storage root' });
		}

		// Construct file path
		const filePath = join(rootDir, output.relativePath);

		// Security check: ensure path is within the allowed root directory
		try {
			if (!existsSync(filePath)) {
				return res.status(404).json({
					error: 'output file not found',
					outputId,
					kind: output.kind,
				});
			}

			const resolvedFilePath = realpathSync(filePath);
			const resolvedRootDir = realpathSync(rootDir);

			// Ensure the resolved path starts with the root directory
			if (!resolvedFilePath.startsWith(resolvedRootDir)) {
				log.warn('admin.session_outputs.path_traversal', {
					message: 'Path traversal attempt detected',
					data: { outputId, filePath, resolvedFilePath, resolvedRootDir },
				});
				return res.status(403).json({ error: 'access denied' });
			}

			// Determine content type based on output kind
			let contentType = 'application/octet-stream';
			if (output.kind === 'transcript' || output.relativePath.endsWith('.jsonl')) {
				contentType = 'application/x-ndjson';
			} else if (output.relativePath.endsWith('.json')) {
				contentType = 'application/json';
			}

			// Set headers
			res.setHeader('Content-Type', contentType);
			res.setHeader('Cache-Control', 'private');
			if (output.contentHash) {
				res.setHeader('ETag', output.contentHash);
			}

			// Stream the file
			return res.sendFile(resolvedFilePath);
		} catch (err) {
			log.error('admin.session_outputs.error', {
				message: 'Error streaming output file',
				data: { outputId },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
			return res.status(500).json({ error: 'failed to read output file' });
		}
	});

	// ==========================================================================
	// Media Endpoints (Task 6.7)
	// ==========================================================================

	// GET /media - List media
	router.get('/media', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.mediaRepo) {
			return res.status(503).json({ error: 'media not available' });
		}

		const projectId = req.query.projectId as string | undefined;
		const runId = req.query.runId as string | undefined;
		const limit = req.query.limit ? Number.parseInt(req.query.limit as string, 10) : undefined;

		const media = deps.mediaRepo.listMedia({ projectId, runId, limit });
		return res.json({ media });
	});

	// GET /media/:mediaId - Get media metadata
	router.get('/media/:mediaId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.mediaRepo) {
			return res.status(503).json({ error: 'media not available' });
		}

		const { mediaId } = req.params;

		// Validate media ID format
		if (!/^[a-zA-Z0-9_-]+$/.test(mediaId)) {
			return res.status(400).json({ error: 'invalid media id format' });
		}

		const media = deps.mediaRepo.getMedia(mediaId);
		if (!media) return res.status(404).json({ error: 'media not found' });
		return res.json(media);
	});

	// GET /media/:mediaId/content - Stream media file
	// This endpoint serves media files with proper content-type and security validation.
	router.get('/media/:mediaId/content', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.mediaRepo) {
			return res.status(503).json({ error: 'media not available' });
		}

		const { mediaId } = req.params;

		// Validate media ID format
		if (!/^[a-zA-Z0-9_-]+$/.test(mediaId)) {
			return res.status(400).json({ error: 'invalid media id format' });
		}

		// Look up media metadata
		const media = deps.mediaRepo.getMedia(mediaId);
		if (!media) {
			return res.status(404).json({ error: 'media not found' });
		}

		// Set content headers
		res.setHeader('Content-Type', media.mimeType ?? 'application/octet-stream');
		if (media.filename) {
			// Sanitize filename for Content-Disposition header
			const safeFilename = media.filename.replace(/[^\w\s.-]/g, '_');
			res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
		}
		res.setHeader('Cache-Control', 'private');

		// Handle DB-backed storage
		if (media.storageKind === 'db' && media.data) {
			return res.send(media.data);
		}

		// Handle file-backed storage
		if (media.storageKind === 'file' && media.dataPath) {
			const mediaBaseDir = join(deps.stateDir, 'media');

			try {
				if (!existsSync(media.dataPath)) {
					return res.status(404).json({
						error: 'media file not found',
						mediaId,
					});
				}

				const resolvedMediaPath = realpathSync(media.dataPath);
				const resolvedBaseDir = realpathSync(mediaBaseDir);

				// Security check: ensure path is within media directory
				if (!resolvedMediaPath.startsWith(resolvedBaseDir)) {
					log.warn('admin.media.path_traversal', {
						message: 'Path traversal attempt detected',
						data: { mediaId, dataPath: media.dataPath, resolvedMediaPath, resolvedBaseDir },
					});
					return res.status(403).json({ error: 'access denied' });
				}

				return res.sendFile(resolvedMediaPath);
			} catch (err) {
				log.error('admin.media.error', {
					message: 'Error streaming media file',
					data: { mediaId },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
				return res.status(500).json({ error: 'failed to read media file' });
			}
		}

		// Unknown storage kind or missing data
		return res.status(500).json({ error: 'media storage not available' });
	});

	return router;
}
