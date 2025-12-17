#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { TmuxClaudeBackend } from '@rex/session-tmux-claude';
import type { GatewayAction, NormalizedInput, OobRequest, SessionBackend } from '@rex/shared';
import { NoopPiAgentAdapter, SidecarOrchestrator, SidecarWorker } from '@rex/sidecar';
import express from 'express';
import { createAdminRouter } from './admin-router.js';
import { loadConfig } from './config.js';
import { createDebugRouter } from './debug-router.js';
import { GatewayServer } from './gateway-server.js';
import { createHooksRouter } from './hooks-router.js';
import { Ledger } from './ledger.js';
import { PermissionManager } from './permission-manager.js';
import { ProjectRegistry } from './registry.js';
import { RunManager } from './run-manager.js';
import { MockSessionBackend } from './session-backends/mock.js';
import { SessionObserver } from './session-observer.js';

async function main(): Promise<void> {
	const cfg = loadConfig();
	const app = express();
	app.use(express.json({ limit: '2mb' }));

	const registry = new ProjectRegistry(cfg.stateDir);
	await registry.load();

	const ledger = new Ledger(cfg.ledgerSize);
	const sessions = new SessionObserver();

	const sessionBackend: SessionBackend =
		process.env.REX_SESSION_BACKEND === 'mock'
			? new MockSessionBackend()
			: new TmuxClaudeBackend((projectId) => registry.getProject(projectId), {
					claudeCmd: process.env.REX_CLAUDE_CMD ? process.env.REX_CLAUDE_CMD.split(' ') : undefined,
				});

	const server = http.createServer(app);
	const gatewayHandlers: {
		onGatewayInput: (input: NormalizedInput) => void | Promise<void>;
		onGatewayAction: (action: GatewayAction) => void;
	} = {
		onGatewayInput: () => {},
		onGatewayAction: () => {},
	};

	const gatewayServer = new GatewayServer(server, {
		authToken: cfg.authToken,
		registry,
		onGatewayInput: (input) => gatewayHandlers.onGatewayInput(input),
		onGatewayAction: (action) => gatewayHandlers.onGatewayAction(action),
	});

	const runs = new RunManager({
		session: sessionBackend,
		ledger,
		sendRender: (ui, frame, opts) => gatewayServer.sendRender(ui, frame, opts),
		getGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
		getProject: (projectId) => registry.getProject(projectId),
	});

	const perms = new PermissionManager({
		registry,
		ledger,
		sendRender: (ui, frame, opts) => gatewayServer.sendRender(ui, frame, opts),
		permissionTimeoutMs: cfg.permissionTimeoutMs,
		getActiveRun: (projectId) => runs.getActiveRun(projectId),
		setRunStatus: (projectId, runId, status) => runs.setStatus(projectId, runId, status),
		isGatewayConnected: (gatewayId) => gatewayServer.isConnected(gatewayId),
	});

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

	app.use(
		'/hooks',
		createHooksRouter({ registry, runs, perms, sessions, ledger, authToken: cfg.authToken }),
	);
	app.use(
		'/admin',
		createAdminRouter({ registry, runs, ledger, authToken: cfg.authToken, stateDir: cfg.stateDir, gatewayServer }),
	);
	app.use(
		'/debug',
		createDebugRouter({ ledger, stateDir: cfg.stateDir, authToken: cfg.authToken, runs, gatewayServer }),
	);

	app.get('/health', (_req, res) => res.json({ ok: true }));

	server.listen(cfg.port, cfg.host, () => {
		console.log(`[control-plane] listening on http://${cfg.host}:${cfg.port}`);
		console.log(`[control-plane] ws on ws://${cfg.host}:${cfg.port}/ws`);
	});
}

main().catch((error) => {
	console.error('[control-plane] fatal:', error);
	process.exit(1);
});
