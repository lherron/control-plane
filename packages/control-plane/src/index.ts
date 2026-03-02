#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfigOrThrow as resolveAgentchatConfigOrThrow } from '@lherron/agentchat/shared';
import { AspClientBackend } from '@lherron/session-agent-spaces';
import type {
	GatewayAction,
	GatewaySessionAction,
	GatewaySessionInput,
	GatewaySessionSubscribe,
	NormalizedInput,
	SessionBackendKind,
} from '@lherron/shared';
import { type Logger, createLogger, isSessionRuntimeEvent } from '@lherron/shared';
import express from 'express';

const log = createLogger({ component: 'control-plane' });
import { openDatabase as openAgentchatDatabase } from '@lherron/agentchat/database';
import { createAdminRouter } from './admin-router.js';
import { AgentchatDatabaseAdapter } from './agentchat/agentchat-database-adapter.js';
import { AgentchatBridge } from './agentchat/bridge.js';
import { canonicalProjectChannel } from './agentchat/channel.js';
import { DeliveryLoop } from './agentchat/delivery-loop.js';
import { createInjectFunction } from './agentchat/inject.js';
import { TurnTrigger } from './agentchat/trigger.js';
import { AsyncLineWriter } from './async-line-writer.js';
import { createBrowserRouter } from './browser/index.js';
import { type ControlPlaneConfig, loadConfig } from './config.js';
import {
	CronJobsRepositoryDb,
	HarnessProcessRepositoryDb,
	HeartbeatConfigRepositoryDb,
	MediaRepositoryDb,
	PreferenceStoreDb,
	ProjectRepositoryDb,
	ProjectRosterRepositoryDb,
	RalphConfigRepositoryDb,
	RalphIterationsRepositoryDb,
	RalphRunsRepositoryDb,
	RecordingsRepositoryDb,
	RunEventsRepositoryDb,
	RunHistoryRepositoryDb,
	RunOutputsRepositoryDb,
	SessionOutputsRepositoryDb,
	SessionRepositoryDb,
	SpecsRepositoryDb,
	SqliteState,
	SystemEventsRepositoryDb,
	WorkItemEventsRepositoryDb,
	WorkItemLocksRepositoryDb,
	WorkItemRepositoryDb,
	WorkItemRoleBindingsRepositoryDb,
	WrkqActorDirectoryDb,
	resolveStateDbPath,
	sqliteDbExists,
} from './db/index.js';
import { createDebugRouter } from './debug-router.js';
import { EventHub } from './event-hub.js';
import { GatewayServer } from './gateway-server.js';
import { HarnessProcessManager } from './harness-process-manager.js';
import { HookEventBus } from './hook-event-bus.js';
import { createHooksRouter } from './hooks-router.js';
import { Ledger } from './ledger.js';
import { createMediaRouter } from './media-router.js';
import { PermissionManager } from './permission-manager.js';
import { HannibalRalphCoordinator } from './ralph/hannibal.js';
import { RecordingsManager } from './recordings/manager.js';
import type {
	IAgentchatRepository,
	ICronJobsRepository,
	IHarnessProcessRepository,
	IHeartbeatConfigRepository,
	IMediaRepository,
	IPreferenceStore,
	IProjectRepository,
	IProjectRosterRepository,
	IRunEventsRepository,
	IRunHistoryRepository,
	IRunOutputsRepository,
	ISessionOutputsRepository,
	ISessionRepository,
	ISpecsRepository,
	ISystemEventsRepository,
	IWorkItemEventsRepository,
	IWorkItemLocksRepository,
	IWorkItemRepository,
	IWorkItemRoleBindingsRepository,
} from './repository-interfaces.js';
import { RunManager } from './run-manager.js';
import { RuntimePatchStore } from './runtime-patch-store.js';
import { CronSchedulerService } from './scheduler/cron-scheduler.js';
import { HeartbeatService } from './scheduler/heartbeat-service.js';
import { GhosttyClient } from './services/ghostty-client.js';
import { loadModelRegistry } from './services/model-registry.js';
import { WrkqCli } from './services/wrkq-cli.js';
import { getWrkqEnabledProjects } from './services/wrkq-utils.js';
import { WrkqWriteQueue } from './services/wrkq-write-queue.js';
import { type SessionBackendFactory, SessionBackendRouter } from './session-backend-router.js';
import { MockSessionBackend } from './session-backends/mock.js';
import { PlaybackSessionBackend } from './session-backends/playback.js';
import { handleSessionEventsStream } from './session-events-sse.js';
import { SessionLogManager } from './session-log-manager.js';
import { SessionObserver } from './session-observer.js';
import { createTerminalRouter } from './terminal-router.js';
import { WorkItemCoordinator } from './work-items/coordinator.js';
import { WorkItemEventHub } from './work-items/event-hub.js';
import { WorkItemLockManager } from './work-items/lock-manager.js';
import { createWrkqRouter } from './wrkq-router.js';

function initSqliteState(cfg: ControlPlaneConfig, logger: Logger): SqliteState {
	const dbPath = resolveStateDbPath(cfg.stateDir, cfg.stateDbPath);
	const existed = sqliteDbExists(cfg.stateDir, cfg.stateDbPath);
	logger.info('cp.db.storage.init', {
		message: existed ? 'Opening existing SQLite database' : 'Creating SQLite database',
		data: { dbPath },
	});

	return SqliteState.open({ stateDir: cfg.stateDir, dbPath: cfg.stateDbPath, logger });
}

async function main(): Promise<void> {
	// Handle CLI commands (db status, db verify, db export, etc.)
	const args = process.argv.slice(2);
	if (args[0] === 'db') {
		const { handleDbCommand, printDbHelp } = await import('./db/index.js');
		if (args.length < 2 || args[1] === 'help' || args[1] === '--help') {
			printDbHelp();
			process.exit(0);
		}
		const exitCode = handleDbCommand(args.slice(1));
		process.exit(exitCode);
	}

	// Prevent unhandled promise rejections from crashing the process
	process.on('unhandledRejection', (reason, promise) => {
		const err =
			reason instanceof Error
				? { message: reason.message, stack: reason.stack, name: reason.name }
				: { message: String(reason) };
		log.error('unhandled-rejection', { message: 'Unhandled promise rejection', err });
	});

	const cfg = loadConfig();
	const sqliteState = initSqliteState(cfg, log);
	process.on('beforeExit', () => sqliteState.close());
	const app = express();
	const __dirname = dirname(fileURLToPath(import.meta.url));
	const adminUiPath = join(__dirname, '../../admin-ui');

	// Access logging middleware
	const logsDir = join(os.homedir(), '.control-plane', 'logs');
	mkdirSync(logsDir, { recursive: true });
	const accessLogPath = join(logsDir, 'cp-access.log');
	const accessLogWriter = new AsyncLineWriter(accessLogPath);
	process.on('beforeExit', () => {
		void accessLogWriter.flush();
	});
	app.use((req, res, next) => {
		const start = Date.now();
		res.on('finish', () => {
			const duration = Date.now() - start;
			const line = `${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms\n`;
			accessLogWriter.append(line);
		});
		next();
	});

	// CORS middleware for development
	app.use((req, res, next) => {
		const origin = req.headers.origin;
		// Allow localhost origins for development
		if (origin && (origin.includes('localhost') || origin.includes('127.0.0.1'))) {
			res.header('Access-Control-Allow-Origin', origin);
			res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
			res.header('Access-Control-Allow-Headers', 'Content-Type, x-cp-token');
			res.header('Access-Control-Max-Age', '86400');
		}
		if (req.method === 'OPTIONS') {
			return res.sendStatus(204);
		}
		next();
	});

	app.use('/admin/ui', express.static(adminUiPath));
	app.use(express.json({ limit: '2mb' }));

	// Initialize registry (SQLite-only)
	const registry: IProjectRepository = new ProjectRepositoryDb(sqliteState.db, cfg.stateDir);
	await registry.load();
	log.info('cp.registry.sqlite', {
		message: 'Using SQLite-backed project registry',
		data: { projectCount: registry.listProjects().length },
	});
	const runtimePatches = new RuntimePatchStore();

	// Load model registry from harness adapters
	const modelRegistry = loadModelRegistry();
	log.info('cp.models.loaded', {
		message: `Loaded ${modelRegistry.getModelIds().length} models from harness registry`,
		data: { models: modelRegistry.getModelIds() },
	});

	const wrkqCli = new WrkqCli({
		wrkqBin: cfg.wrkqBin,
		wrkqadmBin: cfg.wrkqadmBin,
		cwd: cfg.stateDir,
	});

	// Health check: verify canonical wrkq database is accessible and healthy
	if (cfg.wrkqDbPath) {
		log.info('cp.wrkq.health-check', {
			message: 'Checking canonical wrkq database',
			data: { dbPath: cfg.wrkqDbPath },
		});
		try {
			await wrkqCli.runJson(['find', '--limit', '1'], { dbPath: cfg.wrkqDbPath });
			log.info('cp.wrkq.health-check-passed', {
				message: 'Canonical wrkq database healthy',
			});
		} catch (err) {
			log.error('cp.wrkq.unhealthy', {
				message: 'Canonical wrkq database unhealthy',
				data: { dbPath: cfg.wrkqDbPath, error: err instanceof Error ? err.message : String(err) },
			});
			process.exit(1);
		}

		// Verify each configured project has an inbox container
		const wrkqProjects = getWrkqEnabledProjects(registry);
		if (wrkqProjects.length > 0) {
			const containers = (await wrkqCli.runJson(['find', '--type', 'p'], {
				dbPath: cfg.wrkqDbPath,
			})) as Array<{ path: string }> | null;
			const containerPaths = new Set((containers ?? []).map((c) => c.path));

			const missingInboxes: string[] = [];
			for (const project of wrkqProjects) {
				const inboxPath = `${project.projectId}/inbox`;
				if (!containerPaths.has(inboxPath)) {
					missingInboxes.push(project.projectId);
				}
			}

			if (missingInboxes.length > 0) {
				// Auto-delete stale e2e test projects that have no wrkq inbox
				const staleE2e = missingInboxes.filter((p) => p.startsWith('e2e-'));
				const remaining = missingInboxes.filter((p) => !p.startsWith('e2e-'));

				if (staleE2e.length > 0) {
					for (const projectId of staleE2e) {
						registry.removeProject(projectId);
					}
					log.info('cp.wrkq.auto-cleanup', {
						message: `Auto-removed ${staleE2e.length} stale e2e project(s) missing wrkq inboxes`,
						data: { removed: staleE2e },
					});
				}

				if (remaining.length > 0) {
					log.error('cp.wrkq.missing-inboxes', {
						message: `Projects missing inbox containers: ${remaining.join(', ')}`,
						data: { missingProjects: remaining },
					});
					console.error(
						`\n=== STARTUP FAILED: missing wrkq inbox containers ===\n${remaining.length} project(s) in the CP database have no wrkq inbox container.\n\nProjects missing inboxes:\n${remaining.map((p) => `  - ${p}`).join('\n')}\n\nTo fix, either create the missing inboxes:\n${remaining.map((p) => `  wrkq touch ${p}/inbox`).join('\n')}\n\nOr remove the stale projects from the CP database:\n  sqlite3 "${cfg.stateDir}/control-plane.db" "DELETE FROM projects WHERE project_id IN (${remaining.map((p) => `'${p}'`).join(', ')});"\n`,
					);
					process.exit(1);
				}
			}

			log.info('cp.wrkq.inbox-check-passed', {
				message: `All ${wrkqProjects.length} project(s) have inbox containers`,
			});
		}
	}

	// Wrkq actor directory (SQLite-only)
	const wrkqActorDirectory = new WrkqActorDirectoryDb(sqliteState.db, cfg.stateDir);
	await wrkqActorDirectory.load();
	log.info('cp.wrkq.actors.sqlite', {
		message: 'Using SQLite-backed wrkq actor directory',
		data: { actorCount: wrkqActorDirectory.list().length },
	});
	const wrkqWriteQueue = new WrkqWriteQueue();

	// Ghostty terminal API client
	const ghosttyClient = new GhosttyClient(cfg.ghosttyApiHost, cfg.ghosttyApiPort);

	// Session repository for threaded sessions (SQLite-only)
	const sessionRepo: ISessionRepository = new SessionRepositoryDb(sqliteState.db, cfg.stateDir);
	await sessionRepo.load();
	log.info('cp.sessions.sqlite', {
		message: 'Using SQLite-backed session repository',
		data: { sessionCount: sessionRepo.listSessions().length },
	});

	const projectRosterRepo = new ProjectRosterRepositoryDb(sqliteState.db);

	// Agentchat repository and bridge — use repo-root .agentchat/chat.db so Animata/runtime tail the same bus.
	// process.cwd() may be packages/control-plane under stackctl, which would split the message bus.
	const agentchatRoot = process.env.CP_AGENTCHAT_ROOT?.trim() || resolve(__dirname, '../../..');
	const agentchatConfig = resolveAgentchatConfigOrThrow({ root: agentchatRoot });
	const agentchatDb = openAgentchatDatabase(agentchatRoot);
	process.on('beforeExit', () => agentchatDb.close());
	const agentchatRepo: IAgentchatRepository = new AgentchatDatabaseAdapter(agentchatDb.raw);
	const agentchatBridge = new AgentchatBridge({
		agentchatRepo,
		projectRosters: projectRosterRepo,
		channelResolver: (projectId) => canonicalProjectChannel(projectId),
	});
	log.info('cp.agentchat.init', {
		message: 'Agentchat bridge initialized (using .agentchat/chat.db)',
		data: { dbPath: agentchatDb.path, configuredChannel: agentchatConfig.channel },
	});

	// Wire up roster lifecycle callbacks to sync agents (spec section 12)
	// When roster changes, sync members to agentchat agent rows
	projectRosterRepo.setCallbacks({
		onRosterChanged: (projectId, _roster) => {
			try {
				const synced = agentchatBridge.syncRosterToAgents(projectId);
				log.info('cp.agentchat.roster-sync', {
					message: 'Synced roster to agents',
					data: { projectId, agentCount: synced },
				});
			} catch (err) {
				log.error('cp.agentchat.roster-sync-error', {
					message: 'Failed to sync roster to agents',
					data: { projectId },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
			}
		},
	});

	// Specs repository (SQLite-only)
	const specsRepo: ISpecsRepository = new SpecsRepositoryDb(sqliteState.db);

	// Ralph repositories (SQLite-only)
	const ralphConfigs = new RalphConfigRepositoryDb(sqliteState.db);
	const ralphRuns = new RalphRunsRepositoryDb(sqliteState.db);
	const ralphIterations = new RalphIterationsRepositoryDb(sqliteState.db);

	// SessionObserver for tracking session-to-project mappings
	const sessions = new SessionObserver();

	// Lazy sessionLogManager reference - set after initialization
	let sessionLogManagerRef: SessionLogManager | null = null;

	// Wire up session lifecycle callbacks
	sessionRepo.setCallbacks({
		onSessionCreated: (session) => {
			// Initialize log writer for new session
			if (sessionLogManagerRef) {
				sessionLogManagerRef.getOrCreateWriter(session);
			}
		},
		onSessionRemoved: (sessionId) => {
			sessions.remove(sessionId);
			// Finalize session log if manager is available
			if (sessionLogManagerRef) {
				const session = sessionRepo.getSession(sessionId);
				if (session) {
					sessionLogManagerRef.finalizeSession(session);
				}
			}
		},
	});

	// Run history repository (SQLite-only)
	let runHistory: IRunHistoryRepository | null = null;
	if (cfg.runHistoryEnabled) {
		runHistory = new RunHistoryRepositoryDb(sqliteState.db, cfg.stateDir, {
			maxRuns: cfg.runHistoryMaxRuns,
		});
		await runHistory.load();
	}

	// Run outputs repository (SQLite-only)
	const runOutputs: IRunOutputsRepository = new RunOutputsRepositoryDb(
		sqliteState.db,
		cfg.stateDir,
	);

	// Work item repositories (SQLite-only)
	const workItemEventHub = new WorkItemEventHub();
	const workItemsRepo: IWorkItemRepository = new WorkItemRepositoryDb(sqliteState.db);
	const workItemRolesRepo: IWorkItemRoleBindingsRepository = new WorkItemRoleBindingsRepositoryDb(
		sqliteState.db,
	);
	const workItemLocksRepo: IWorkItemLocksRepository = new WorkItemLocksRepositoryDb(sqliteState.db);
	const workItemEventsRepo: IWorkItemEventsRepository = new WorkItemEventsRepositoryDb(
		sqliteState.db,
		{ onAppend: (event) => workItemEventHub.emit(event) },
	);
	const runEventsRepo: IRunEventsRepository = new RunEventsRepositoryDb(sqliteState.db);
	const cronJobsRepo: ICronJobsRepository = new CronJobsRepositoryDb(sqliteState.db);
	const systemEventsRepo: ISystemEventsRepository = new SystemEventsRepositoryDb(sqliteState.db);
	const heartbeatConfigRepo: IHeartbeatConfigRepository = new HeartbeatConfigRepositoryDb(
		sqliteState.db,
	);

	// Harness process repository (CP-2: tracks in-flight harness process executions)
	const harnessProcessRepo: IHarnessProcessRepository = new HarnessProcessRepositoryDb(
		sqliteState.db,
	);

	const workItemLockManager = new WorkItemLockManager({ locks: workItemLocksRepo });

	// Lazy runs reference for WorkItemCoordinator concurrency checks
	let workItemRunsRef: RunManager | null = null;
	const workItemCoordinator = new WorkItemCoordinator({
		workItems: workItemsRepo,
		workItemRoles: workItemRolesRepo,
		workItemEvents: workItemEventsRepo,
		lockManager: workItemLockManager,
		wrkqCli,
		writeQueue: wrkqWriteQueue,
		actorDirectory: wrkqActorDirectory,
		listRuns: () => {
			if (!workItemRunsRef) return [];
			const runs: NonNullable<ReturnType<typeof workItemRunsRef.getRun>>[] = [];
			for (const project of registry.listProjects()) {
				for (const summary of workItemRunsRef.getRunSummaries(project.projectId)) {
					const run = workItemRunsRef.getRun(summary.runId);
					if (run) runs.push(run);
				}
			}
			return runs;
		},
	});
	log.info('cp.work_items.init', {
		message: 'Work item repositories and coordinator initialized',
	});

	const ledger = new Ledger(cfg.ledgerSize);

	// Recordings repository (SQLite-only)
	const recordingsRepo = new RecordingsRepositoryDb(sqliteState.db, cfg.stateDir);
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

	// Lazy eventHub reference (set after EventHub is created)
	let eventHubRef: EventHub | null = null;
	const getEventHub = (): EventHub => {
		if (!eventHubRef) {
			throw new Error('EventHub not initialized yet');
		}
		return eventHubRef;
	};

	// Lazy harnessProcessManager reference (set after EventHub is created)
	let harnessProcessManagerRef: HarnessProcessManager | null = null;
	const getHarnessProcessManager = (): HarnessProcessManager => {
		if (!harnessProcessManagerRef) {
			throw new Error('HarnessProcessManager not initialized yet');
		}
		return harnessProcessManagerRef;
	};

	// Determine default backend from environment
	// CP_SESSION_BACKEND can be 'asp', 'mock', or 'playback'
	// Legacy values 'agent-sdk', 'agent-sdk-session', 'pi' are mapped to 'asp'
	const envBackend = process.env.CP_SESSION_BACKEND;
	const defaultBackend: SessionBackendKind =
		envBackend === 'mock' ? 'mock' : envBackend === 'playback' ? 'playback' : 'asp'; // 'asp' is the default, also handles legacy 'agent-sdk', 'agent-sdk-session', 'pi'

	// Determine default harness from environment (for ASP backend)
	// CP_SESSION_HARNESS can be 'agent-sdk', 'pi-sdk', etc.
	// Legacy CP_SESSION_BACKEND values are mapped to harness: 'agent-sdk' -> 'agent-sdk', 'pi' -> 'pi-sdk'
	const defaultHarness: string =
		process.env.CP_SESSION_HARNESS ?? (envBackend === 'pi' ? 'pi-sdk' : 'agent-sdk');

	// Configure session backend factories
	const backendFactories = new Map<SessionBackendKind, SessionBackendFactory>();
	backendFactories.set('mock', () => new MockSessionBackend());

	const agentSdkDefaults = {
		defaultModel: (process.env.CP_AGENT_SDK_MODEL as 'haiku' | 'sonnet' | 'opus') ?? 'opus',
		defaultAllowedTools: process.env.CP_AGENT_SDK_ALLOWED_TOOLS?.split(','),
	};

	// Factory for the new AspClientBackend (uses public createAgentSpacesClient API)
	const createAspClientBackend = () =>
		new AspClientBackend({
			getProject: (projectId) => registry.getProject(projectId),
			getSession: (sessionId) => sessionRepo.getSession(sessionId),
			emitRexEvent: (projectId, event, runId, sessionId) => {
				getEventHub().emit(projectId, event, runId, sessionId);
				// Log events to session log (tool execution, messages, permissions, session runtime)
				if (sessionId && sessionLogManagerRef) {
					const loggableTypes = ['tool_execution_', 'message_', 'permission_', 'notice'];
					const isLoggable =
						loggableTypes.some((prefix) => event.type.startsWith(prefix)) ||
						isSessionRuntimeEvent(event);
					if (isLoggable) {
						sessionLogManagerRef.appendEvent(sessionId, event.type, runId, event);
					}
				}
			},
			updateContinuationKey: (sessionId, provider, continuationKey) =>
				sessionRepo.updateContinuationKey(sessionId, provider, continuationKey),
			clearContinuationKey: (sessionId) => sessionRepo.clearContinuationKey(sessionId),
			config: {
				aspHome: cfg.agentSpaces.aspHome,
				defaultHarness,
				defaultModel: agentSdkDefaults.defaultModel,
			},
		});

	// Register the ASP backend factory - handles all real agent backends
	log.info('cp.backend.asp-client', {
		message: 'Using AspClientBackend for ASP sessions',
		data: { aspHome: cfg.agentSpaces.aspHome, defaultHarness },
	});
	backendFactories.set('asp', createAspClientBackend);
	backendFactories.set(
		'playback',
		() =>
			new PlaybackSessionBackend(
				(projectId) => registry.getProject(projectId),
				getHookEventBus(),
				recordingsRepo,
			),
	);

	// Create the session backend router
	const sessionBackend = new SessionBackendRouter(
		(projectId) => registry.getProject(projectId),
		backendFactories,
		defaultBackend,
		(sessionId) => sessionRepo.getSession(sessionId),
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
		(projectId) => runsRef?.getRunSummaries(projectId) ?? [],
		(projectId) => runsRef?.getLastCompletedRunId(projectId),
		(projectId, event, runId, sessionId) =>
			runsRef?.onSessionEvent(projectId, event, runId, sessionId),
		{
			maxEventsPerSpace: cfg.eventHubMaxEventsPerSpace,
			maxEventAgeMs: cfg.eventHubMaxEventAgeMs,
			onPersistEvent: (projectId, seq, event, runId, sessionId) => {
				if (runId) {
					runEventsRepo.appendEvent({
						runId,
						projectId,
						sessionId,
						seq,
						eventType: event.type,
						payload: event,
					});
				}
			},
			getRunMeta: (runId) => runsRef?.getRunMeta(runId),
			// CP-5c: Session lookup for sessionRuntime in snapshots
			getSession: (sessionId) => sessionRepo.getSession(sessionId),
			getActiveProcessStatus: (sessionId) => {
				const session = sessionRepo.getSession(sessionId);
				if (session?.active?.harnessProcessId) {
					const process = harnessProcessRepo.getProcess(session.active.harnessProcessId);
					return process?.status;
				}
				return undefined;
			},
		},
	);
	// Set the lazy reference for session backends
	eventHubRef = eventHub;

	// Create harness process manager (CP-4: process lifecycle + runtime bindings)
	const harnessProcessManager = new HarnessProcessManager({
		harnessProcessRepo,
		sessionRepo,
		emitRexEvent: (projectId, event, runId, sessionId) => {
			eventHub.emit(projectId, event, runId, sessionId);
			// Log session runtime events to session log
			if (sessionId && sessionLogManagerRef && isSessionRuntimeEvent(event)) {
				sessionLogManagerRef.appendEvent(sessionId, event.type, runId, event);
			}
		},
	});
	harnessProcessManagerRef = harnessProcessManager;
	log.info('cp.harness_process_manager.init', {
		message: 'Harness process manager initialized',
	});

	const runs = new RunManager({
		session: sessionBackend,
		ledger,
		runHistory: runHistory ?? undefined,
		runOutputs,
		stateDir: cfg.stateDir,
		runtimePatches,
		sessionRepo,
		workItemEvents: workItemEventsRepo,
		getGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		getProject: (projectId) => registry.getProject(projectId),
		getSession: (sessionId) => sessionRepo.getSession(sessionId),
		emitEvent: (projectId, event, runId, sessionId) => {
			eventHub.emit(projectId, event, runId, sessionId);
			// Log events to session log (run lifecycle, tool execution, messages, session runtime)
			if (sessionId && sessionLogManagerRef) {
				const loggableTypes = ['run_', 'tool_execution_', 'message_', 'permission_'];
				const isLoggable =
					loggableTypes.some((prefix) => event.type.startsWith(prefix)) ||
					isSessionRuntimeEvent(event);
				if (isLoggable) {
					sessionLogManagerRef.appendEvent(sessionId, event.type, runId, event);
				}
			}
		},
		onRunOutputReady: (run, output) => {
			// Mirror outbound Discord agent responses to agentchat
			const conversation = run.input.conversation;
			if (conversation?.kind !== 'discord') return;

			// Find the binding to get agentId
			const bindings = registry.listBindingsForGateway(run.input.gatewayId);
			const binding = bindings.find(
				(b) =>
					b.projectId === run.projectId &&
					b.conversation.kind === 'discord' &&
					b.conversation.channelId === conversation.channelId,
			);
			if (!binding?.agentId) return;

			try {
				agentchatBridge.mirrorOutbound({
					projectId: run.projectId,
					content: output,
					runId: run.runId,
					agentId: binding.agentId,
					sessionId: run.sessionId,
				});
			} catch (err) {
				log.warn('cp.agentchat.mirror-outbound-error', {
					message: 'Failed to mirror outbound Discord response to agentchat',
					trace: { projectId: run.projectId, runId: run.runId },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
			}
		},
	});
	runsRef = runs;
	workItemRunsRef = runs;

	const heartbeatService = new HeartbeatService({
		heartbeatConfigs: heartbeatConfigRepo,
		systemEvents: systemEventsRepo,
		sessions: sessionRepo,
		runs,
		registry,
		gatewayServer,
		getProject: (projectId) => registry.getProject(projectId),
		defaultBackendKind: defaultBackend,
		enabled: cfg.heartbeatEnabled,
		defaultEvery: cfg.heartbeatDefaultEvery,
		defaultAckMaxChars: cfg.heartbeatAckMaxChars,
		busyRetryDelayMs: cfg.heartbeatBusyRetryDelayMs,
		wakeNowBusyMaxWaitMs: cfg.heartbeatWakeNowBusyMaxWaitMs,
		runTimeoutMs: cfg.cronJobTimeoutMs,
	});
	heartbeatService.start();

	const cronScheduler = new CronSchedulerService({
		cronJobs: cronJobsRepo,
		systemEvents: systemEventsRepo,
		sessions: sessionRepo,
		runs,
		heartbeat: heartbeatService,
		registry,
		gatewayServer,
		getProject: (projectId) => registry.getProject(projectId),
		defaultBackendKind: defaultBackend,
		interruptInFlight: (projectId, opts) => sessionBackend.interruptInFlight(projectId, opts),
		pollIntervalMs: cfg.cronPollIntervalMs,
		dueLimit: cfg.cronDueLimit,
		jobTimeoutMs: cfg.cronJobTimeoutMs,
		stuckRunMs: cfg.cronStuckRunMs,
		maxScheduleErrors: cfg.cronMaxScheduleErrors,
		errorBackoffBaseMs: cfg.cronErrorBackoffBaseMs,
		errorBackoffMaxMs: cfg.cronErrorBackoffMaxMs,
		sessionRetentionMs: cfg.cronSessionRetentionMs,
		reaperMinIntervalMs: cfg.cronReaperMinIntervalMs,
		webhookHostAllowlist: cfg.webhookHostAllowlist,
		webhookAllowPrivateIp: cfg.webhookAllowPrivateIp,
		defaultWebhookToken: cfg.cronWebhookToken,
	});
	if (cfg.cronEnabled) {
		cronScheduler.start();
	}

	// Ralph coordinator (Hannibal)
	if (runHistory) {
		const hannibal = new HannibalRalphCoordinator(
			{
				registry,
				projectRosters: projectRosterRepo,
				sessionRepo,
				runs,
				runHistory,
				specsRepo,
				ralphConfigs,
				ralphRuns,
				ralphIterations,
			},
			1000,
		);
		hannibal.start();
	} else {
		log.warn('cp.ralph.disabled', {
			message: 'Ralph coordinator disabled because runHistory is not enabled',
		});
	}

	// Agentchat delivery loop and turn triggering (spec section 7-8)
	const turnTrigger = new TurnTrigger({
		runManager: runs,
	});
	const agentchatInject = createInjectFunction({
		agentchatRepo,
		sessionRepo,
		turnTrigger,
		// Session creation dependencies for on-demand session creation
		projectRosters: projectRosterRepo,
		getProject: (projectId) => registry.getProject(projectId),
		// Sync agent metadata after session creation by re-syncing the roster
		syncAgentMetadata: (projectId, _memberId, _sessionId) => {
			// Re-sync roster to agents - this will update the agent's sessionId from the roster
			agentchatBridge.syncRosterToAgents(projectId);
		},
	});
	const deliveryLoop = new DeliveryLoop({
		agentchatRepo,
		inject: agentchatInject,
		pollIntervalMs: 1000, // Poll every 1 second
	});
	deliveryLoop.start();
	log.info('cp.agentchat.delivery-loop.start', {
		message: 'Agentchat delivery loop started',
		data: { pollIntervalMs: 1000 },
	});

	// User preference store (SQLite-only)
	const preferences: IPreferenceStore = new PreferenceStoreDb(sqliteState.db);

	// Session outputs repository (SQLite-only)
	const sessionOutputsRepo: ISessionOutputsRepository = new SessionOutputsRepositoryDb(
		sqliteState.db,
		cfg.stateDir,
	);
	log.info('cp.session_outputs.sqlite', {
		message: 'Using SQLite-backed session outputs repository',
	});

	// Session log manager - persists session events to JSONL files
	const sessionLogManager = new SessionLogManager(cfg.stateDir, sessionOutputsRepo);
	// Set the lazy reference for session callbacks
	sessionLogManagerRef = sessionLogManager;
	// Recover writers for any active sessions that have existing logs
	const activeSessions = sessionRepo.listSessions().filter((s) => s.status === 'active');
	sessionLogManager.recoverActiveSessionLogs(activeSessions);
	log.info('cp.session_logs.init', {
		message: 'Session log manager initialized',
		data: { recoveredWriters: sessionLogManager.getStats().activeWriters },
	});

	// Media repository (SQLite-only)
	const mediaRepo: IMediaRepository = new MediaRepositoryDb(sqliteState.db, cfg.stateDir);
	log.info('cp.media.sqlite', {
		message: 'Using SQLite-backed media repository',
	});

	const perms = new PermissionManager({
		registry,
		ledger,
		sendDelete: (ui) => gatewayServer.sendDelete(ui),
		permissionTimeoutMs: cfg.permissionTimeoutMs,
		getActiveRun: (projectId) => runs.getActiveRun(projectId),
		getActiveRunForSession: (projectId, sessionId) =>
			runs.getActiveRunForSession(projectId, sessionId),
		setRunStatus: (projectId, runId, status) => runs.setStatus(projectId, runId, status),
		isGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		recordApproval: (toolUseId, approved, source) =>
			runs.recordApproval(toolUseId, approved, source),
		emitEvent: (projectId, event, runId, sessionId) =>
			eventHub.emit(projectId, event, runId, sessionId),
	});

	// Unified hook event bus for external HTTP hooks and in-process backends
	const hookEventBus = new HookEventBus({
		registry,
		runs,
		perms,
		sessions,
		ledger,
		sessionRepo,
		sessionLogManager,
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
		void (async () => {
			// Resolve conversation from input or default
			const conversation = input.conversation ?? { kind: 'terminal' as const };

			// Get space to determine backend kind
			const space = registry.getProject(input.projectId);
			const backendKind = space?.sessionBackend?.kind ?? defaultBackend;

			// Handle commands before session resolution
			if (input.inputKind === 'command' && input.command) {
				const cmdName = input.command.name;

				// Handle /rex session clear - create new session and rebind
				if (cmdName === 'session-clear' || cmdName === 'session clear') {
					if (!space) {
						log.warn('cp.command.no-space', {
							message: 'Cannot clear session: space not found',
							trace: { projectId: input.projectId, gatewayId },
						});
						return;
					}

					// Get channelId from conversation for rebinding
					const channelId = conversation.kind === 'discord' ? conversation.channelId : undefined;

					// Create new session
					const newSession = sessionRepo.createAndRebind(input.projectId, backendKind, channelId);

					log.info('cp.session.clear', {
						message: 'Created new session via /rex session clear',
						trace: { projectId: input.projectId, gatewayId },
						data: { newSessionId: newSession.sessionId, channelId },
					});

					// Emit notice event about the new session
					eventHub.emit(
						input.projectId,
						{
							type: 'notice',
							level: 'info',
							message: `New session created: ${newSession.name ?? newSession.sessionId.slice(0, 8)}`,
							projectId: input.projectId,
						},
						undefined,
						newSession.sessionId,
					);

					return; // Command handled, don't enqueue as a run
				}

				// Unknown command - log and ignore
				log.warn('cp.command.unknown', {
					message: `Unknown command: ${cmdName}`,
					trace: { projectId: input.projectId, gatewayId },
				});
				return;
			}

			// Resolve session for this input
			let sessionId = input.sessionId;
			if (!sessionId && space) {
				const bindings = registry.listBindingsForGateway(gatewayId);
				const { session } = sessionRepo.resolveSession(
					input.projectId,
					conversation,
					bindings,
					backendKind,
				);
				sessionId = session.sessionId;
				// Touch session activity
				sessionRepo.touchSession(sessionId);
			}

			// Mirror inbound Discord messages to agentchat
			if (conversation.kind === 'discord') {
				try {
					agentchatBridge.mirrorInbound({
						projectId: input.projectId,
						content: input.content,
						source: {
							kind: 'discord',
							userId: conversation.userId,
							channelId: conversation.channelId,
						},
					});
				} catch (err) {
					log.warn('cp.agentchat.mirror-inbound-error', {
						message: 'Failed to mirror inbound Discord message to agentchat',
						trace: { projectId: input.projectId, gatewayId },
						err: { message: err instanceof Error ? err.message : String(err) },
					});
				}
			}

			const requestedDeliveryMode = input.deliveryMode ?? 'auto';
			const inputPreview =
				input.content.length > 160 ? `${input.content.slice(0, 157)}...` : input.content;
			const activeRun = sessionId
				? runs.getActiveRunForSession(input.projectId, sessionId)
				: undefined;

			if (sessionId) {
				eventHub.emit(
					input.projectId,
					{
						type: 'user_input_received',
						deliveryMode: requestedDeliveryMode,
						inputPreview,
					},
					activeRun?.runId,
					sessionId,
				);
			}

			// Interrupt-only in-flight behavior:
			// - active run + backend supports in-flight + mode is not queue_run => interrupt + queue input in-flight
			const wantsInFlight = requestedDeliveryMode !== 'queue_run';
			if (activeRun && sessionId && wantsInFlight) {
				const supportsInFlight = await sessionBackend.supportsInFlightInput(
					input.projectId,
					sessionId,
				);
				if (supportsInFlight) {
					try {
						eventHub.emit(
							input.projectId,
							{
								type: 'user_input_interrupt_requested',
								deliveryMode: 'interrupt',
								reason: 'user_input',
							},
							activeRun.runId,
							sessionId,
						);
						await sessionBackend.interruptInFlight(input.projectId, {
							sessionId,
							runId: activeRun.runId,
							reason: 'user_input',
						});
						eventHub.emit(
							input.projectId,
							{
								type: 'user_input_interrupt_applied',
								deliveryMode: 'interrupt',
								reason: 'user_input',
							},
							activeRun.runId,
							sessionId,
						);
						eventHub.emit(
							input.projectId,
							{
								type: 'user_input_queued_in_flight',
								deliveryMode: 'interrupt',
								inputPreview,
							},
							activeRun.runId,
							sessionId,
						);
						await sessionBackend.sendInFlightInput(input.projectId, input.content, {
							sessionId,
							runId: activeRun.runId,
							deliveryMode: 'interrupt',
							attachments: input.attachments,
							env: input.env,
						});
						eventHub.emit(
							input.projectId,
							{
								type: 'user_input_applied_in_flight',
								deliveryMode: 'interrupt',
								inputPreview,
							},
							activeRun.runId,
							sessionId,
						);
						return;
					} catch (error) {
						eventHub.emit(
							input.projectId,
							{
								type: 'user_input_rejected',
								deliveryMode: requestedDeliveryMode,
								reason: error instanceof Error ? error.message : String(error),
								inputPreview,
							},
							activeRun.runId,
							sessionId,
						);
					}
				}
			}

			// Fallback/default behavior: enqueue a new run
			const normalizedInput: NormalizedInput = {
				gatewayId,
				conversation,
				projectId: input.projectId,
				ui: input.ui ?? { gatewayId, kind: 'stream', id: 'main' },
				content: input.content,
				attachments: input.attachments,
				env: input.env,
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
		})().catch((error) => {
			log.error('cp.session.input.error', {
				message: 'Failed to process session input',
				trace: { projectId: input.projectId, gatewayId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
		});
	};

	gatewayHandlers.onSessionAction = (gatewayId, action) => {
		if (!action.runId) {
			log.warn('cp.session.action.missing_run', {
				message: 'Session action missing runId',
				trace: { projectId: action.projectId, gatewayId },
				data: { actionId: action.actionId },
			});
			return;
		}

		// Convert session action to GatewayAction and handle
		const gatewayAction: GatewayAction = {
			gatewayId,
			projectId: action.projectId,
			runId: action.runId,
			ui: action.ui ?? { gatewayId, kind: 'stream', id: 'main' },
			actionId: action.actionId,
			actor: action.actor,
			at: action.at,
		};
		perms.handleGatewayAction(gatewayAction);
	};

	app.use('/hooks', createHooksRouter({ hookEventBus, recordings, authToken: cfg.authToken }));
	app.use('/media', createMediaRouter({ authToken: cfg.authToken, stateDir: cfg.stateDir }));
	app.use(
		'/admin',
		createAdminRouter({
			registry,
			runs,
			runHistory: runHistory ?? undefined,
			recordingsRepo,
			sessionOutputsRepo,
			mediaRepo,
			ledger,
			authToken: cfg.authToken,
			stateDir: cfg.stateDir,
			gatewayServer,
			sessionRepo,
			eventHub,
			getConnectedGateways: () => gatewayServer.getConnectedGateways(),
			sessionBackends: sessionBackend,
			runtimePatches,
			wrkqIndex: undefined,
			projectRosters: projectRosterRepo,
			specsRepo,
			ralphConfigs,
			ralphRuns,
			ralphIterations,
			// Work-item dependencies
			workItems: workItemsRepo,
			workItemRoles: workItemRolesRepo,
			workItemLocks: workItemLocksRepo,
			workItemEvents: workItemEventsRepo,
			workItemCoordinator,
			workItemLockManager,
			workItemEventHub,
			cronJobsRepo,
			systemEventsRepo,
			heartbeatConfigRepo,
			cronScheduler,
			heartbeatService,
			// Agentchat dependencies
			agentchatBridge,
			agentchatRepo,
			// Run events repository
			runEvents: runEventsRepo,
			// Model registry for dynamic validation
			modelRegistry,
		}),
	);
	app.get('/sessions/:sessionId/events/stream', (req, res) => {
		handleSessionEventsStream(req, res, {
			authToken: cfg.authToken,
			eventHub,
			sessionRepo,
		});
	});
	const wrkqRouter = createWrkqRouter({
		registry,
		authToken: cfg.authToken,
		wrkqCli,
		actorDirectory: wrkqActorDirectory,
		writeQueue: wrkqWriteQueue,
		stateDir: cfg.stateDir,
		runs,
		runHistory: runHistory ?? undefined,
		sessionBackends: sessionBackend,
		sessionRepo,
		// Work-item integration
		workItems: workItemsRepo,
		workItemCoordinator,
	});
	app.use('/admin/wrkq', wrkqRouter);
	app.use('/admin/tasks', wrkqRouter);
	app.use('/browser', createBrowserRouter());
	app.use(
		'/debug',
		createDebugRouter({
			ledger,
			recordings,
			stateDir: cfg.stateDir,
			authToken: cfg.authToken,
			runs,
			gatewayServer,
			agentchatBridge,
		}),
	);
	app.use(
		'/api/terminal',
		createTerminalRouter({
			authToken: cfg.authToken,
			ghosttyClient,
			registry,
			wrkqCli,
			aspHome: cfg.agentSpaces.aspHome,
			sessionRepository: sessionRepo,
			sessionBackends: sessionBackend,
			defaultBackendKind: defaultBackend,
			harnessProcessManager,
			runManager: runs,
		}),
	);

	app.get('/health', (_req, res) => res.json({ ok: true }));

	// Global error handler - catches unhandled errors in route handlers
	// Must be defined after all other middleware/routes
	app.use(
		(err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
			log.error('http.error', {
				message: 'Unhandled error in request handler',
				err: {
					message: err.message,
					stack: err.stack,
					name: err.name,
				},
			});
			// Don't leak internal error details to clients
			res.status(500).json({ error: 'Internal server error' });
		},
	);

	server.listen(cfg.port, cfg.host, () => {
		log.info('cp.listening', {
			message: `Listening on http://${cfg.host}:${cfg.port}`,
			data: { host: cfg.host, port: cfg.port, wsPath: '/ws' },
		});
	});

	// Graceful shutdown handling
	let isShuttingDown = false;

	const shutdown = async (signal: string) => {
		if (isShuttingDown) {
			log.warn('cp.shutdown.duplicate', { message: 'Shutdown already in progress' });
			return;
		}
		isShuttingDown = true;

		log.info('cp.shutdown.start', {
			message: `Received ${signal}, starting graceful shutdown`,
			data: { signal },
		});

		// Stop accepting new connections
		server.close(() => {
			log.info('cp.shutdown.server-closed', { message: 'HTTP server closed' });
		});

		// Close all WebSocket connections gracefully
		gatewayServer.closeAll();

		// Stop the agentchat delivery loop
		deliveryLoop.stop();
		log.info('cp.shutdown.delivery-loop-stopped', { message: 'Agentchat delivery loop stopped' });

		// Stop cron scheduler loop
		cronScheduler.stop();
		log.info('cp.shutdown.cron-stopped', { message: 'Cron scheduler stopped' });

		// Stop heartbeat service loop
		heartbeatService.stop();
		log.info('cp.shutdown.heartbeat-stopped', { message: 'Heartbeat service stopped' });

		// Give active operations time to complete (max 10 seconds)
		const shutdownTimeout = setTimeout(() => {
			log.warn('cp.shutdown.timeout', {
				message: 'Shutdown timeout reached, forcing exit',
			});
			process.exit(1);
		}, 10000);

		try {
			// Wait a bit for in-flight requests to complete
			await new Promise((resolve) => setTimeout(resolve, 1000));

			log.info('cp.shutdown.complete', { message: 'Graceful shutdown complete' });
			clearTimeout(shutdownTimeout);
			process.exit(0);
		} catch (error) {
			log.error('cp.shutdown.error', {
				message: 'Error during shutdown',
				err: {
					message: error instanceof Error ? error.message : String(error),
				},
			});
			clearTimeout(shutdownTimeout);
			process.exit(1);
		}
	};

	process.on('SIGTERM', () => shutdown('SIGTERM'));
	process.on('SIGINT', () => shutdown('SIGINT'));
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
