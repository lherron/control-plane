import { promises as fs } from 'node:fs';
import { Command } from 'commander';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson, fetchText } from '../http.js';
import { formatOutput } from '../output.js';
import { resolveProjectId } from '../resolve-project.js';

/**
 * Session output structure returned by the API
 */
interface SessionOutput {
	outputId: string;
	sessionId: string;
	kind: string;
	storageLocation?: string;
	checksum?: string;
	size?: number;
	createdAt: number;
	[key: string]: unknown; // Allow additional fields
}

/**
 * Response structure for outputs list
 */
interface OutputsListResponse {
	outputs: SessionOutput[];
	total?: number;
	[key: string]: unknown;
}

/**
 * Resolve sessionId from run or persona
 */
async function resolveSessionId(
	options: {
		run?: string;
		session?: string;
		persona?: string;
	},
	globalOpts: GlobalOptions,
): Promise<string | undefined> {
	// If explicit sessionId provided, use it
	if (options.session) {
		return options.session;
	}

	// If runId provided, fetch run and get sessionId
	if (options.run) {
		const run = await fetchJson<{ sessionId?: string }>(`/admin/runs/${options.run}`, {
			globalOpts,
		});
		if (!run.sessionId) {
			throw new Error(`Run ${options.run} has no sessionId`);
		}
		return run.sessionId;
	}

	// If persona provided, fetch from roster
	if (options.persona) {
		const projectId = await resolveProjectId(globalOpts.project);
		const response = await fetchJson<{
			roster: {
				members: Array<{ persona: string; session?: { activeSessionId: string | null } }>;
			} | null;
		}>(`/admin/projects/${projectId}/roster`, { globalOpts });

		const members = response.roster?.members ?? [];
		const member = members.find((m) => m.persona === options.persona);
		if (!member) {
			throw new Error(`Persona not found: ${options.persona}`);
		}
		if (!member.session?.activeSessionId) {
			throw new Error(`Persona ${options.persona} has no active session`);
		}
		return member.session.activeSessionId;
	}

	// No resolution needed
	return undefined;
}

/**
 * Creates the outputs command group with all subcommands
 */
export function createOutputsCommand(): Command {
	const outputs = new Command('outputs').description('Manage session outputs');

	// ateam outputs list
	outputs
		.command('list')
		.description('List session outputs')
		.option('--run <runId>', 'Filter by run ID (resolves to sessionId)')
		.option('--session <sessionId>', 'Filter by session ID')
		.option('--persona <personaName>', 'Filter by persona (resolves to sessionId from roster)')
		.option('--limit <n>', 'Limit number of results', '100')
		.option('--kind <kind>', 'Filter by output kind')
		.action(async function (
			this: Command,
			options: {
				run?: string;
				session?: string;
				persona?: string;
				limit: string;
				kind?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Resolve sessionId if needed
				const sessionId = await resolveSessionId(
					{
						run: options.run,
						session: options.session,
						persona: options.persona,
					},
					globalOpts,
				);

				// Build query params
				const query: Record<string, string | number | boolean | undefined> = {
					limit: Number.parseInt(options.limit, 10),
				};

				if (sessionId) {
					query.sessionId = sessionId;
				}

				if (options.kind) {
					query.kind = options.kind;
				}

				// Make request
				const response = await fetchJson<OutputsListResponse>('/admin/session-outputs', {
					query,
					globalOpts,
				});

				console.log(formatOutput(response.outputs || response, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error listing outputs: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam outputs get <outputId>
	outputs
		.command('get <outputId>')
		.description('Get session output metadata')
		.action(async function (this: Command, outputId: string) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Make request
				const output = await fetchJson<SessionOutput>(`/admin/session-outputs/${outputId}`, {
					globalOpts,
				});

				console.log(formatOutput(output, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error getting output: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam outputs cat <outputId>
	outputs
		.command('cat <outputId>')
		.description('Get session output content')
		.option('--out <file>', 'Write to file (default: stdout)')
		.action(async function (
			this: Command,
			outputId: string,
			options: {
				out?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Make request to get content
				const content = await fetchText(`/admin/session-outputs/${outputId}/content`, {
					globalOpts,
				});

				// Write to file or stdout
				if (options.out) {
					await fs.writeFile(options.out, content, 'utf-8');
					if (!globalOpts.quiet) {
						console.error(`Output written to ${options.out}`);
					}
				} else {
					// Write to stdout (no formatting needed, raw content)
					console.log(content);
				}
			} catch (error: unknown) {
				console.error(
					`Error getting output content: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return outputs;
}
