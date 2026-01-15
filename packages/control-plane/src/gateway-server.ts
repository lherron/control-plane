import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import {
	BindingListSchema,
	type BindingUpsert,
	BindingUpsertSchema,
	type ControlPlaneDelete,
	type ControlPlaneError,
	type ControlPlaneHello,
	type ControlPlaneSend,
	type Envelope,
	type GatewayHello,
	GatewayHelloSchema,
	type GatewayId,
	type GatewaySessionAction,
	GatewaySessionActionSchema,
	type GatewaySessionInput,
	GatewaySessionInputSchema,
	type GatewaySessionSubscribe,
	GatewaySessionSubscribeSchema,
	type UiHandle,
	createLogger,
	parseEnvelope,
} from '@lherron/shared';
import WebSocket, { WebSocketServer } from 'ws';
import type { IProjectRepository } from './repository-interfaces.js';

const log = createLogger({ component: 'control-plane' });
let warnedLegacySpaceId = false;

export interface GatewayConnection {
	ws: WebSocket;
	gatewayId: GatewayId;
	kind: GatewayHello['kind'];
}

export class GatewayServer {
	private readonly wss: WebSocketServer;
	private readonly connections = new Map<GatewayId, GatewayConnection>();
	private readonly serverId = randomUUID();

	constructor(
		server: HttpServer,
		private readonly deps: {
			authToken: string;
			registry: IProjectRepository;
			onGatewayDisconnect?: (gatewayId: GatewayId) => void;
			// Session event handlers
			onSessionSubscribe: (gatewayId: GatewayId, subscribe: GatewaySessionSubscribe) => void;
			onSessionInput: (gatewayId: GatewayId, input: GatewaySessionInput) => void;
			onSessionAction: (gatewayId: GatewayId, action: GatewaySessionAction) => void;
		},
	) {
		this.wss = new WebSocketServer({ server, path: '/ws' });
		this.wss.on('connection', (ws) => this.onConnection(ws));
	}

	isConnected(gatewayId: GatewayId): boolean {
		return this.connections.has(gatewayId);
	}

	getConnectedGateways(): GatewayConnection[] {
		return [...this.connections.values()];
	}

	/**
	 * Close all WebSocket connections gracefully.
	 * Used during server shutdown.
	 */
	closeAll(): void {
		log.info('cp.ws.closeAll', {
			message: `Closing ${this.connections.size} gateway connections`,
			data: { count: this.connections.size },
		});
		for (const conn of this.connections.values()) {
			try {
				conn.ws.close(1001, 'server shutdown');
			} catch (error) {
				log.warn('cp.ws.closeAll.error', {
					message: 'Error closing gateway connection',
					trace: { gatewayId: conn.gatewayId },
					err: { message: error instanceof Error ? error.message : String(error) },
				});
			}
		}
		this.connections.clear();
	}

	sendToGateway(gatewayId: GatewayId, env: Envelope): void {
		const conn = this.connections.get(gatewayId);
		if (!conn) return;
		if (conn.ws.readyState !== WebSocket.OPEN) return;
		conn.ws.send(JSON.stringify(env));
	}

	sendMessage(
		gatewayId: GatewayId,
		channelId: string,
		content: string,
		threadId?: string,
	): boolean {
		if (!this.isConnected(gatewayId)) return false;
		const envId = randomUUID();
		const payload: ControlPlaneSend = { gatewayId, channelId, content, threadId };
		this.sendToGateway(gatewayId, {
			v: 1,
			id: envId,
			ts: Date.now(),
			type: 'cp.send',
			trace: { gatewayId },
			payload,
		});
		log.debug('cp.ws.tx.send', {
			message: 'Send message to gateway',
			trace: { gatewayId },
			data: { envId, channelId, threadId, len: content.length },
		});
		return true;
	}

	sendDelete(ui: UiHandle): void {
		const envId = randomUUID();
		const payload: ControlPlaneDelete = { ui };
		this.sendToGateway(ui.gatewayId, {
			v: 1,
			id: envId,
			ts: Date.now(),
			type: 'cp.delete',
			trace: { gatewayId: ui.gatewayId },
			payload,
		});
		log.debug('cp.ws.tx.delete', {
			message: 'Delete message sent',
			trace: { gatewayId: ui.gatewayId },
			data: { envId, uiId: ui.id },
		});
	}

	sendHello(gatewayId: GatewayId): void {
		const payload: ControlPlaneHello = {
			serverId: this.serverId,
			protocolVersion: 2,
			features: { hooksHttp: true, sidecar: true },
		};
		this.sendToGateway(gatewayId, {
			v: 1,
			id: randomUUID(),
			ts: Date.now(),
			type: 'cp.hello',
			trace: { gatewayId },
			payload,
		});

		this.sendToGateway(gatewayId, {
			v: 1,
			id: randomUUID(),
			ts: Date.now(),
			type: 'cp.bindings.snapshot',
			trace: { gatewayId },
			payload: { bindings: this.deps.registry.listBindingsForGateway(gatewayId) },
		});
	}

	private onConnection(ws: WebSocket): void {
		let authedGatewayId: string | null = null;

		log.debug('cp.ws.conn.open', { message: 'WebSocket connection opened' });

		const authTimer = setTimeout(() => {
			if (!authedGatewayId) {
				log.warn('cp.ws.conn.hello_missing', {
					message: 'Gateway did not send hello in time',
				});
				ws.close(4001, 'missing gateway.hello');
			}
		}, 5000);

		ws.on('message', (data) => {
			try {
				const parsed = JSON.parse(data.toString());
				const env = parseEnvelope(parsed);

				if (env.type === 'gateway.hello') {
					const hello = GatewayHelloSchema.parse(env.payload) as GatewayHello;
					if (hello.authToken !== this.deps.authToken) {
						log.warn('cp.ws.conn.auth_fail', {
							message: 'Gateway authentication failed',
							trace: { gatewayId: hello.gatewayId },
						});
						ws.close(4003, 'unauthorized');
						return;
					}
					clearTimeout(authTimer);
					authedGatewayId = hello.gatewayId;

					const existing = this.connections.get(hello.gatewayId);
					if (existing) {
						log.info('cp.ws.conn.replaced', {
							message: `Replacing existing connection for ${hello.gatewayId}`,
							trace: { gatewayId: hello.gatewayId },
						});
						existing.ws.close(4000, 'replaced');
					}
					this.connections.set(hello.gatewayId, {
						ws,
						gatewayId: hello.gatewayId,
						kind: hello.kind,
					});

					log.info('cp.ws.conn.authed', {
						message: `Gateway authenticated: ${hello.gatewayId}`,
						trace: { gatewayId: hello.gatewayId },
						data: { kind: hello.kind },
					});

					this.sendHello(hello.gatewayId);
					return;
				}

				if (!authedGatewayId) {
					log.warn('cp.ws.conn.auth_fail', {
						message: 'Message received before authentication',
					});
					ws.close(4003, 'unauthorized');
					return;
				}

				if (env.type === 'gateway.bindings.upsert') {
					const payload = BindingUpsertSchema.parse(env.payload) as BindingUpsert;
					this.deps.registry.upsertBinding(payload.binding);
					this.sendHello(payload.binding.gatewayId);
					return;
				}

				if (env.type === 'gateway.bindings.list') {
					BindingListSchema.parse(env.payload);
					this.sendHello(authedGatewayId);
					return;
				}

				// Session event protocol handlers
				if (env.type === 'gateway.session.subscribe') {
					const payload = GatewaySessionSubscribeSchema.parse(
						env.payload,
					) as GatewaySessionSubscribe & { spaceId?: string };
					if (!warnedLegacySpaceId && !payload.projectId && payload.spaceId) {
						warnedLegacySpaceId = true;
						log.warn('cp.ws.legacy_space_id', {
							message: 'spaceId is deprecated in gateway.session.subscribe; use projectId instead.',
							trace: { gatewayId: authedGatewayId },
						});
					}
					const projectId = payload.projectId ?? payload.spaceId;
					if (!projectId) {
						log.warn('cp.ws.subscribe.missing_project', {
							message: 'gateway.session.subscribe missing projectId/spaceId',
							trace: { gatewayId: authedGatewayId },
						});
						return;
					}
					this.deps.onSessionSubscribe(authedGatewayId, { ...payload, projectId });
					return;
				}

				if (env.type === 'gateway.session.input') {
					const payload = GatewaySessionInputSchema.parse(env.payload) as GatewaySessionInput & {
						spaceId?: string;
					};
					if (!warnedLegacySpaceId && !payload.projectId && payload.spaceId) {
						warnedLegacySpaceId = true;
						log.warn('cp.ws.legacy_space_id', {
							message: 'spaceId is deprecated in gateway.session.input; use projectId instead.',
							trace: { gatewayId: authedGatewayId },
						});
					}
					const projectId = payload.projectId ?? payload.spaceId;
					if (!projectId) {
						log.warn('cp.ws.input.missing_project', {
							message: 'gateway.session.input missing projectId/spaceId',
							trace: { gatewayId: authedGatewayId },
						});
						return;
					}
					this.deps.onSessionInput(authedGatewayId, { ...payload, projectId });
					return;
				}

				if (env.type === 'gateway.session.action') {
					const payload = GatewaySessionActionSchema.parse(env.payload) as GatewaySessionAction & {
						spaceId?: string;
					};
					if (!warnedLegacySpaceId && !payload.projectId && payload.spaceId) {
						warnedLegacySpaceId = true;
						log.warn('cp.ws.legacy_space_id', {
							message: 'spaceId is deprecated in gateway.session.action; use projectId instead.',
							trace: { gatewayId: authedGatewayId },
						});
					}
					const projectId = payload.projectId ?? payload.spaceId;
					if (!projectId) {
						log.warn('cp.ws.action.missing_project', {
							message: 'gateway.session.action missing projectId/spaceId',
							trace: { gatewayId: authedGatewayId },
						});
						return;
					}
					this.deps.onSessionAction(authedGatewayId, { ...payload, projectId });
					return;
				}
			} catch (error) {
				log.warn('cp.ws.rx.bad_request', {
					message: 'Invalid message from gateway',
					trace: { gatewayId: authedGatewayId ?? undefined },
					err: { message: error instanceof Error ? error.message : String(error) },
				});
				const payload: ControlPlaneError = {
					code: 'bad_request',
					message: error instanceof Error ? error.message : 'Invalid message',
				};
				ws.send(
					JSON.stringify({
						v: 1,
						id: randomUUID(),
						ts: Date.now(),
						type: 'cp.error',
						payload,
					} satisfies Envelope<ControlPlaneError>),
				);
			}
		});

		ws.on('close', (code, reason) => {
			clearTimeout(authTimer);
			log.info('cp.ws.conn.close', {
				message: `WebSocket closed: ${code} ${reason.toString()}`,
				trace: { gatewayId: authedGatewayId ?? undefined },
				data: { code, reason: reason.toString() },
			});
			if (!authedGatewayId) return;
			const existing = this.connections.get(authedGatewayId);
			if (existing?.ws === ws) {
				this.connections.delete(authedGatewayId);
				this.deps.onGatewayDisconnect?.(authedGatewayId);
			}
		});
	}
}
