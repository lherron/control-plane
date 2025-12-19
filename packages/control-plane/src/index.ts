#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { AgentsSdkBackend } from '@rex/session-agents-sdk';
import { TmuxClaudeBackend } from '@rex/session-tmux-claude';
import type {
	GatewayAction,
	GatewaySubscribe,
	NormalizedInput,
	OobRequest,
	SessionBackendKind,
} from '@rex/shared';
import { createLogger } from '@rex/shared';
import { NoopPiAgentAdapter, SidecarOrchestrator, SidecarWorker } from '@rex/sidecar';
import express from 'express';

const log = createLogger({ component: 'control-plane' });
import { createAdminRouter } from './admin-router.js';
import { loadConfig } from './config.js';
import { createDebugRouter } from './debug-router.js';
import { GatewayServer } from './gateway-server.js';
import { HookEventBus } from './hook-event-bus.js';
import { createHooksRouter } from './hooks-router.js';
import { Ledger } from './ledger.js';
import { PermissionManager } from './permission-manager.js';
import { RecordingsManager } from './recordings/manager.js';
import { RecordingsRepository } from './recordings/repository.js';
import { ProjectRegistry } from './registry.js';
import { RenderHub } from './render-hub.js';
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
	// agents-sdk factory uses lazy hookEventBus reference
	backendFactories.set(
		'agents-sdk',
		() =>
			new AgentsSdkBackend(
				(projectId) => registry.getProject(projectId),
				{
					emitHook: (projectId, hook) => {
						recordings.recordHookIngress(projectId, 'sdk', {
							hookRunId: `sdk-${randomUUID()}`,
							pid: process.pid,
							ts: Date.now(),
							host: os.hostname(),
						}, hook);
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

	// Determine default backend from environment
	const defaultBackend: SessionBackendKind =
		process.env.REX_SESSION_BACKEND === 'mock'
			? 'mock'
			: process.env.REX_SESSION_BACKEND === 'agents-sdk'
				? 'agents-sdk'
				: process.env.REX_SESSION_BACKEND === 'playback'
					? 'playback'
				: 'tmux-claude';

	// Create the session backend router
	const sessionBackend = new SessionBackendRouter(
		(projectId) => registry.getProject(projectId),
		backendFactories,
		defaultBackend,
	);

	const server = http.createServer(app);
	const gatewayHandlers: {
		onGatewayInput: (input: NormalizedInput) => void | Promise<void>;
		onGatewayAction: (action: GatewayAction) => void;
		onGatewaySubscribe: (gatewayId: string, subscribe: GatewaySubscribe) => void;
		onGatewayDisconnect: (gatewayId: string) => void;
	} = {
		onGatewayInput: () => {},
		onGatewayAction: () => {},
		onGatewaySubscribe: () => {},
		onGatewayDisconnect: () => {},
	};

	// Lazy renderHub reference - will be set after GatewayServer is created
	let renderHubRef: RenderHub | null = null;

	const gatewayServer = new GatewayServer(server, {
		authToken: cfg.authToken,
		registry,
		onGatewayInput: (input) => gatewayHandlers.onGatewayInput(input),
		onGatewayAction: (action) => gatewayHandlers.onGatewayAction(action),
		onGatewaySubscribe: (gatewayId, subscribe) =>
			gatewayHandlers.onGatewaySubscribe(gatewayId, subscribe),
		onGatewayDisconnect: (gatewayId) => gatewayHandlers.onGatewayDisconnect(gatewayId),
	});

	// Create RenderHub for subscription-based render fanout
	const renderHub = new RenderHub((gatewayId, env) => gatewayServer.sendToGateway(gatewayId, env));
	renderHubRef = renderHub;

	// Wrapper that sends to origin gateway and broadcasts to subscribers
	const sendRenderWithBroadcast = (
		ui: Parameters<typeof gatewayServer.sendRender>[0],
		frame: Parameters<typeof gatewayServer.sendRender>[1],
		opts?: Parameters<typeof gatewayServer.sendRender>[2],
	) => {
		// Send to original gateway
		gatewayServer.sendRender(ui, frame, opts);
		// Broadcast to subscribers (they get rewritten UI handles)
		renderHub.broadcastRender(ui, frame, opts);
	};

	const runs = new RunManager({
		session: sessionBackend,
		ledger,
		sendRender: (ui, frame, opts) => sendRenderWithBroadcast(ui, frame, opts),
		getGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		getProject: (projectId) => registry.getProject(projectId),
	});

	const perms = new PermissionManager({
		registry,
		ledger,
		sendRender: (ui, frame, opts) => sendRenderWithBroadcast(ui, frame, opts),
		sendDelete: (ui) => gatewayServer.sendDelete(ui),
		permissionTimeoutMs: cfg.permissionTimeoutMs,
		getActiveRun: (projectId) => runs.getActiveRun(projectId),
		setRunStatus: (projectId, runId, status) => runs.setStatus(projectId, runId, status),
		isGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		recordApproval: (toolUseId, approved, source) => runs.recordApproval(toolUseId, approved, source),
	});

	// Unified hook event bus for both tmux (HTTP) and agents-sdk (in-process) backends
	const hookEventBus = new HookEventBus({
		registry,
		runs,
		perms,
		sessions,
		ledger,
	});
	// Set the lazy reference so agents-sdk backend can access it
	hookEventBusRef = hookEventBus;

	const sidecar = new SidecarOrchestrator(
		new SidecarWorker(new NoopPiAgentAdapter()),
		(projectId) => {
			const project = registry.getProject(projectId);
			if (!project) return undefined;
			return {
				projectRoot: project.rootDir,
				transcriptPath: sessions.getTranscriptPath(projectId),
			};
		},
	);

	gatewayHandlers.onGatewayInput = async (input) => {
		if (input.inputKind === 'command' && input.command?.name) {
			if (input.command.name === 'status') {
				try {
					const status = await sessionBackend.status(input.projectId);
					ledger.append({
						t: Date.now(),
						k: 'session',
						projectId: input.projectId,
						op: 'status',
						ok: status.healthy,
					});

					gatewayServer.sendRender(input.ui, {
						runId: 'oob',
						projectId: input.projectId,
						phase: 'final',
						title: 'Session status',
						blocks: [
							{
								t: 'kv',
								items: [
									{ k: 'healthy', v: String(status.healthy) },
									...(status.tmuxSession ? [{ k: 'tmuxSession', v: status.tmuxSession }] : []),
									...(status.claudeSessionId
										? [{ k: 'claudeSessionId', v: status.claudeSessionId }]
										: []),
									...(status.lastSeenAt ? [{ k: 'lastSeenAt', v: String(status.lastSeenAt) }] : []),
								],
							},
						],
						updatedAt: Date.now(),
					});
					return;
				} catch (error) {
					ledger.append({
						t: Date.now(),
						k: 'session',
						projectId: input.projectId,
						op: 'status',
						ok: false,
						reason: error instanceof Error ? error.message : 'unknown',
					});

					gatewayServer.sendRender(input.ui, {
						runId: 'oob',
						projectId: input.projectId,
						phase: 'error',
						title: 'Session status',
						blocks: [
							{
								t: 'markdown',
								md: error instanceof Error ? error.message : 'status failed',
							},
						],
						updatedAt: Date.now(),
					});
					return;
				}
			}

			const req: OobRequest = {
				id: randomUUID(),
				projectId: input.projectId,
				runId: undefined,
				source: { kind: 'gateway' },
				kind:
					input.command.name === 'restart'
						? 'restart_session'
						: input.command.name === 'status'
							? 'status'
							: input.command.name,
				payload: input.command,
				replyTo: input.ui,
				createdAt: Date.now(),
			};
			const outcome = await sidecar.submit(req);
			ledger.append({
				t: Date.now(),
				k: 'oob',
				projectId: req.projectId,
				id: req.id,
				kind: req.kind,
				ok: outcome.ok,
			});

			for (const effect of outcome.sideEffects ?? []) {
				if (effect.t === 'session.restart') {
					try {
						await sessionBackend.restart(effect.projectId, effect.reason);
						ledger.append({
							t: Date.now(),
							k: 'session',
							projectId: effect.projectId,
							op: 'restart',
							ok: true,
							reason: effect.reason,
						});
					} catch (error) {
						ledger.append({
							t: Date.now(),
							k: 'session',
							projectId: effect.projectId,
							op: 'restart',
							ok: false,
							reason: error instanceof Error ? error.message : 'unknown',
						});
					}
				}
			}

			gatewayServer.sendRender(input.ui, {
				runId: 'oob',
				projectId: input.projectId,
				phase: outcome.ok ? 'final' : 'error',
				blocks: [{ t: 'markdown', md: outcome.message ?? (outcome.ok ? 'ok' : 'error') }],
				updatedAt: Date.now(),
			});
			return;
		}

		runs.enqueue(input);
	};

	gatewayHandlers.onGatewayAction = (action) => {
		perms.handleGatewayAction(action);
	};

	gatewayHandlers.onGatewaySubscribe = (gatewayId, subscribe) => {
		renderHub.subscribe(gatewayId, subscribe);
	};

	gatewayHandlers.onGatewayDisconnect = (gatewayId) => {
		renderHub.unsubscribe(gatewayId);
	};

	app.use('/hooks', createHooksRouter({ hookEventBus, recordings, authToken: cfg.authToken }));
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
