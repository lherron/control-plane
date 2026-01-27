import { Command } from 'commander';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson } from '../http.js';
import { formatOutput } from '../output.js';
import { resolveProjectId } from '../resolve-project.js';

/**
 * Agent/Persona structure returned by the API
 */
interface Agent {
	agentId?: string;
	personaName?: string;
	[key: string]: unknown;
}

/**
 * Message structure
 */
interface Message {
	messageId?: string;
	content: string;
	kind?: string;
	toAgent?: string;
	fromAgent?: string;
	toPersona?: string;
	fromPersona?: string;
	timestamp?: string;
	meta?: Record<string, unknown>;
	[key: string]: unknown;
}

/**
 * Request body for sending messages
 */
interface SendMessageBody {
	content: string;
	kind?: string;
	toAgent?: string;
	fromAgent?: string;
	toPersona?: string;
	fromPersona?: string;
	triggerTurn?: boolean;
	meta?: Record<string, unknown>;
}

/**
 * Response from sync endpoint
 */
interface SyncResponse {
	success?: boolean;
	message?: string;
	[key: string]: unknown;
}

/**
 * Creates the chat command group with all subcommands
 */
export function createChatCommand(): Command {
	const chat = new Command('chat');
	chat.description('Manage agentchat messages and coordination');

	// chat sync - Ensure roster personas are registered/linked in agentchat
	chat
		.command('sync')
		.description('Ensure roster personas are registered/linked in agentchat (idempotent)')
		.action(async function (this: Command) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Make POST request to sync endpoint
				const result = await fetchJson<SyncResponse>(
					`/admin/projects/${projectId}/agentchat/sync`,
					{
						method: 'POST',
						globalOpts,
					},
				);

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(result, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error syncing agentchat: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// chat agents - List reachable agents/personas for the current project
	chat
		.command('agents')
		.description('List reachable agents/personas for the current project')
		.action(async function (this: Command) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Make GET request to agents endpoint
				const agents = await fetchJson<Agent[]>(`/admin/projects/${projectId}/agentchat/agents`, {
					globalOpts,
				});

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(agents, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error listing agents: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// chat send <personaName> - Send a message to a persona
	chat
		.command('send <personaName>')
		.description('Send a message to a persona')
		.requiredOption('--content <text>', 'Message content')
		.option('--trigger-turn', 'Trigger a turn for the persona')
		.option('--kind <kind>', 'Message kind')
		.option('--from <personaName>', 'Sender persona name')
		.action(async function (
			this: Command,
			personaName: string,
			options: {
				content: string;
				triggerTurn?: boolean;
				kind?: string;
				from?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Build request body
				const body: SendMessageBody = {
					content: options.content,
					toPersona: personaName,
				};

				// Add optional fields if provided
				if (options.kind) {
					body.kind = options.kind;
				}

				if (options.from) {
					body.fromPersona = options.from;
				}

				if (options.triggerTurn) {
					body.triggerTurn = true;
				}

				// Make POST request to messages endpoint
				const result = await fetchJson<Message>(`/admin/projects/${projectId}/agentchat/messages`, {
					method: 'POST',
					body,
					globalOpts,
				});

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(result, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error sending message: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// chat history <personaName> - Fetch bounded history with cursor
	chat
		.command('history <personaName>')
		.description('Fetch bounded history with cursor')
		.option('--limit <n>', 'Maximum number of messages to retrieve', '50')
		.option('--since <cursor>', 'Cursor for pagination (messages after this cursor)')
		.option('--kind <kind>', 'Filter by message kind')
		.action(async function (
			this: Command,
			personaName: string,
			options: {
				limit?: string;
				since?: string;
				kind?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Build query parameters
				const query: Record<string, string | number> = {
					limit: Number.parseInt(options.limit || '50', 10),
				};

				// Add personaName to query
				query.personaName = personaName;

				// Add optional query parameters if provided
				if (options.since) {
					query.after = options.since;
				}

				if (options.kind) {
					query.kind = options.kind;
				}

				// Make GET request to messages endpoint with query params
				const messages = await fetchJson<Message[]>(
					`/admin/projects/${projectId}/agentchat/messages`,
					{
						globalOpts,
						query,
					},
				);

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(messages, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error fetching history: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// chat watch - Watch for new messages (polling implementation)
	chat
		.command('watch')
		.description('Watch for new messages (polling implementation)')
		.option('--since <cursor>', 'Start watching from this cursor')
		.option('--interval <ms>', 'Poll interval in milliseconds', '2000')
		.action(async function (
			this: Command,
			options: {
				since?: string;
				interval?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Parse interval
				const pollInterval = Number.parseInt(options.interval || '2000', 10);
				let lastCursor = options.since;

				// Track if we've seen any errors
				let consecutiveErrors = 0;
				const maxConsecutiveErrors = 5;

				// Set up graceful shutdown on Ctrl+C
				let running = true;
				process.on('SIGINT', () => {
					running = false;
					if (!globalOpts.quiet) {
						console.error('\nStopping watch...');
					}
					process.exit(0);
				});

				if (!globalOpts.quiet) {
					console.error(`Watching for new messages (polling every ${pollInterval}ms)...`);
					if (lastCursor) {
						console.error(`Starting from cursor: ${lastCursor}`);
					}
					console.error('Press Ctrl+C to stop\n');
				}

				// Polling loop
				while (running) {
					try {
						// Build query parameters
						const query: Record<string, string | number> = {
							limit: 50, // Reasonable limit for polling
						};

						if (lastCursor) {
							query.after = lastCursor;
						}

						// Fetch new messages
						const messages = await fetchJson<Message[]>(
							`/admin/projects/${projectId}/agentchat/messages`,
							{
								globalOpts,
								query,
							},
						);

						// Reset error counter on success
						consecutiveErrors = 0;

						// Output new messages in JSONL format (one per line)
						if (messages && messages.length > 0) {
							for (const message of messages) {
								// Output as compact JSON, one per line
								console.log(JSON.stringify(message));

								// Update cursor to the latest message
								// Assume messages have a cursor field or use messageId
								if (message.messageId) {
									lastCursor = message.messageId;
								}
							}
						}

						// Wait for the next poll interval
						await new Promise((resolve) => setTimeout(resolve, pollInterval));
					} catch (error: unknown) {
						consecutiveErrors++;

						// Log error to stderr
						console.error(
							`Error polling messages: ${error instanceof Error ? error.message : String(error)}`,
						);

						// If too many consecutive errors, exit
						if (consecutiveErrors >= maxConsecutiveErrors) {
							console.error(`Too many consecutive errors (${maxConsecutiveErrors}). Exiting.`);
							process.exit(1);
						}

						// Wait before retrying
						await new Promise((resolve) => setTimeout(resolve, pollInterval));
					}
				}
			} catch (error: unknown) {
				console.error(
					`Error in watch command: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return chat;
}
