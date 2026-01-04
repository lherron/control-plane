#!/usr/bin/env node
/**
 * rex-text-viewer: Append-only diagnostic session observer.
 *
 * Connects to Rex control-plane over WebSocket, subscribes to session events,
 * and prints a readable, colorized, properly rendered markdown view to stdout.
 * Runs concurrently with other gateways and never sends input or approval actions.
 */

import { randomUUID } from 'node:crypto';
import * as readline from 'node:readline';
import { GatewayWsClient } from '@lherron/gateway-core';
import type {
	ControlPlaneSessionEvent,
	ControlPlaneSessionSubscribeAck,
	Envelope,
	ProjectConfig,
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
const BACKOFF_JITTER = 0.2;

// ============================================================================
// CLI
// ============================================================================

const program = new Command();

program
	.name('rex-text-viewer')
	.description(
		'Append-only diagnostic session viewer for Rex.\n\n' +
			'Connects to the control-plane, subscribes to session events,\n' +
			'and prints a readable, colorized view to stdout.',
	)
	.version(VERSION)
	.option('--project <id>', 'Project ID to observe')
	.option('--space <id>', 'Space ID to observe (deprecated)')
	.option('--ws <url>', 'WebSocket URL', process.env.CP_WS_URL || 'ws://localhost:5150')
	.option('--token <token>', 'Auth token', process.env.CP_TOKEN)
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
	.option('--final-only', 'Only print output when a run ends')
	.option('--stream <id>', 'Stream ID to subscribe to (default: main)', 'main')
	.option('--all-sessions', 'Subscribe to all sessions (main stream)')
	.option('--all-everything', 'Subscribe to all projects (spawns one viewer per project)')
	.option(
		'--cp-url <url>',
		'Control-plane HTTP base URL (required for --all-everything)',
		process.env.CP_URL,
	)
	.option('--prompt <text>', 'Start a new run with a prompt after connecting')
	.option('--interactive', 'Enable interactive prompt input')
	.option('--stream-assistant', 'Stream assistant message updates in real-time')
	.option('--coalesce <ms>', 'Output coalescing window in ms', (v) => Number.parseInt(v, 10), 100)
	.option('--replay-last-run', 'Replay last completed run on connect (watch mode)')
	.action(main);

program.parse();

// ============================================================================
// Main
// ============================================================================

interface Options {
	project?: string;
	space?: string;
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
	finalOnly: boolean;
	stream: string;
	allSessions: boolean;
	allEverything: boolean;
	cpUrl?: string;
	prompt?: string;
	interactive: boolean;
	streamAssistant: boolean;
	coalesce: number;
	replayLastRun: boolean;
}

interface ViewerOverrides {
	attach?: string;
	prompt?: string;
	interactive?: boolean;
	allSessions?: boolean;
	gatewayId?: string;
	prefix?: string;
}

interface ViewerHandle {
	shutdown: () => void;
}

async function main(opts: Options): Promise<void> {
	const noAnsi = getNoAnsi(opts);

	// P1: Fail fast on missing auth
	if (!opts.token) {
		console.error('[text-viewer] ERROR: --token or CP_TOKEN is required');
		process.exit(1);
	}

	// P1: Validate WebSocket URL
	if (!opts.ws) {
		console.error('[text-viewer] ERROR: --ws or CP_WS_URL is required');
		process.exit(1);
	}

	if (opts.allEverything) {
		if (opts.attach) {
			console.error('[text-viewer] ERROR: --attach is not supported with --all-everything');
			process.exit(1);
		}
		if (opts.prompt) {
			logWarn('Ignoring --prompt with --all-everything', noAnsi);
		}
		if (opts.interactive) {
			logWarn('Ignoring --interactive with --all-everything', noAnsi);
		}

		const cpUrl = opts.cpUrl || process.env.CP_URL;
		if (!cpUrl) {
			console.error('[text-viewer] ERROR: --cp-url or CP_URL is required for --all-everything');
			process.exit(1);
		}

		let projectIds: string[] = [];
		try {
			projectIds = await fetchProjectIds(cpUrl, opts.token);
		} catch (err) {
			logError(`Failed to list projects: ${(err as Error).message}`, noAnsi);
			process.exit(1);
		}
		if (projectIds.length === 0) {
			logWarn('No projects found; nothing to watch', noAnsi);
			return;
		}

		const baseGatewayId = opts.gatewayId ?? `text-viewer-all-${randomUUID().slice(0, 6)}`;
		const handles = projectIds.map((projectId) =>
			startViewerForProject(projectId, opts, {
				attach: undefined,
				prompt: undefined,
				interactive: false,
				allSessions: true,
				gatewayId: `${baseGatewayId}-${projectId.slice(0, 8)}`,
				prefix: buildProjectPrefix(projectId, noAnsi),
			}),
		);

		attachSignalHandlers(handles);
		return;
	}

	const project = opts.project ?? opts.space;
	if (!project) {
		console.error('[text-viewer] ERROR: --project or --space is required');
		process.exit(1);
	}

	const handle = startViewerForProject(project, opts);
	attachSignalHandlers([handle]);
}

function startViewerForProject(
	project: string,
	opts: Options,
	overrides: ViewerOverrides = {},
): ViewerHandle {
	const noAnsi = getNoAnsi(opts);
	const attach = overrides.attach ?? opts.attach;
	const prompt = overrides.prompt ?? opts.prompt;
	const interactive = overrides.interactive ?? opts.interactive;
	const allSessions = overrides.allSessions ?? opts.allSessions;
	const gatewayId = overrides.gatewayId ?? opts.gatewayId ?? `text-viewer-${randomUUID().slice(0, 8)}`;
	const prefix = overrides.prefix;

	const printerOpts: Partial<PrinterOptions> = {
		timestamps: opts.timestamps,
		noAnsi,
		width: opts.width ?? process.stdout.columns ?? 80,
		verbose: opts.verbose,
		maxToolOutputLines: opts.maxToolOutputLines,
		coalesceMs: opts.coalesce,
		finalOnly: opts.finalOnly,
		prefix,
	};
	// Only override defaults if explicitly set
	if (opts.toolOutput !== undefined) printerOpts.toolOutput = opts.toolOutput;
	if (opts.streamAssistant !== undefined) printerOpts.streamAssistant = opts.streamAssistant;

	let promptController: PromptController | null = null;
	let client: GatewayWsClient | null = null;
	const mode = attach ? 'attach' : 'watch';
	const attachedRunId = attach;
	const streamId = allSessions ? 'main' : opts.stream;
	const promptSessionId =
		allSessions || streamId === 'main' ? undefined : streamId;
	const promptLabel = buildPromptLabel(project, promptSessionId);

	let state = createInitialState(mode, attachedRunId);
	let backoff = INITIAL_BACKOFF_MS;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let lastSeq = 0;
	let promptSent = false;

	// Print startup info (to stderr for clean stdout piping)
	if (!noAnsi) {
		console.error(`\x1b[2m[text-viewer] Connecting to ${opts.ws}\x1b[0m`);
		console.error(`\x1b[2m[text-viewer] Project: ${project}\x1b[0m`);
		console.error(
			`\x1b[2m[text-viewer] Mode: ${mode}${attachedRunId ? ` (${attachedRunId})` : ''}\x1b[0m`,
		);
	} else {
		console.error(`[text-viewer] Connecting to ${opts.ws}`);
		console.error(`[text-viewer] Project: ${project}`);
		console.error(`[text-viewer] Mode: ${mode}${attachedRunId ? ` (${attachedRunId})` : ''}`);
	}

	if (interactive) {
		promptController = createPromptController(promptLabel, (line) => {
			if (!client) {
				promptController?.suspend();
				logWarn('Not connected yet; dropping input', noAnsi);
				promptController?.resume();
				return;
			}
			client.send('gateway.session.input', {
				projectId: project,
				content: line,
				...(promptSessionId ? { sessionId: promptSessionId } : {}),
			});
		});

		if (!promptController) {
			logWarn('Interactive mode requires a TTY; disabled', noAnsi);
		} else {
			printerOpts.onBeforeWrite = () => promptController?.suspend();
			printerOpts.onAfterWrite = () => promptController?.resume();
		}
	}

	const logInfoWithPrompt = (msg: string) => {
		promptController?.suspend();
		logInfo(msg, noAnsi);
		promptController?.resume();
	};

	const logWarnWithPrompt = (msg: string) => {
		promptController?.suspend();
		logWarn(msg, noAnsi);
		promptController?.resume();
	};

	const logErrorWithPrompt = (msg: string) => {
		promptController?.suspend();
		logError(msg, noAnsi);
		promptController?.resume();
	};

	const printer = createPrinter(printerOpts);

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
			retry: {
				// Disable internal retries; text-viewer owns reconnect backoff.
				maxRetries: 0,
			},
		});

		client.on('open', () => {
			logInfoWithPrompt('Connected, authenticating...');
		});

		client.on('cp.hello', () => {
			logInfoWithPrompt('Authenticated, subscribing...');
			backoff = INITIAL_BACKOFF_MS;

			// Build subscribe request
			const subscribeReq: Record<string, unknown> = {
				projectId: project,
				mode,
				runId: attachedRunId,
				streamId,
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
			logInfoWithPrompt(`Subscribed (seq: ${ack.snapshot?.seq ?? 0})`);

			// Apply snapshot
			if (ack.snapshot) {
				lastSeq = ack.snapshot.seq;
				state = viewerReducer(state, { type: 'APPLY_SNAPSHOT', snapshot: ack.snapshot });
				printer.update(state);
			}

			if (prompt && !promptSent) {
				promptSent = true;
				logInfoWithPrompt('Sending initial prompt...');
				client?.send('gateway.session.input', {
					projectId: project,
					content: prompt,
					...(promptSessionId ? { sessionId: promptSessionId } : {}),
				});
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
				logInfoWithPrompt(
					`Event: ${payload.event.type} seq=${payload.seq} runId=${payload.runId ?? '-'}`,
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
			logWarnWithPrompt(`Disconnected (code=${code}, reason=${reason})`);
			printer.flush();
			scheduleReconnect();
		});

		client.on('error', (err: Error) => {
			logErrorWithPrompt(`Connection error: ${err.message}`);
			scheduleReconnect();
		});

		client.connect().catch((err) => {
			logErrorWithPrompt(`Failed to connect: ${err.message}`);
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

		const jitter = backoff * BACKOFF_JITTER * (Math.random() * 2 - 1);
		const delayMs = Math.max(0, Math.round(backoff + jitter));
		logInfoWithPrompt(`Reconnecting in ${delayMs}ms...`);

		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			connect();
		}, delayMs);

		backoff = Math.min(backoff * BACKOFF_MULTIPLIER, MAX_BACKOFF_MS);
	};

	// Handle graceful shutdown
	const shutdown = () => {
		logInfoWithPrompt('Shutting down...');
		printer.flush();
		promptController?.close();

		if (reconnectTimer) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}

		if (client) {
			client.close();
			client = null;
		}
	};

	// Start connection
	connect();
	return { shutdown };
}

// ============================================================================
// Helpers
// ============================================================================

function getNoAnsi(opts: Options): boolean {
	const noColor = process.env.NO_COLOR !== undefined;
	return !opts.ansi || noColor || !process.stdout.isTTY;
}

function attachSignalHandlers(handles: ViewerHandle[]): void {
	const shutdown = () => {
		for (const handle of handles) {
			handle.shutdown();
		}
		process.exit(0);
	};

	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

function buildProjectPrefix(projectId: string, noAnsi: boolean): string {
	const label = `[${projectId}]`;
	if (noAnsi) return label;
	return `\x1b[2m${label}\x1b[0m`;
}

async function fetchProjectIds(cpUrl: string, token: string): Promise<string[]> {
	const baseUrl = cpUrl.replace(/\/$/, '');
	const res = await fetch(`${baseUrl}/admin/projects`, {
		headers: {
			'content-type': 'application/json',
			'x-cp-token': token,
		},
	});

	if (!res.ok) {
		const text = await res.text().catch(() => '');
		throw new Error(`GET /admin/projects failed (${res.status}): ${text}`);
	}

	const payload = (await res.json()) as ProjectConfig[] | { projects?: ProjectConfig[] };
	const projects = Array.isArray(payload) ? payload : payload.projects;
	if (!projects || !Array.isArray(projects)) {
		throw new Error('Unexpected /admin/projects response shape');
	}

	const ids = projects
		.map((project) => project?.projectId)
		.filter((id): id is string => typeof id === 'string' && id.length > 0);

	return Array.from(new Set(ids));
}

// P1: All diagnostic logs go to stderr so stdout stays cleanly pipeable
function logInfo(msg: string, noAnsi: boolean): void {
	if (noAnsi) {
		console.error(`[text-viewer] ${msg}`);
	} else {
		console.error(`\x1b[2m[text-viewer] ${msg}\x1b[0m`);
	}
}

function logWarn(msg: string, noAnsi: boolean): void {
	if (noAnsi) {
		console.error(`[text-viewer] WARN: ${msg}`);
	} else {
		console.error(`\x1b[33m[text-viewer] ${msg}\x1b[0m`);
	}
}

function logError(msg: string, noAnsi: boolean): void {
	if (noAnsi) {
		console.error(`[text-viewer] ERROR: ${msg}`);
	} else {
		console.error(`\x1b[31m[text-viewer] ${msg}\x1b[0m`);
	}
}

function buildPromptLabel(projectId: string, sessionId?: string): string {
	const sessionLabel = sessionId ? sessionId.slice(0, 8) : 'auto';
	return `[project:${projectId} session:${sessionLabel}] > `;
}

// ============================================================================
// Interactive Prompt
// ============================================================================

interface PromptController {
	suspend: () => void;
	resume: () => void;
	close: () => void;
}

function createPromptController(
	label: string,
	send: (line: string) => void,
): PromptController | null {
	if (!process.stdin.isTTY || !process.stderr.isTTY) return null;

	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stderr,
		terminal: true,
	});

	let closed = false;
	rl.setPrompt(label);
	rl.prompt();

	rl.on('line', (line) => {
		const trimmed = line.trim();
		if (trimmed.length > 0) {
			send(trimmed);
		}
		if (!closed) rl.prompt();
	});

	const suspend = () => {
		if (closed) return;
		readline.clearLine(process.stderr, 0);
		readline.cursorTo(process.stderr, 0);
	};

	const resume = () => {
		if (closed) return;
		rl.prompt(true);
	};

	const close = () => {
		if (closed) return;
		closed = true;
		rl.close();
	};

	return { suspend, resume, close };
}
