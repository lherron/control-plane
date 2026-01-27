import { Command } from 'commander';
import { loadContext } from '../context.js';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson } from '../http.js';
import { formatOutput } from '../output.js';

/**
 * Server status response structure
 */
interface ServerStatus {
	status: string;
	uptime?: number;
	version?: string;
	[key: string]: unknown;
}

/**
 * Aggregated config for debug config command
 */
interface AggregatedConfig {
	context: {
		projectId?: string;
		savedAt?: number;
	} | null;
	environment: {
		CP_URL?: string;
		CP_TOKEN?: string;
		CP_PROJECT_ID?: string;
		ATEAM_ACTOR?: string;
	};
	server?: ServerStatus | { error: string };
}

/**
 * Ledger event structure (generic to support various event types)
 */
interface LedgerEvent {
	timestamp?: number;
	eventType?: string;
	runId?: string;
	personaName?: string;
	[key: string]: unknown;
}

/**
 * Redact a token to show only the first N characters
 * @param token - The token to redact
 * @param showChars - Number of characters to show (default: 8)
 * @returns Redacted token or undefined
 */
function redactToken(token: string | undefined, showChars = 8): string | undefined {
	if (!token) return undefined;
	if (token.length <= showChars) return token;
	return `${token.slice(0, showChars)}...`;
}

/**
 * Filter ledger events by run ID
 * @param events - Array of ledger events
 * @param runId - Run ID to filter by
 * @returns Filtered events
 */
function filterByRun(events: LedgerEvent[], runId: string): LedgerEvent[] {
	return events.filter((event) => event.runId === runId);
}

/**
 * Filter ledger events by persona name
 * @param events - Array of ledger events
 * @param personaName - Persona name to filter by
 * @returns Filtered events
 */
function filterByPersona(events: LedgerEvent[], personaName: string): LedgerEvent[] {
	return events.filter((event) => event.personaName === personaName);
}

/**
 * Creates the debug command group with all subcommands
 */
export function createDebugCommand(): Command {
	const debug = new Command('debug');
	debug.description('Debug commands (advanced, intentionally cordoned)');

	// ateam debug config
	debug
		.command('config')
		.description('Show aggregated config (CLI context + env vars + server status)')
		.action(async function (this: Command) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Load local context
				const context = await loadContext();

				// Gather environment variables
				const environment = {
					CP_URL: process.env.CP_URL,
					CP_TOKEN: redactToken(process.env.CP_TOKEN),
					CP_PROJECT_ID: process.env.CP_PROJECT_ID,
					ATEAM_ACTOR: process.env.ATEAM_ACTOR,
				};

				// Try to fetch server status
				let server: ServerStatus | { error: string };
				try {
					server = await fetchJson<ServerStatus>('/admin/status', {
						globalOpts,
					});
				} catch (error: unknown) {
					server = {
						error: `Failed to fetch server status: ${error instanceof Error ? error.message : String(error)}`,
					};
				}

				// Build aggregated config
				const config: AggregatedConfig = {
					context: context
						? {
								projectId: context.projectId,
								savedAt: context.savedAt,
							}
						: null,
					environment,
					server,
				};

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(config, format as 'json' | 'jsonl' | 'text' | 'table');
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error showing debug config: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam debug ledger
	debug
		.command('ledger')
		.description('Fetch and display ledger events with filtering')
		.option('--tail <n>', 'Number of entries to fetch', '200')
		.option('--run <runId>', 'Filter to specific run (client-side)')
		.option('--persona <personaName>', 'Filter to specific persona (client-side)')
		.action(async function (
			this: Command,
			options: { tail?: string; run?: string; persona?: string },
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Parse tail option
				const tail = options.tail ? Number.parseInt(options.tail, 10) : 200;
				if (Number.isNaN(tail) || tail <= 0) {
					throw new Error('--tail must be a positive number');
				}

				// Fetch ledger events from API
				let events = await fetchJson<LedgerEvent[]>('/debug/ledger', {
					globalOpts,
					query: { tail },
				});

				// Client-side filtering by run ID
				if (options.run) {
					events = filterByRun(events, options.run);
				}

				// Client-side filtering by persona name
				if (options.persona) {
					events = filterByPersona(events, options.persona);
				}

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(events, format as 'json' | 'jsonl' | 'text' | 'table');
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error fetching ledger: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return debug;
}
