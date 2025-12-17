import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import {
	AckSchema,
	BindingListSchema,
	BindingUpsertSchema,
	GatewayActionSchema,
	GatewayHelloSchema,
	GatewayInputSchema,
	parseEnvelope,
} from '@rex/protocol';
import type {
	BindingUpsert,
	ControlPlaneError,
	ControlPlaneHello,
	ControlPlaneRender,
	ControlPlaneSend,
	Envelope,
	GatewayAction,
	GatewayHello,
	GatewayId,
	NormalizedInput,
	RenderFrame,
	UiHandle,
} from '@rex/shared';
import WebSocket, { WebSocketServer } from 'ws';
import type { ProjectRegistry } from './registry.js';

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
			registry: ProjectRegistry;
			onGatewayInput: (input: NormalizedInput) => void;
			onGatewayAction: (action: GatewayAction) => void;
		},
	) {
		this.wss = new WebSocketServer({ server, path: '/ws' });
		this.wss.on('connection', (ws) => this.onConnection(ws));
	}

	isConnected(gatewayId: GatewayId): boolean {
		return this.connections.has(gatewayId);
	}

	sendToGateway(gatewayId: GatewayId, env: Envelope): void {
		const conn = this.connections.get(gatewayId);
		if (!conn) return;
		if (conn.ws.readyState !== WebSocket.OPEN) return;
		conn.ws.send(JSON.stringify(env));
	}

	sendRender(ui: UiHandle, frame: RenderFrame, opts?: { mustAck?: boolean }): void {
		const payload: ControlPlaneRender = { ui, frame, mustAck: opts?.mustAck };
		this.sendToGateway(ui.gatewayId, {
			v: 1,
			id: randomUUID(),
			ts: Date.now(),
			type: 'cp.render',
			trace: {
				gatewayId: ui.gatewayId,
				projectId: frame.projectId,
				runId: frame.runId,
			},
			payload,
		});
	}

	sendMessage(gatewayId: GatewayId, channelId: string, content: string, threadId?: string): boolean {
		if (!this.isConnected(gatewayId)) return false;
		const payload: ControlPlaneSend = { gatewayId, channelId, content, threadId };
		this.sendToGateway(gatewayId, {
			v: 1,
			id: randomUUID(),
			ts: Date.now(),
			type: 'cp.send',
			trace: { gatewayId },
			payload,
		});
		return true;
	}

	sendHello(gatewayId: GatewayId): void {
		const payload: ControlPlaneHello = {
			serverId: this.serverId,
			protocolVersion: 1,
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
		const authTimer = setTimeout(() => {
			if (!authedGatewayId) ws.close(4001, 'missing gateway.hello');
		}, 5000);

		ws.on('message', (data) => {
			try {
				const parsed = JSON.parse(data.toString());
				const env = parseEnvelope(parsed);

				if (env.type === 'gateway.hello') {
					const hello = GatewayHelloSchema.parse(env.payload) as GatewayHello;
					if (hello.authToken !== this.deps.authToken) {
						ws.close(4003, 'unauthorized');
						return;
					}
					clearTimeout(authTimer);
					authedGatewayId = hello.gatewayId;

					const existing = this.connections.get(hello.gatewayId);
					if (existing) existing.ws.close(4000, 'replaced');
					this.connections.set(hello.gatewayId, {
						ws,
						gatewayId: hello.gatewayId,
						kind: hello.kind,
					});
					this.sendHello(hello.gatewayId);
					return;
				}

				if (!authedGatewayId) {
					ws.close(4003, 'unauthorized');
					return;
				}

				if (env.type === 'gateway.input') {
					const payload = GatewayInputSchema.parse(env.payload) as { input: NormalizedInput };
					this.deps.onGatewayInput(payload.input);
					return;
				}

				if (env.type === 'gateway.action') {
					const action = GatewayActionSchema.parse(env.payload) as GatewayAction;
					this.deps.onGatewayAction(action);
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

				if (env.type === 'cp.ack') {
					AckSchema.parse(env.payload);
					return;
				}
			} catch (error) {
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

		ws.on('close', () => {
			clearTimeout(authTimer);
			if (!authedGatewayId) return;
			const existing = this.connections.get(authedGatewayId);
			if (existing?.ws === ws) this.connections.delete(authedGatewayId);
		});
	}
}
