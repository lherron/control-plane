import { EventEmitter } from 'node:events';
import { parseEnvelope } from '@lherron/protocol';
import type { Envelope, GatewayHello } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import WebSocket from 'ws';
import { makeEnvelope } from './envelope.js';

const log = createLogger({ component: 'gateway-core' });

export interface RetryOptions {
	/** Maximum number of retry attempts (default: 10) */
	maxRetries?: number;
	/** Initial delay in ms before first retry (default: 1000) */
	initialDelayMs?: number;
	/** Maximum delay in ms between retries (default: 30000) */
	maxDelayMs?: number;
	/** Jitter factor 0-1 to randomize delays (default: 0.2) */
	jitter?: number;
}

export interface GatewayWsClientOptions {
	url: string;
	hello: GatewayHello;
	retry?: RetryOptions;
}

const DEFAULT_RETRY: Required<RetryOptions> = {
	maxRetries: 10,
	initialDelayMs: 1000,
	maxDelayMs: 30000,
	jitter: 0.2,
};

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function calculateBackoff(
	attempt: number,
	initialDelayMs: number,
	maxDelayMs: number,
	jitter: number,
): number {
	// Exponential backoff: delay = initialDelay * 2^attempt
	const exponentialDelay = initialDelayMs * 2 ** attempt;
	const cappedDelay = Math.min(exponentialDelay, maxDelayMs);
	// Add jitter: ±jitter% randomization
	const jitterAmount = cappedDelay * jitter * (Math.random() * 2 - 1);
	return Math.max(0, cappedDelay + jitterAmount);
}

export class GatewayWsClient extends EventEmitter {
	private ws: WebSocket | null = null;
	private openPromise: Promise<void> | null = null;
	private readonly retryOptions: Required<RetryOptions>;

	constructor(private readonly options: GatewayWsClientOptions) {
		super();
		this.retryOptions = { ...DEFAULT_RETRY, ...options.retry };
	}

	connect(): Promise<void> {
		if (this.openPromise) return this.openPromise;
		this.openPromise = this.connectWithRetry();
		return this.openPromise;
	}

	private async connectWithRetry(): Promise<void> {
		const { maxRetries, initialDelayMs, maxDelayMs, jitter } = this.retryOptions;

		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			try {
				await this.attemptConnect();
				return; // Success
			} catch (err) {
				const isRetryable = this.isRetryableError(err);
				const hasMoreAttempts = attempt < maxRetries;

				if (!isRetryable || !hasMoreAttempts) {
					throw err;
				}

				const delay = calculateBackoff(attempt, initialDelayMs, maxDelayMs, jitter);
				log.info('gw.ws.retry', {
					message: `Connection failed, retrying in ${Math.round(delay)}ms`,
					data: {
						attempt: attempt + 1,
						maxRetries,
						delayMs: Math.round(delay),
						error: err instanceof Error ? err.message : String(err),
					},
				});

				await sleep(delay);
			}
		}
	}

	private isRetryableError(err: unknown): boolean {
		if (!(err instanceof Error)) return false;
		const msg = err.message.toLowerCase();
		// Retry on connection refused, network unreachable, timeout
		return (
			msg.includes('econnrefused') ||
			msg.includes('enetunreach') ||
			msg.includes('etimedout') ||
			msg.includes('enotfound') ||
			msg.includes('econnreset')
		);
	}

	private attemptConnect(): Promise<void> {
		return new Promise((resolve, reject) => {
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
