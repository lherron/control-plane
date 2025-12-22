#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { AgentSDKBackend } from '@rex/session-agent-sdk';
import { PiSessionBackend } from '@rex/session-pi';
import { TmuxClaudeBackend } from '@rex/session-tmux-claude';
import type {
	GatewayAction,
	GatewaySessionAction,
	GatewaySessionInput,
	GatewaySessionSubscribe,
	NormalizedInput,
	SessionBackendKind,
} from '@rex/shared';
import { createLogger } from '@rex/shared';
import express from 'express';

const log = createLogger({ component: 'control-plane' });
import { createAdminRouter } from './admin-router.js';
import { loadConfig } from './config.js';
import { createDebugRouter } from './debug-router.js';
import { EventHub } from './event-hub.js';
import { GatewayServer } from './gateway-server.js';
import { HookEventBus } from './hook-event-bus.js';
import { createHooksRouter } from './hooks-router.js';
import { Ledger } from './ledger.js';
import { createMediaRouter } from './media-router.js';
import { PermissionManager } from './permission-manager.js';
import { RecordingsManager } from './recordings/manager.js';
import { RecordingsRepository } from './recordings/repository.js';
import { ProjectRegistry } from './registry.js';
import { RunManager } from './run-manager.js';
import { type SessionBackendFactory, SessionBackendRouter } from './session-backend-router.js';
import { MockSessionBackend } from './session-backends/mock.js';
import { PlaybackSessionBackend } from './session-backends/playback.js';
import { SessionObserver } from './session-observer.js';

async function main(): Promise<void> {
	const cfg = loadConfig();
	const app = express();
	app.use(express.json({ limit: '2mb' }));

	const registry = new ProjectRegistry(cfg.stateDir);
	await registry.load();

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
	backendFactories.set(
		'tmux-claude',
		() =>
			new TmuxClaudeBackend((projectId) => registry.getProject(projectId), {
				claudeCmd: process.env.REX_CLAUDE_CMD ? process.env.REX_CLAUDE_CMD.split(' ') : undefined,
			}),
	);
	backendFactories.set('mock', () => new MockSessionBackend());
	// agent-sdk factory uses lazy hookEventBus reference
	backendFactories.set(
		'agent-sdk',
		() =>
			new AgentSDKBackend(
				(projectId) => registry.getProject(projectId),
				{
					emitHook: (projectId, hook) => {
						recordings.recordHookIngress(
							projectId,
							'sdk',
							{
								hookRunId: `sdk-${randomUUID()}`,
								pid: process.pid,
								ts: Date.now(),
								host: os.hostname(),
							},
							hook,
						);
						getHookEventBus().emitHook(projectId, hook);
					},
					requestPermission: async (projectId, hook) => {
						const capturedAt = Date.now();
						const meta = {
							hookRunId: `sdk-${randomUUID()}`,
							pid: process.pid,
							ts: capturedAt,
							host: os.hostname(),
						};
						const decision = await getHookEventBus().requestPermission(projectId, hook);
						recordings.recordPermissionResponse(projectId, 'sdk', meta, hook, decision, {
							capturedAt,
						});
						return decision;
					},
					isToolAutoAllowed: (projectId, toolName) =>
						getHookEventBus().isToolAutoAllowed(projectId, toolName),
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
				(projectId) => registry.getProject(projectId),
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
				(projectId) => registry.getProject(projectId),
				{
					emitHook: (projectId, hook) => {
						recordings.recordHookIngress(
							projectId,
							'pi',
							{
								hookRunId: `pi-${randomUUID()}`,
								pid: process.pid,
								ts: Date.now(),
								host: os.hostname(),
							},
							hook,
						);
						getHookEventBus().emitHook(projectId, hook);
					},
					requestPermission: async (projectId, hook) => {
						const capturedAt = Date.now();
						const meta = {
							hookRunId: `pi-${randomUUID()}`,
							pid: process.pid,
							ts: capturedAt,
							host: os.hostname(),
						};
						const decision = await getHookEventBus().requestPermission(projectId, hook);
						recordings.recordPermissionResponse(projectId, 'pi', meta, hook, decision, {
							capturedAt,
						});
						return decision;
					},
					isToolAutoAllowed: (projectId, toolName) =>
						getHookEventBus().isToolAutoAllowed(projectId, toolName),
				},
				// Emit events directly to EventHub
				(projectId, event, runId) => getEventHub().emit(projectId, event, runId),
				{
					defaultModel: process.env.REX_PI_MODEL,
					defaultProvider: process.env.REX_PI_PROVIDER,
					defaultThinkingLevel:
						(process.env.REX_PI_THINKING_LEVEL as 'none' | 'low' | 'medium' | 'high') ?? 'none',
					stateDir: cfg.stateDir,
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
						: 'tmux-claude';

	// Create the session backend router
	const sessionBackend = new SessionBackendRouter(
		(projectId) => registry.getProject(projectId),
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
		(projectId) => runsRef?.getRunSummaries(projectId) ?? [],
		(projectId) => runsRef?.getLastCompletedRunId(projectId),
	);
	// Set the lazy reference for pi backend
	eventHubRef = eventHub;

	const runs = new RunManager({
		session: sessionBackend,
		ledger,
		getGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		getProject: (projectId) => registry.getProject(projectId),
		emitEvent: (projectId, event, runId) => eventHub.emit(projectId, event, runId),
	});
	runsRef = runs;

	const perms = new PermissionManager({
		registry,
		ledger,
		sendDelete: (ui) => gatewayServer.sendDelete(ui),
		permissionTimeoutMs: cfg.permissionTimeoutMs,
		getActiveRun: (projectId) => runs.getActiveRun(projectId),
		setRunStatus: (projectId, runId, status) => runs.setStatus(projectId, runId, status),
		isGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		recordApproval: (toolUseId, approved, source) =>
			runs.recordApproval(toolUseId, approved, source),
		emitEvent: (projectId, event, runId) => eventHub.emit(projectId, event, runId),
	});

	// Unified hook event bus for both tmux (HTTP) and agent-sdk (in-process) backends
	const hookEventBus = new HookEventBus({
		registry,
		runs,
		perms,
		sessions,
		ledger,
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
		// Convert session input to NormalizedInput and enqueue
		const normalizedInput: NormalizedInput = {
			gatewayId,
			conversation: { kind: 'terminal' }, // Default; could be enhanced
			projectId: input.projectId,
			ui: input.ui ?? { gatewayId, kind: 'stream', id: 'main' },
			content: input.content,
			attachments: input.attachments,
			metadata: input.metadata,
			receivedAt: Date.now(),
		};
		runs.enqueue(normalizedInput);
	};

	gatewayHandlers.onSessionAction = (gatewayId, action) => {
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
	app.use(createMediaRouter({ authToken: cfg.authToken, stateDir: cfg.stateDir }));
	app.use(
		'/admin',
		createAdminRouter({
			registry,
			runs,
			ledger,
			authToken: cfg.authToken,
			stateDir: cfg.stateDir,
			gatewayServer,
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
