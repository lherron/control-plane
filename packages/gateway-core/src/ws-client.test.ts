import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import { GatewayWsClient } from './ws-client.js';

/** Spin up a throwaway WS server on an ephemeral port. */
function createServer() {
	const server = http.createServer();
	const wss = new WebSocketServer({ server });
	const clients = new Set<WsSocket>();
	wss.on('connection', (ws) => {
		clients.add(ws);
		ws.on('close', () => clients.delete(ws));
	});

	return {
		wss,
		server,
		get clients() {
			return clients;
		},
		async listen(): Promise<number> {
			server.listen(0, '127.0.0.1');
			await once(server, 'listening');
			const addr = server.address();
			if (!addr || typeof addr === 'string') throw new Error('unexpected address');
			return addr.port;
		},
		close(): void {
			for (const c of clients) c.terminate();
			clients.clear();
			wss.close();
			server.closeAllConnections?.();
			server.close();
		},
	};
}

function makeClient(
	port: number,
	opts?: Partial<ConstructorParameters<typeof GatewayWsClient>[0]>,
) {
	return new GatewayWsClient({
		url: `ws://127.0.0.1:${port}`,
		hello: {
			gatewayId: 'test',
			kind: 'discord',
			capabilities: {
				supportsEdits: false,
				supportsButtons: false,
				supportsReactions: false,
				maxMessageChars: 2000,
			},
			authToken: '',
		},
		...opts,
	});
}

describe('GatewayWsClient auto-reconnect', () => {
	let srv: Awaited<ReturnType<typeof createServer>>;
	let port: number;
	let client: GatewayWsClient;

	beforeEach(async () => {
		srv = createServer();
		port = await srv.listen();
	});

	afterEach(() => {
		client?.close();
		srv?.close();
	});

	test('reconnects on abnormal close (code 1006)', async () => {
		client = makeClient(port, { autoReconnect: true, reconnectDelayMs: 100 });
		await client.connect();

		const openPromise = once(client, 'open');
		for (const c of srv.clients) c.terminate();

		await openPromise;
		assert.ok(true, 'reconnected after abnormal close');
	});

	test('does NOT reconnect on replaced close (code 4000)', async () => {
		client = makeClient(port, { autoReconnect: true, reconnectDelayMs: 100 });
		await client.connect();

		let reconnected = false;
		client.on('open', () => {
			reconnected = true;
		});

		for (const c of srv.clients) c.close(4000, 'replaced');

		await new Promise((r) => setTimeout(r, 300));
		assert.equal(reconnected, false, 'should not reconnect on code 4000');
	});

	test('does NOT reconnect on normal close (code 1000)', async () => {
		client = makeClient(port, { autoReconnect: true, reconnectDelayMs: 100 });
		await client.connect();

		let reconnected = false;
		client.on('open', () => {
			reconnected = true;
		});

		for (const c of srv.clients) c.close(1000, 'normal');

		await new Promise((r) => setTimeout(r, 300));
		assert.equal(reconnected, false, 'should not reconnect on code 1000');
	});

	test('does NOT reconnect after intentional close()', async () => {
		client = makeClient(port, { autoReconnect: true, reconnectDelayMs: 100 });
		await client.connect();

		let reconnected = false;
		client.on('open', () => {
			reconnected = true;
		});

		client.close();

		await new Promise((r) => setTimeout(r, 300));
		assert.equal(reconnected, false, 'should not reconnect after close()');
	});

	test('emits reconnecting and reconnected events', async () => {
		client = makeClient(port, { autoReconnect: true, reconnectDelayMs: 50 });
		await client.connect();

		const events: string[] = [];
		client.on('reconnecting', () => events.push('reconnecting'));
		client.on('reconnected', () => events.push('reconnected'));

		const reconnectedPromise = once(client, 'reconnected');
		for (const c of srv.clients) c.terminate();

		await reconnectedPromise;
		assert.deepEqual(events, ['reconnecting', 'reconnected']);
	});

	test('reconnected event reports correct attempt number', async () => {
		client = makeClient(port, { autoReconnect: true, reconnectDelayMs: 50 });
		await client.connect();

		const reconnectedPromise = once(client, 'reconnected');
		for (const c of srv.clients) c.terminate();
		const [data] = await reconnectedPromise;
		assert.equal(data.attempt, 1, 'first reconnect is attempt 1');

		// Second reconnect should also be attempt 1 (counter resets after success)
		await new Promise((r) => setTimeout(r, 30));
		const reconnectedPromise2 = once(client, 'reconnected');
		for (const c of srv.clients) c.terminate();
		const [data2] = await reconnectedPromise2;
		assert.equal(data2.attempt, 1, 'attempt resets after successful reconnect');
	});

	test('survives multiple consecutive disconnects', async () => {
		client = makeClient(port, { autoReconnect: true, reconnectDelayMs: 50 });
		await client.connect();

		for (let i = 0; i < 3; i++) {
			const reconnectedPromise = once(client, 'reconnected');
			await new Promise((r) => setTimeout(r, 30));
			for (const c of srv.clients) c.terminate();
			await reconnectedPromise;
		}
		assert.ok(true, 'survived 3 consecutive disconnects');
	});
});
