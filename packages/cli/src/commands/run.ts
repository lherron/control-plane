import type { Run, RunStatus } from '@lherron/shared';
import { Command } from 'commander';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson } from '../http.js';
import { formatOutput } from '../output.js';
import { resolveProjectId } from '../resolve-project.js';

/**
 * Parse key-value pairs from CLI options (e.g., --meta k=v)
 */
function parseKeyValuePairs(values: string[]): Record<string, string> {
	const result: Record<string, string> = {};
	for (const value of values) {
		const [key, ...rest] = value.split('=');
		if (!key || rest.length === 0) {
			throw new Error(`Invalid key=value pair: ${value}`);
		}
		result[key] = rest.join('=');
	}
	return result;
}

/**
 * Poll for run completion
 */
async function pollRunCompletion(
	runId: string,
	timeoutMs: number,
	globalOpts: GlobalOptions,
): Promise<Run> {
	const startTime = Date.now();
	const pollInterval = 2000; // 2 seconds

	while (Date.now() - startTime < timeoutMs) {
		const run = await fetchJson<Run>(`/admin/runs/${runId}`, {
			globalOpts,
		});

		// Check if run is in terminal state
		if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
			return run;
		}

		// Wait before next poll
		await new Promise((resolve) => setTimeout(resolve, pollInterval));
	}

	// Timeout reached
	throw new Error(`Run ${runId} did not complete within ${timeoutMs}ms`);
}

/**
 * Prompt for user confirmation
 */
async function promptConfirmation(message: string): Promise<boolean> {
	const readline = await import('node:readline');
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout,
	});

	return new Promise((resolve) => {
		rl.question(`${message} (y/N): `, (answer) => {
			rl.close();
			resolve(answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes');
		});
	});
}

/**
 * Creates the run command group with subcommands
 */
export function createRunCommand(): Command {
	const run = new Command('run').description('Manage and execute runs');

	// ateam run turn <personaName>
	run
		.command('turn <personaName>')
		.description('Start a new turn for a persona')
		.requiredOption('--prompt <text>', 'Prompt text for the turn')
		.option('--kind <string>', 'Run kind', 'turn')
		.option('--session-policy <policy>', 'Session policy: new|resume-or-new', 'resume-or-new')
		.option(
			'--meta <k=v>',
			'Metadata key-value pairs (repeatable)',
			(val, prev: string[]) => {
				return [...(prev || []), val];
			},
			[],
		)
		.option(
			'--env <k=v>',
			'Environment variables (repeatable)',
			(val, prev: string[]) => {
				return [...(prev || []), val];
			},
			[],
		)
		.option('--wait', 'Wait for run to complete')
		.option('--timeout-ms <n>', 'Timeout in milliseconds for --wait', '300000')
		.action(async function (
			this: Command,
			personaName: string,
			options: {
				prompt: string;
				kind: string;
				sessionPolicy: string;
				meta: string[];
				env: string[];
				wait?: boolean;
				timeoutMs: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Parse meta and env
				const meta = options.meta.length > 0 ? parseKeyValuePairs(options.meta) : undefined;
				const env = options.env.length > 0 ? parseKeyValuePairs(options.env) : undefined;

				// Build request body
				const body = {
					prompt: options.prompt,
					kind: options.kind,
					sessionPolicy: options.sessionPolicy,
					meta,
					env,
				};

				// Make request
				const response = await fetchJson<{
					runId: string;
					status: RunStatus;
					sessionId?: string;
				}>(`/admin/projects/${projectId}/roster/roles/${personaName}/turn`, {
					method: 'POST',
					body,
					globalOpts,
				});

				// If --wait, poll until complete
				if (options.wait) {
					const timeoutMs = Number.parseInt(options.timeoutMs, 10);
					if (Number.isNaN(timeoutMs) || timeoutMs <= 0) {
						throw new Error('Invalid timeout value');
					}

					const completedRun = await pollRunCompletion(response.runId, timeoutMs, globalOpts);

					const output = {
						runId: completedRun.runId,
						status: completedRun.status,
						sessionId: completedRun.sessionId,
						completedAt: completedRun.completedAt,
						finalOutput: completedRun.finalOutput,
					};

					console.log(formatOutput(output, globalOpts.format));
				} else {
					// Return immediate response
					console.log(formatOutput(response, globalOpts.format));
				}
			} catch (error: unknown) {
				console.error(
					`Error starting turn: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run list
	run
		.command('list')
		.description('List runs')
		.option('--status <status>', 'Filter by status')
		.option('--persona <personaName>', 'Filter by persona/role name')
		.option('--session-id <sessionId>', 'Filter by session ID')
		.option('--parent-run-id <parentRunId>', 'Filter by parent run ID')
		.option('--limit <n>', 'Limit number of results', '100')
		.option('--all-projects', 'Skip projectId filter')
		.action(async function (
			this: Command,
			options: {
				status?: string;
				persona?: string;
				sessionId?: string;
				parentRunId?: string;
				limit: string;
				allProjects?: boolean;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Build query params
				const query: Record<string, string | number | boolean | undefined> = {
					limit: Number.parseInt(options.limit, 10),
				};

				// Add projectId filter unless --all-projects is specified
				if (!options.allProjects) {
					const projectId = await resolveProjectId(globalOpts.project);
					query.projectId = projectId;
				}

				if (options.status) {
					query.status = options.status;
				}

				if (options.persona) {
					query.roleName = options.persona;
				}

				if (options.sessionId) {
					query.sessionId = options.sessionId;
				}

				if (options.parentRunId) {
					query.parentRunId = options.parentRunId;
				}

				// Make request
				const response = await fetchJson<{ runs: Run[] }>('/admin/runs', {
					query,
					globalOpts,
				});

				console.log(formatOutput(response.runs, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error listing runs: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run get <runId>
	run
		.command('get <runId>')
		.description('Get run details')
		.option('--view <view>', 'View mode: summary|full')
		.action(async function (
			this: Command,
			runId: string,
			options: {
				view?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Use view from option or global
				const view = options.view || globalOpts.view;

				// Make request
				const run = await fetchJson<Run>(`/admin/runs/${runId}`, {
					globalOpts,
				});

				console.log(formatOutput(run, globalOpts.format, view as 'summary' | 'full' | undefined));
			} catch (error: unknown) {
				console.error(
					`Error getting run: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run status <runId>
	run
		.command('status <runId>')
		.description('Get run status')
		.action(async function (this: Command, runId: string) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Make request
				const run = await fetchJson<Run>(`/admin/runs/${runId}`, {
					globalOpts,
				});

				// Extract only status fields
				const output = {
					runId: run.runId,
					status: run.status,
					updatedAt: run.completedAt || run.createdAt,
				};

				console.log(formatOutput(output, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error getting run status: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run wait <runId>
	run
		.command('wait <runId>')
		.description('Wait for run to complete (long-polling)')
		.option('--timeout-ms <n>', 'Timeout in milliseconds (max 300000)', '60000')
		.action(async function (
			this: Command,
			runId: string,
			options: {
				timeoutMs: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Parse and validate timeout
				const timeoutMs = Number.parseInt(options.timeoutMs, 10);
				if (Number.isNaN(timeoutMs) || timeoutMs <= 0 || timeoutMs > 300000) {
					throw new Error('Invalid timeout value (must be 1-300000ms)');
				}

				// Make long-polling request
				const run = await fetchJson<Run>(`/admin/runs/${runId}/wait`, {
					query: { timeoutMs },
					globalOpts,
				});

				console.log(formatOutput(run, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error waiting for run: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run cancel <runId>
	run
		.command('cancel <runId>')
		.description('Cancel a running run')
		.option('--yes', 'Skip confirmation prompt')
		.action(async function (
			this: Command,
			runId: string,
			options: {
				yes?: boolean;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Prompt for confirmation unless --yes is provided
				if (!options.yes) {
					const confirmed = await promptConfirmation(
						`Are you sure you want to cancel run ${runId}?`,
					);
					if (!confirmed) {
						console.log('Cancelled');
						return;
					}
				}

				// Make request
				const response = await fetchJson<{ success: boolean; runId: string; status: string }>(
					`/admin/runs/${runId}/cancel`,
					{
						method: 'POST',
						globalOpts,
					},
				);

				console.log(formatOutput(response, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error cancelling run: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run output <runId>
	run
		.command('output <runId>')
		.description('Get run output')
		.option('--format <format>', 'Output format: text|json')
		.action(async function (
			this: Command,
			runId: string,
			options: {
				format?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Make request to get run
				const run = await fetchJson<Run>(`/admin/runs/${runId}`, {
					globalOpts,
				});

				// Extract final output
				if (!run.finalOutput) {
					if (run.status === 'completed') {
						console.error('Run completed but has no output');
					} else {
						console.error(`Run has not completed (status: ${run.status})`);
					}
					process.exit(1);
				}

				// Format output based on format option
				const format = options.format || globalOpts.format || 'json';

				if (format === 'text') {
					// Print raw output
					console.log(run.finalOutput);
				} else {
					// Print structured output
					const output = {
						runId: run.runId,
						status: run.status,
						finalOutput: run.finalOutput,
						truncated: run.finalOutputTruncated,
					};
					console.log(formatOutput(output, format as 'json' | 'text' | undefined));
				}
			} catch (error: unknown) {
				console.error(
					`Error getting run output: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run events <runId>
	run
		.command('events <runId>')
		.description('Get run events')
		.option('--limit <n>', 'Limit number of events (max 1000)', '100')
		.option('--types <types>', 'Comma-separated event types to filter')
		.option('--offset <n>', 'Offset for pagination', '0')
		.action(async function (
			this: Command,
			runId: string,
			options: {
				limit: string;
				types?: string;
				offset: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Parse and validate limit
				const limit = Number.parseInt(options.limit, 10);
				if (Number.isNaN(limit) || limit <= 0 || limit > 1000) {
					throw new Error('Invalid limit value (must be 1-1000)');
				}

				// Parse offset
				const offset = Number.parseInt(options.offset, 10);
				if (Number.isNaN(offset) || offset < 0) {
					throw new Error('Invalid offset value (must be >= 0)');
				}

				// Build query params
				const query: Record<string, string | number | boolean | undefined> = {
					limit,
					offset,
				};

				if (options.types) {
					query.types = options.types;
				}

				// Make request
				const response = await fetchJson<{ events: unknown[] }>(`/admin/runs/${runId}/events`, {
					query,
					globalOpts,
				});

				console.log(formatOutput(response.events, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error getting run events: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run check - placeholder
	run
		.command('check <runId>')
		.description('Check run health (not yet implemented)')
		.action(async function (this: Command, runId: string) {
			console.error('Not yet implemented: run check');
			process.exit(1);
		});

	// ateam run follow - placeholder
	run
		.command('follow <runId>')
		.description('Follow run events in real-time (not yet implemented)')
		.action(async function (this: Command, runId: string) {
			console.error('Not yet implemented: run follow');
			process.exit(1);
		});

	return run;
}
