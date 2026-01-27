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

	// ateam run check <runId>
	run
		.command('check <runId>')
		.description('Check run health and recent outputs')
		.option('--last <n>', 'Number of recent outputs to show', '5')
		.action(async function (
			this: Command,
			runId: string,
			options: {
				last: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Parse and validate last option
				const last = Number.parseInt(options.last, 10);
				if (Number.isNaN(last) || last <= 0) {
					throw new Error('Invalid --last value (must be > 0)');
				}

				// Get run details
				const run = await fetchJson<Run>(`/admin/runs/${runId}`, {
					globalOpts,
				});

				// Determine health based on status
				let healthy: boolean | null = null;
				if (run.status === 'running' || run.status === 'awaiting_permission') {
					healthy = true;
				} else if (run.status === 'failed' || run.status === 'cancelled') {
					healthy = false;
				} else if (run.status === 'completed') {
					healthy = null;
				}

				// Determine last update time
				const lastUpdate = run.completedAt || run.lastHeartbeatAt || run.createdAt;

				// Get recent session outputs if sessionId is available
				let recentOutputs: unknown[] = [];
				if (run.sessionId) {
					try {
						const outputsResponse = await fetchJson<{
							outputs: Array<{
								outputId: string;
								sessionId: string;
								kind: string;
								createdAt: number;
								sizeBytes?: number;
								contentHash?: string;
							}>;
						}>('/admin/session-outputs', {
							query: {
								sessionId: run.sessionId,
								limit: last,
							},
							globalOpts,
						});
						recentOutputs = outputsResponse.outputs || [];
					} catch (error) {
						// If session outputs are not available, continue without them
						// This is acceptable as session outputs are optional diagnostic info
					}
				}

				// Build response
				const response = {
					runId: run.runId,
					status: run.status,
					healthy,
					lastUpdate,
					sessionId: run.sessionId,
					recentOutputs,
				};

				console.log(formatOutput(response, globalOpts.format));
			} catch (error: unknown) {
				console.error(
					`Error checking run: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam run follow - real-time event streaming
	run
		.command('follow <runId>')
		.description('Follow run events in real-time via SSE')
		.option('--render <mode>', 'Filter to specific event types (comma-separated)')
		.option('--format <format>', 'Output format (default: jsonl for streaming)', 'jsonl')
		.action(async function (
			this: Command,
			runId: string,
			options: {
				render?: string;
				format: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// First, get the run to extract sessionId
				const run = await fetchJson<Run>(`/admin/runs/${runId}`, {
					globalOpts,
				});

				// Check if run has a sessionId
				if (!run.sessionId) {
					console.error(`Error: Run ${runId} has no associated session`);
					process.exit(1);
				}

				const sessionId = run.sessionId;

				// Build base URL
				const baseUrl = (globalOpts.url || process.env.CP_URL || 'http://127.0.0.1:18420').replace(
					/\/$/,
					'',
				);

				// Parse URL to determine protocol
				const parsedUrl = new URL(baseUrl);
				const isHttps = parsedUrl.protocol === 'https:';

				// Import appropriate module
				const httpModule = await (isHttps ? import('node:https') : import('node:http'));

				// Build query string for event types filter
				let queryString = '';
				if (options.render) {
					const types = options.render.split(',').map((t) => t.trim());
					const params = new URLSearchParams();
					for (const type of types) {
						params.append('types', type);
					}
					queryString = `?${params.toString()}`;
				}

				// Build full path
				const streamPath = `/admin/sessions/${sessionId}/events/stream${queryString}`;

				// Track if we should continue streaming
				let shouldContinue = true;
				let reconnectAttempts = 0;
				const maxReconnectAttempts = 5;
				const reconnectDelayMs = 2000;

				// Handle Ctrl+C gracefully
				const cleanupHandler = () => {
					shouldContinue = false;
					process.exit(0);
				};
				process.on('SIGINT', cleanupHandler);
				process.on('SIGTERM', cleanupHandler);

				// Function to establish SSE connection
				const connectToStream = (): Promise<void> => {
					return new Promise((resolve, reject) => {
						// Build headers
						const headers: Record<string, string> = {
							Accept: 'text/event-stream',
							'Cache-Control': 'no-cache',
							Connection: 'keep-alive',
						};

						// Add authentication token
						const token = globalOpts.token || process.env.CP_TOKEN;
						if (token) {
							headers['x-cp-token'] = token;
						}

						// Add actor header if provided
						if (globalOpts.actor) {
							headers['x-cp-actor'] = globalOpts.actor;
						}

						// Create request options
						const requestOptions = {
							hostname: parsedUrl.hostname,
							port: parsedUrl.port || (isHttps ? 443 : 80),
							path: streamPath,
							method: 'GET',
							headers,
						};

						// Make the request
						const req = httpModule.request(requestOptions, (res) => {
							if (res.statusCode !== 200) {
								// Collect error response
								let errorBody = '';
								res.on('data', (chunk) => {
									errorBody += chunk.toString();
								});
								res.on('end', () => {
									reject(
										new Error(
											`SSE connection failed (${res.statusCode}): ${errorBody || res.statusMessage}`,
										),
									);
								});
								return;
							}

							// Reset reconnect attempts on successful connection
							reconnectAttempts = 0;

							// Buffer for incomplete lines
							let buffer = '';

							// Process incoming data
							res.on('data', (chunk: Buffer) => {
								// Add chunk to buffer
								buffer += chunk.toString();

								// Split by newlines
								const lines = buffer.split('\n');

								// Keep the last incomplete line in the buffer
								buffer = lines.pop() || '';

								// Process complete lines
								for (const line of lines) {
									// SSE format: lines starting with "data: " contain the actual data
									if (line.startsWith('data: ')) {
										const data = line.slice(6).trim(); // Remove "data: " prefix

										// Skip empty data lines
										if (!data) {
											continue;
										}

										try {
											// Parse the JSON event
											const event = JSON.parse(data);

											// Output based on format
											if (options.format === 'jsonl') {
												// Output as JSONL (one JSON object per line)
												console.log(JSON.stringify(event));
											} else if (options.format === 'json') {
												// Output as pretty JSON
												console.log(JSON.stringify(event, null, 2));
											} else {
												// Default to JSONL
												console.log(JSON.stringify(event));
											}
										} catch (err) {
											// If parsing fails, output raw data
											console.error(`Failed to parse SSE data: ${data}`);
										}
									}
									// Ignore other SSE fields (event:, id:, retry:, etc.)
								}
							});

							// Handle connection end
							res.on('end', () => {
								if (shouldContinue) {
									// Server closed connection, attempt reconnect
									reconnectAttempts++;
									if (reconnectAttempts <= maxReconnectAttempts) {
										setTimeout(() => {
											connectToStream().then(resolve).catch(reject);
										}, reconnectDelayMs);
									} else {
										reject(new Error(`Max reconnect attempts (${maxReconnectAttempts}) reached`));
									}
								} else {
									resolve();
								}
							});

							// Handle errors
							res.on('error', (err) => {
								reject(err);
							});
						});

						// Handle request errors
						req.on('error', (err) => {
							reject(err);
						});

						// Send the request
						req.end();
					});
				};

				// Start streaming
				await connectToStream();
			} catch (error: unknown) {
				console.error(
					`Error following run: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return run;
}
