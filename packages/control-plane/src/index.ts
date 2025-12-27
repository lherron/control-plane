#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentSDKBackend } from '@lherron/session-agent-sdk';
import { PiSessionBackend } from '@lherron/session-pi';
import type {
	GatewayAction,
	GatewaySessionAction,
	GatewaySessionInput,
	GatewaySessionSubscribe,
	NormalizedInput,
	SessionBackendKind,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import express from 'express';

const log = createLogger({ component: 'control-plane' });
import { createAdminRouter } from './admin-router.js';
import { CatalogIntegrityChecker } from './catalog-integrity.js';
import { loadConfig } from './config.js';
import { createDebugRouter } from './debug-router.js';
import { EventHub } from './event-hub.js';
import { GatewayServer } from './gateway-server.js';
import { HookEventBus } from './hook-event-bus.js';
import { createHooksRouter } from './hooks-router.js';
import { Ledger } from './ledger.js';
import { createMediaRouter } from './media-router.js';
import { PermissionManager } from './permission-manager.js';
import { HookCatalogStore } from './catalog/hook-catalog-store.js';
import { SkillCatalogStore } from './catalog/skill-catalog-store.js';
import { ToolCatalogStore } from './catalog/tool-catalog-store.js';
import { SpaceCodeStore } from './space-code-store.js';
import { SpaceCodeMaterializer } from './space-code-materializer.js';
import { RuntimePatchStore } from './runtime-patch-store.js';
import { InjectionRegistry } from './injection-registry.js';
import { RecordingsManager } from './recordings/manager.js';
import { RecordingsRepository } from './recordings/repository.js';
import { SpaceRegistry } from './registry.js';
import { RunManager } from './run-manager.js';
import { RunHistoryRepository } from './run-history-repository.js';
import { SessionRepository } from './session-repository.js';
import { type SessionBackendFactory, SessionBackendRouter } from './session-backend-router.js';
import { MockSessionBackend } from './session-backends/mock.js';
import { PlaybackSessionBackend } from './session-backends/playback.js';
import { SessionObserver } from './session-observer.js';

async function main(): Promise<void> {
	const cfg = loadConfig();
	const app = express();
	const __dirname = dirname(fileURLToPath(import.meta.url));
	const adminUiPath = join(__dirname, '../../admin-ui');

	// CORS middleware for development
	app.use((req, res, next) => {
		const origin = req.headers.origin;
		// Allow localhost origins for development
		if (origin && (origin.includes('localhost') || origin.includes('127.0.0.1'))) {
			res.header('Access-Control-Allow-Origin', origin);
			res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
			res.header('Access-Control-Allow-Headers', 'Content-Type, x-rex-token');
			res.header('Access-Control-Max-Age', '86400');
		}
		if (req.method === 'OPTIONS') {
			return res.sendStatus(204);
		}
		next();
	});

	app.use('/admin/ui', express.static(adminUiPath));
	app.use(express.json({ limit: '2mb' }));

	const registry = new SpaceRegistry(cfg.stateDir);
	await registry.load();
	const catalogs = {
		skills: new SkillCatalogStore(cfg.stateDir),
		hooks: new HookCatalogStore(cfg.stateDir),
		tools: new ToolCatalogStore(cfg.stateDir),
	};
	const spaceCodeStore = new SpaceCodeStore(registry, catalogs);
	const spaceMaterializer = new SpaceCodeMaterializer(registry, spaceCodeStore, catalogs);
	const runtimePatches = new RuntimePatchStore();
	const injectionRegistry = new InjectionRegistry();
	const integrityChecker = new CatalogIntegrityChecker(registry, catalogs);
	await integrityChecker.logWarnings();

	// Session repository for threaded sessions
	const sessionRepo = new SessionRepository(cfg.stateDir);
	await sessionRepo.load();

	const runHistory = cfg.runHistoryEnabled
		? new RunHistoryRepository(cfg.stateDir, { maxRuns: cfg.runHistoryMaxRuns })
		: null;
	if (runHistory) await runHistory.load();

	const ledger = new Ledger(cfg.ledgerSize);
	const sessions = new SessionObserver();
	const recordingsRepo = new RecordingsRepository(cfg.stateDir);
	const recordings = new RecordingsManager(recordingsRepo);
	await recordings.load();

	// Lazy hookEventBus reference - set after initialization
	let hookEventBusRef: HookEventBus | null = null;
	const getHookEventBus = (): HookEventBus => {
		if (!hookEventBusRef) {
			throw new Error('HookEventBus not initialized yet');
		}
		return hookEventBusRef;
	};

	// Configure session backend factories
	const backendFactories = new Map<SessionBackendKind, SessionBackendFactory>();
	backendFactories.set('mock', () => new MockSessionBackend());
	// agent-sdk factory uses lazy hookEventBus reference
	backendFactories.set(
		'agent-sdk',
		() =>
			new AgentSDKBackend(
				(spaceId) => registry.getSpace(spaceId),
				{
					emitHook: (spaceId, hook) => {
						recordings.recordHookIngress(
							spaceId,
							'sdk',
							{
								hookRunId: `sdk-${randomUUID()}`,
								pid: process.pid,
								ts: Date.now(),
								host: os.hostname(),
							},
							hook,
						);
						getHookEventBus().emitHook(spaceId, hook);
					},
					requestPermission: async (spaceId, hook) => {
						const capturedAt = Date.now();
						const meta = {
							hookRunId: `sdk-${randomUUID()}`,
							pid: process.pid,
							ts: capturedAt,
							host: os.hostname(),
						};
						const decision = await getHookEventBus().requestPermission(spaceId, hook);
						recordings.recordPermissionResponse(spaceId, 'sdk', meta, hook, decision, {
							capturedAt,
						});
						return decision;
					},
					isToolAutoAllowed: (spaceId, toolName) =>
						getHookEventBus().isToolAutoAllowed(spaceId, toolName),
				},
				{
					defaultModel: (process.env.REX_AGENT_SDK_MODEL as 'haiku' | 'sonnet' | 'opus') ?? 'opus',
					defaultAllowedTools: process.env.REX_AGENT_SDK_ALLOWED_TOOLS?.split(','),
				},
			),
	);
	backendFactories.set(
		'playback',
		() =>
			new PlaybackSessionBackend(
				(spaceId) => registry.getSpace(spaceId),
				getHookEventBus(),
				recordingsRepo,
			),
	);
	// pi backend factory - uses pi-coding-agent in-process
	// Lazy eventHub reference (set after EventHub is created)
	let eventHubRef: EventHub | null = null;
	const getEventHub = (): EventHub => {
		if (!eventHubRef) {
			throw new Error('EventHub not initialized yet');
		}
		return eventHubRef;
	};
	backendFactories.set(
		'pi',
		() =>
			new PiSessionBackend(
				(spaceId) => registry.getSpace(spaceId),
				{
					emitHook: (spaceId, hook) => {
						recordings.recordHookIngress(
							spaceId,
							'pi',
							{
								hookRunId: `pi-${randomUUID()}`,
								pid: process.pid,
								ts: Date.now(),
								host: os.hostname(),
							},
							hook,
						);
						getHookEventBus().emitHook(spaceId, hook);
					},
					requestPermission: async (spaceId, hook) => {
						const capturedAt = Date.now();
						const meta = {
							hookRunId: `pi-${randomUUID()}`,
							pid: process.pid,
							ts: capturedAt,
							host: os.hostname(),
						};
						const decision = await getHookEventBus().requestPermission(spaceId, hook);
						recordings.recordPermissionResponse(spaceId, 'pi', meta, hook, decision, {
							capturedAt,
						});
						return decision;
					},
					isToolAutoAllowed: (spaceId, toolName) =>
						getHookEventBus().isToolAutoAllowed(spaceId, toolName),
				},
				// Emit events directly to EventHub
				(spaceId, event, runId) => getEventHub().emit(spaceId, event, runId),
				{
					defaultModel: process.env.REX_PI_MODEL,
					defaultProvider: process.env.REX_PI_PROVIDER,
					defaultThinkingLevel:
						(process.env.REX_PI_THINKING_LEVEL as 'none' | 'low' | 'medium' | 'high') ?? 'none',
					stateDir: cfg.stateDir,
					injectionProvider: injectionRegistry,
				},
			),
	);

	// Determine default backend from environment
	const defaultBackend: SessionBackendKind =
		process.env.REX_SESSION_BACKEND === 'mock'
			? 'mock'
			: process.env.REX_SESSION_BACKEND === 'agent-sdk'
				? 'agent-sdk'
				: process.env.REX_SESSION_BACKEND === 'playback'
					? 'playback'
					: process.env.REX_SESSION_BACKEND === 'pi'
						? 'pi'
						: 'agent-sdk';

	// Create the session backend router
	const sessionBackend = new SessionBackendRouter(
		(spaceId) => registry.getSpace(spaceId),
		backendFactories,
		defaultBackend,
	);

	const server = http.createServer(app);
	const gatewayHandlers: {
		onGatewayDisconnect: (gatewayId: string) => void;
		// Session event handlers
		onSessionSubscribe: (gatewayId: string, subscribe: GatewaySessionSubscribe) => void;
		onSessionInput: (gatewayId: string, input: GatewaySessionInput) => void;
		onSessionAction: (gatewayId: string, action: GatewaySessionAction) => void;
	} = {
		onGatewayDisconnect: () => {},
		onSessionSubscribe: () => {},
		onSessionInput: () => {},
		onSessionAction: () => {},
	};

	const gatewayServer = new GatewayServer(server, {
		authToken: cfg.authToken,
		registry,
		onGatewayDisconnect: (gatewayId) => gatewayHandlers.onGatewayDisconnect(gatewayId),
		// Session event handlers
		onSessionSubscribe: (gatewayId, subscribe) =>
			gatewayHandlers.onSessionSubscribe(gatewayId, subscribe),
		onSessionInput: (gatewayId, input) => gatewayHandlers.onSessionInput(gatewayId, input),
		onSessionAction: (gatewayId, action) => gatewayHandlers.onSessionAction(gatewayId, action),
	});

	// Lazy runs reference for EventHub (runs needs EventHub, EventHub needs runs.getRunSummaries)
	let runsRef: RunManager | null = null;

	// Create EventHub for session event protocol
	const eventHub = new EventHub(
		(gatewayId, env) => gatewayServer.sendToGateway(gatewayId, env),
		(spaceId) => runsRef?.getRunSummaries(spaceId) ?? [],
		(spaceId) => runsRef?.getLastCompletedRunId(spaceId),
		(spaceId, event, runId, sessionId) =>
			runsRef?.onSessionEvent(spaceId, event, runId, sessionId),
	);
	// Set the lazy reference for pi backend
	eventHubRef = eventHub;

	const runs = new RunManager({
		session: sessionBackend,
		ledger,
		runHistory: runHistory ?? undefined,
		runtimePatches,
		injections: injectionRegistry,
		getGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		getSpace: (spaceId) => registry.getSpace(spaceId),
		getSession: (sessionId) => sessionRepo.getSession(sessionId),
		emitEvent: (spaceId, event, runId, sessionId) =>
			eventHub.emit(spaceId, event, runId, sessionId),
	});
	runsRef = runs;

	const perms = new PermissionManager({
		registry,
		ledger,
		sendDelete: (ui) => gatewayServer.sendDelete(ui),
		permissionTimeoutMs: cfg.permissionTimeoutMs,
		getActiveRun: (spaceId) => runs.getActiveRun(spaceId),
		getActiveRunForSession: (spaceId, sessionId) =>
			runs.getActiveRunForSession(spaceId, sessionId),
		setRunStatus: (spaceId, runId, status) => runs.setStatus(spaceId, runId, status),
		isGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		recordApproval: (toolUseId, approved, source) =>
			runs.recordApproval(toolUseId, approved, source),
		emitEvent: (spaceId, event, runId, sessionId) =>
			eventHub.emit(spaceId, event, runId, sessionId),
	});

	// Unified hook event bus for external HTTP hooks and in-process backends
	const hookEventBus = new HookEventBus({
		registry,
		runs,
		perms,
		sessions,
		ledger,
		sessionRepo,
	});
	// Set the lazy reference so agent-sdk backend can access it
	hookEventBusRef = hookEventBus;

	gatewayHandlers.onGatewayDisconnect = (gatewayId) => {
		eventHub.unsubscribe(gatewayId);
	};

	// New session event handlers
	gatewayHandlers.onSessionSubscribe = (gatewayId, subscribe) => {
		eventHub.subscribe(gatewayId, subscribe);
	};

	gatewayHandlers.onSessionInput = (gatewayId, input) => {
		// Resolve conversation from input or default
		const conversation = input.conversation ?? { kind: 'terminal' as const };

		// Get space to determine backend kind
		const space = registry.getSpace(input.spaceId);
		const backendKind = space?.sessionBackend?.kind ?? defaultBackend;

		// Handle commands before session resolution
		if (input.inputKind === 'command' && input.command) {
			const cmdName = input.command.name;

			// Handle /rex session clear - create new session and rebind
			if (cmdName === 'session-clear' || cmdName === 'session clear') {
				if (!space) {
					log.warn('cp.command.no-space', {
						message: 'Cannot clear session: space not found',
						trace: { spaceId: input.spaceId, gatewayId },
					});
					return;
				}

				// Get channelId from conversation for rebinding
				const channelId = conversation.kind === 'discord' ? conversation.channelId : undefined;

				// Create new session
				const newSession = sessionRepo.createAndRebind(input.spaceId, backendKind, channelId);

				log.info('cp.session.clear', {
					message: 'Created new session via /rex session clear',
					trace: { spaceId: input.spaceId, gatewayId },
					data: { newSessionId: newSession.sessionId, channelId },
				});

				// Emit notice event about the new session
				eventHub.emit(
					input.spaceId,
					{
						type: 'notice',
						level: 'info',
						message: `New session created: ${newSession.name ?? newSession.sessionId.slice(0, 8)}`,
						spaceId: input.spaceId,
					},
					undefined,
					newSession.sessionId,
				);

				return; // Command handled, don't enqueue as a run
			}

			// Unknown command - log and ignore
			log.warn('cp.command.unknown', {
				message: `Unknown command: ${cmdName}`,
				trace: { spaceId: input.spaceId, gatewayId },
			});
			return;
		}

		// Resolve session for this input
		let sessionId = input.sessionId;
		if (!sessionId && space) {
			const bindings = registry.listBindingsForGateway(gatewayId);
			const { session } = sessionRepo.resolveSession(
				input.spaceId,
				conversation,
				bindings,
				backendKind,
			);
			sessionId = session.sessionId;
			// Touch session activity
			sessionRepo.touchSession(sessionId);
		}

		// Convert session input to NormalizedInput and enqueue
		const normalizedInput: NormalizedInput = {
			gatewayId,
			conversation,
			spaceId: input.spaceId,
			ui: input.ui ?? { gatewayId, kind: 'stream', id: 'main' },
			content: input.content,
			attachments: input.attachments,
			metadata: {
				...input.metadata,
				// Pass sessionId in metadata for downstream processing
				...(sessionId ? { sessionId } : {}),
			},
			receivedAt: Date.now(),
			inputKind: input.inputKind,
			command: input.command,
		};
		runs.enqueue(normalizedInput);
	};

	gatewayHandlers.onSessionAction = (gatewayId, action) => {
		// Convert session action to GatewayAction and handle
		const gatewayAction: GatewayAction = {
			gatewayId,
			spaceId: action.spaceId,
			runId: action.runId,
			ui: action.ui ?? { gatewayId, kind: 'stream', id: 'main' },
			actionId: action.actionId,
			actor: action.actor,
			at: action.at,
		};
		perms.handleGatewayAction(gatewayAction);
	};

	app.use('/hooks', createHooksRouter({ hookEventBus, recordings, authToken: cfg.authToken }));
	app.use(createMediaRouter({ authToken: cfg.authToken, stateDir: cfg.stateDir }));
	app.use(
		'/admin',
		createAdminRouter({
			registry,
			spaceCodeStore,
			runs,
			runHistory: runHistory ?? undefined,
			ledger,
			authToken: cfg.authToken,
			stateDir: cfg.stateDir,
			gatewayServer,
			sessionRepo,
			eventHub,
			getConnectedGateways: () => gatewayServer.getConnectedGateways(),
			sessionBackends: sessionBackend,
			runtimePatches,
			injectionRegistry,
			spaceMaterializer,
			integrityChecker,
		}),
	);
	app.use(
		'/debug',
		createDebugRouter({
			ledger,
			recordings,
			stateDir: cfg.stateDir,
			authToken: cfg.authToken,
			runs,
			gatewayServer,
		}),
	);

	app.get('/health', (_req, res) => res.json({ ok: true }));

	server.listen(cfg.port, cfg.host, () => {
		log.info('cp.listening', {
			message: `Listening on http://${cfg.host}:${cfg.port}`,
			data: { host: cfg.host, port: cfg.port, wsPath: '/ws' },
		});
	});
}

main().catch((error) => {
	log.error('cp.fatal', {
		message: 'Fatal error during startup',
		err: {
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
		},
	});
	process.exit(1);
});
