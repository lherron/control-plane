#!/usr/bin/env node
/**
 * Ask evaiskills a question via CP WebSocket.
 * Usage: node scripts/ask-evaiskills.mjs
 */

import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';

const CP_URL = process.env.CP_WS_URL || 'ws://127.0.0.1:18420/ws';
const CP_TOKEN = process.env.CP_TOKEN || 'dev';
const PROJECT_ID = 'evaiskills';
const GATEWAY_ID = `script-${randomUUID().slice(0, 8)}`;

function makeEnvelope(type, payload, trace) {
	return {
		v: 1,
		id: randomUUID(),
		ts: Date.now(),
		type,
		trace,
		payload,
	};
}

function send(ws, type, payload, trace) {
	const env = makeEnvelope(type, payload, trace);
	ws.send(JSON.stringify(env));
	return env;
}

async function main() {
	const question = process.argv[2] || 'what skills are being managed in the project';
	console.log(`Connecting to ${CP_URL}...`);
	console.log(`Project: ${PROJECT_ID}`);
	console.log(`Question: ${question}\n`);

	const ws = new WebSocket(CP_URL);
	let assistantText = '';
	let runId = null;

	ws.on('open', () => {
		console.log('Connected, sending gateway.hello...');
		send(ws, 'gateway.hello', {
			gatewayId: GATEWAY_ID,
			kind: 'terminal',
			capabilities: {
				supportsEdits: true,
				supportsButtons: true,
				supportsReactions: false,
				maxMessageChars: 10000,
			},
			authToken: CP_TOKEN,
		});
	});

	ws.on('message', (data) => {
		const env = JSON.parse(data.toString());
		const { type, payload } = env;

		switch (type) {
			case 'cp.hello':
				console.log('Received cp.hello, subscribing to session events...');
				send(ws, 'gateway.session.subscribe', {
					projectId: PROJECT_ID,
					mode: 'watch',
					streamId: 'main',
					wantSnapshot: false,
				});
				break;

			case 'cp.session.subscribe.ack':
				console.log('Subscribed, sending input...\n');
				console.log('─'.repeat(60));
				send(ws, 'gateway.session.input', {
					projectId: PROJECT_ID,
					content: question,
					conversation: {
						kind: 'terminal',
						channelId: 'script',
					},
				});
				break;

			case 'cp.session.event': {
				const event = payload.event;
				runId = payload.runId || runId;
				const DEBUG = process.env.DEBUG === '1';

				if (DEBUG) {
					console.log('\n[DEBUG event]', event.type, JSON.stringify(event).slice(0, 200));
				}

				switch (event.type) {
					case 'run_queued':
						process.stdout.write('[queued] ');
						break;
					case 'run_started':
						process.stdout.write('[started]\n');
						break;
					case 'agent_start':
						if (event.sessionId) {
							console.log(`[sessionId: ${event.sessionId}]`);
						}
						break;
					case 'agent_end':
						if (event.sdkSessionId) {
							console.log(
								`[sdkSessionId: ${event.sdkSessionId}] (use: claude -r ${event.sdkSessionId})`,
							);
						}
						break;
					case 'message_start':
						// agent-sdk sends full content in message_start
						if (event.message?.role === 'assistant' && event.message?.content) {
							process.stdout.write(event.message.content);
							assistantText += event.message.content;
						}
						break;
					case 'message_update':
						// pi backend uses textDelta for streaming
						if (event.textDelta) {
							process.stdout.write(event.textDelta);
							assistantText += event.textDelta;
						}
						break;
					case 'content_block_delta':
						// agent-sdk uses content_block_delta for streaming text
						if (event.delta?.type === 'text_delta' && event.delta?.text) {
							process.stdout.write(event.delta.text);
							assistantText += event.delta.text;
						}
						break;
					case 'message_end':
						// Message complete - only print if we didn't get it in message_start
						if (event.message?.role === 'assistant' && event.message?.content && !assistantText) {
							process.stdout.write(event.message.content);
							assistantText = event.message.content;
						}
						break;
					case 'tool_execution_start':
						process.stdout.write(`\n[tool: ${event.toolName}] `);
						break;
					case 'tool_execution_end':
						process.stdout.write('[done]\n');
						break;
					case 'run_completed':
						console.log(`\n${'─'.repeat(60)}`);
						console.log('\nRun completed.');
						ws.close();
						break;
					case 'run_failed':
						console.log(`\n${'─'.repeat(60)}`);
						console.error('\nRun failed:', event.error || 'unknown error');
						ws.close();
						process.exit(1);
						break;
				}
				break;
			}

			case 'cp.error':
				console.error('CP error:', payload);
				ws.close();
				process.exit(1);
				break;
		}
	});

	ws.on('error', (err) => {
		console.error('WebSocket error:', err.message);
		process.exit(1);
	});

	ws.on('close', (code, reason) => {
		if (code !== 1000) {
			console.log(`\nConnection closed: ${code} ${reason}`);
		}
	});
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
