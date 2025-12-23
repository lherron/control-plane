import { EventEmitter } from 'node:events';
import { parseEnvelope } from '@lherron/protocol';
import type { Envelope, GatewayHello } from '@lherron/shared';
import WebSocket from 'ws';
import { makeEnvelope } from './envelope.js';

export interface GatewayWsClientOptions {
	url: string;
	hello: GatewayHello;
}

export class GatewayWsClient extends EventEmitter {
	private ws: WebSocket | null = null;
	private openPromise: Promise<void> | null = null;

	constructor(private readonly options: GatewayWsClientOptions) {
		super();
	}

	connect(): Promise<void> {
		if (this.openPromise) return this.openPromise;

		this.openPromise = new Promise((resolve, reject) => {
			const ws = new WebSocket(this.options.url);
			this.ws = ws;

			ws.on('open', () => {
				this.sendEnvelope(makeEnvelope('gateway.hello', this.options.hello));
				this.emit('open');
				resolve();
			});

			ws.on('message', (data) => {
				try {
					const parsed = JSON.parse(data.toString());
					const env = parseEnvelope(parsed);
					this.emit('envelope', env);
					this.emit(env.type, env);
				} catch (error) {
					this.emit('error', error);
				}
			});

			ws.on('close', (code, reason) => {
				this.emit('close', { code, reason: reason.toString() });
				this.ws = null;
				this.openPromise = null;
			});

			ws.on('error', (err) => {
				this.emit('error', err);
				reject(err);
			});
		});

		return this.openPromise;
	}

	close(): void {
		this.ws?.close();
		this.ws = null;
		this.openPromise = null;
	}

	send<T extends object>(type: string, payload: T, trace?: Envelope['trace']): void {
		this.sendEnvelope(makeEnvelope(type, payload, trace));
	}

	sendEnvelope(env: Envelope): void {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		this.ws.send(JSON.stringify(env));
	}
}
