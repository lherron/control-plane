#!/usr/bin/env node
/**
 * rex-session-viewer: Append-only diagnostic session observer.
 *
 * Connects to Rex control-plane over WebSocket, subscribes to session events,
 * and prints a readable, colorized, properly rendered markdown view to stdout.
 * Runs concurrently with other gateways and never sends input or approval actions.
 */

import { randomUUID } from 'node:crypto';
import { GatewayWsClient } from '@lherron/gateway-core';
import type {
	ControlPlaneSessionEvent,
	ControlPlaneSessionSubscribeAck,
	Envelope,
} from '@lherron/shared';
import { Command } from 'commander';
import { type DeltaPrinter, type PrinterOptions, createPrinter } from './printer.js';
import { type ViewerState, createInitialState, viewerReducer } from './state.js';

// ============================================================================
// Constants
// ============================================================================

const VERSION = '0.1.0';
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30000;
const BACKOFF_MULTIPLIER = 2;

// ============================================================================
// CLI
// ============================================================================

const program = new Command();

program
	.name('rex-session-viewer')
	.description(
		'Append-only diagnostic session viewer for Rex.\n\n' +
			'Connects to the control-plane, subscribes to session events,\n' +
			'and prints a readable, colorized view to stdout.',
	)
	.version(VERSION)
	.requiredOption('--project <id>', 'Project ID to observe')
	.option('--ws <url>', 'WebSocket URL', process.env.REX_CP_WS_URL || 'ws://localhost:5150')
	.option('--token <token>', 'Auth token', process.env.REX_TOKEN)
	.option('--attach <runId>', 'Attach to a specific run instead of watching')
	.option('--gateway-id <id>', 'Custom gateway ID')
	.option('--no-timestamps', 'Disable timestamps')
	.option('--no-ansi', 'Disable ANSI colors')
	.option('--width <n>', 'Terminal width override', (v) => Number.parseInt(v, 10))
	.option('--verbose', 'Show verbose event info (seq numbers, event types)')
	.option('--tool-output', 'Include tool output in display')
	.option(
		'--max-tool-output-lines <n>',
		'Max lines of tool output',
		(v) => Number.parseInt(v, 10),
		20,
	)
	.option('--stream-assistant', 'Stream assistant message updates in real-time')
	.option('--coalesce <ms>', 'Output coalescing window in ms', (v) => Number.parseInt(v, 10), 100)
	.option('--replay-last-run', 'Replay last completed run on connect (watch mode)')
	.action(main);

program.parse();

// ============================================================================
// Main
// ============================================================================

interface Options {
	project: string;
	ws: string;
	token?: string;
	attach?: string;
	gatewayId?: string;
	timestamps: boolean;
	ansi: boolean;
	width?: number;
	verbose: boolean;
	toolOutput: boolean;
	maxToolOutputLines: number;
	streamAssistant: boolean;
	coalesce: number;
	replayLastRun: boolean;
}

async function main(opts: Options): Promise<void> {
	// Check NO_COLOR env
	const noColor = process.env.NO_COLOR !== undefined;
	const noAnsi = !opts.ansi || noColor || !process.stdout.isTTY;

	// P1: Fail fast on missing auth
	if (!opts.token) {
		console.error('[session-viewer] ERROR: --token or REX_TOKEN is required');
		process.exit(1);
	}

	// P1: Validate WebSocket URL
	if (!opts.ws) {
		console.error('[session-viewer] ERROR: --ws or REX_CP_WS_URL is required');
		process.exit(1);
	}

	const printerOpts: Partial<PrinterOptions> = {
		timestamps: opts.timestamps,
		noAnsi,
		width: opts.width ?? process.stdout.columns ?? 80,
		verbose: opts.verbose,
		maxToolOutputLines: opts.maxToolOutputLines,
		coalesceMs: opts.coalesce,
	};
	// Only override defaults if explicitly set
	if (opts.toolOutput !== undefined) printerOpts.toolOutput = opts.toolOutput;
	if (opts.streamAssistant !== undefined) printerOpts.streamAssistant = opts.streamAssistant;

	const printer = createPrinter(printerOpts);
	const mode = opts.attach ? 'attach' : 'watch';
	const attachedRunId = opts.attach;
	const gatewayId = opts.gatewayId ?? `session-viewer-${randomUUID().slice(0, 8)}`;

	let state = createInitialState(mode, attachedRunId);
	let backoff = INITIAL_BACKOFF_MS;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let client: GatewayWsClient | null = null;
	let lastSeq = 0;

	// Print startup info (to stderr for clean stdout piping)
	if (!noAnsi) {
		console.error(`\x1b[2m[session-viewer] Connecting to ${opts.ws}\x1b[0m`);
		console.error(`\x1b[2m[session-viewer] Project: ${opts.project}\x1b[0m`);
		console.error(
			`\x1b[2m[session-viewer] Mode: ${mode}${attachedRunId ? ` (${attachedRunId})` : ''}\x1b[0m`,
		);
	} else {
		console.error(`[session-viewer] Connecting to ${opts.ws}`);
		console.error(`[session-viewer] Project: ${opts.project}`);
		console.error(`[session-viewer] Mode: ${mode}${attachedRunId ? ` (${attachedRunId})` : ''}`);
	}

	const connect = () => {
		client = new GatewayWsClient({
			url: opts.ws,
			hello: {
				gatewayId,
				kind: 'terminal',
				capabilities: {
					// Non-interactive capabilities
					supportsEdits: false,
					supportsButtons: false,
					supportsReactions: false,
					maxMessageChars: 100000,
				},
				authToken: opts.token,
			},
		});

		client.on('open', () => {
			logInfo('Connected, authenticating...', noAnsi);
		});

		client.on('cp.hello', () => {
			logInfo('Authenticated, subscribing...', noAnsi);
			backoff = INITIAL_BACKOFF_MS;

			// Build subscribe request
			const subscribeReq: Record<string, unknown> = {
				projectId: opts.project,
				mode,
				runId: attachedRunId,
				streamId: 'main',
				wantSnapshot: true,
			};

			// For reconnect, include since.seq
			if (lastSeq > 0) {
				subscribeReq.since = { seq: lastSeq };
			}
			// For initial connect in watch mode, optionally replay last completed run
			else if (mode === 'watch' && opts.replayLastRun) {
				subscribeReq.replayOnConnect = { scope: 'last_run_completed' };
			}

			client?.send('gateway.session.subscribe', subscribeReq);
		});

		client.on('cp.session.subscribe.ack', (env: Envelope) => {
			const ack = env.payload as ControlPlaneSessionSubscribeAck;
			logInfo(`Subscribed (seq: ${ack.snapshot?.seq ?? 0})`, noAnsi);

			// Apply snapshot
			if (ack.snapshot) {
				lastSeq = ack.snapshot.seq;
				state = viewerReducer(state, { type: 'APPLY_SNAPSHOT', snapshot: ack.snapshot });
				printer.update(state);
			}
		});

		client.on('cp.session.event', (env: Envelope) => {
			const payload = env.payload as ControlPlaneSessionEvent;

			// Track seq for reconnect
			if (payload.seq > lastSeq) {
				lastSeq = payload.seq;
			}

			// Verbose logging
			if (opts.verbose) {
				logInfo(
					`Event: ${payload.event.type} seq=${payload.seq} runId=${payload.runId ?? '-'}`,
					noAnsi,
				);
			}

			// Apply event to state
			state = viewerReducer(state, {
				type: 'EVENT',
				event: payload.event,
				runId: payload.runId,
				seq: payload.seq,
			});

			// Update printer
			printer.update(state);
		});

		client.on('close', ({ code, reason }: { code: number; reason: string }) => {
			logWarn(`Disconnected (code=${code}, reason=${reason})`, noAnsi);
			printer.flush();
			scheduleReconnect();
		});

		client.on('error', (err: Error) => {
			logError(`Connection error: ${err.message}`, noAnsi);
			scheduleReconnect();
		});

		client.connect().catch((err) => {
			logError(`Failed to connect: ${err.message}`, noAnsi);
			scheduleReconnect();
		});
	};

	const scheduleReconnect = () => {
		// P0: Guard against multiple reconnect timers
		if (reconnectTimer) {
			return;
		}

		if (client) {
			client.close();
			client = null;
		}

		// Reset printer state but preserve lastSeq
		printer.reset();
		state = createInitialState(mode, attachedRunId);

		logInfo(`Reconnecting in ${backoff}ms...`, noAnsi);

		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			connect();
		}, backoff);

		backoff = Math.min(backoff * BACKOFF_MULTIPLIER, MAX_BACKOFF_MS);
	};

	// Handle graceful shutdown
	const shutdown = () => {
		logInfo('Shutting down...', noAnsi);
		printer.flush();

		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}

		if (client) {
			client.close();
			client = null;
		}

		process.exit(0);
	};

	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);

	// Start connection
	connect();
}

// ============================================================================
// Helpers
// ============================================================================

// P1: All diagnostic logs go to stderr so stdout stays cleanly pipeable
function logInfo(msg: string, noAnsi: boolean): void {
	if (noAnsi) {
		console.error(`[session-viewer] ${msg}`);
	} else {
		console.error(`\x1b[2m[session-viewer] ${msg}\x1b[0m`);
	}
}

function logWarn(msg: string, noAnsi: boolean): void {
	if (noAnsi) {
		console.error(`[session-viewer] WARN: ${msg}`);
	} else {
		console.error(`\x1b[33m[session-viewer] ${msg}\x1b[0m`);
	}
}

function logError(msg: string, noAnsi: boolean): void {
	if (noAnsi) {
		console.error(`[session-viewer] ERROR: ${msg}`);
	} else {
		console.error(`\x1b[31m[session-viewer] ${msg}\x1b[0m`);
	}
}
