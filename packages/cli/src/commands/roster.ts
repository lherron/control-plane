import * as fs from 'node:fs/promises';
import * as readline from 'node:readline/promises';
import { Command } from 'commander';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson } from '../http.js';
import { formatOutput } from '../output.js';
import { resolveProjectId } from '../resolve-project.js';

/**
 * Roster member structure returned by the API
 */
interface RosterMember {
	memberId: string;
	roleName: string;
	modelId?: string;
	backend?: 'asp' | 'mock' | 'playback';
	harnessId?: string;
	state?: 'active' | 'paused' | 'retired';
	[key: string]: unknown; // Allow additional fields
}

/**
 * Request body for roster updates
 */
interface RosterUpdateBody {
	memberId: string;
	modelId?: string;
	backend?: 'asp' | 'mock' | 'playback';
	harnessId?: string;
	state?: 'active' | 'paused' | 'retired';
	[key: string]: unknown; // Allow additional fields from --data
}

/**
 * Prompt user for confirmation
 * @param message - The confirmation message
 * @returns true if user confirms, false otherwise
 */
async function confirm(message: string): Promise<boolean> {
	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout,
	});

	try {
		const answer = await rl.question(`${message} (y/N): `);
		return answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes';
	} finally {
		rl.close();
	}
}

/**
 * Fetch the full roster for a project
 */
async function fetchRoster(projectId: string, globalOpts: GlobalOptions): Promise<RosterMember[]> {
	const roster = await fetchJson<RosterMember[]>(`/admin/projects/${projectId}/roster`, {
		globalOpts,
	});
	return roster;
}

/**
 * Find a roster member by personaName (memberId)
 */
async function findRosterMember(
	projectId: string,
	personaName: string,
	globalOpts: GlobalOptions,
): Promise<RosterMember | null> {
	const roster = await fetchRoster(projectId, globalOpts);
	const member = roster.find((m) => m.memberId === personaName);
	return member || null;
}

/**
 * Creates the roster command group with all subcommands
 */
export function createRosterCommand(): Command {
	const roster = new Command('roster').description('Manage project roster (team members)');

	// roster list - List all roster members
	roster
		.command('list')
		.description('List all roster members')
		.option('--role <roleName>', 'Filter by role name')
		.option('--state <state>', 'Filter by state (active|paused|retired)')
		.option('--view <view>', 'Detail level: summary|full', 'summary')
		.action(async function (
			this: Command,
			options: { role?: string; state?: string; view?: string },
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Fetch roster
				let roster = await fetchRoster(projectId, globalOpts);

				// Apply client-side filtering
				if (options.role) {
					roster = roster.filter((m) => m.roleName === options.role);
				}
				if (options.state) {
					roster = roster.filter((m) => m.state === options.state);
				}

				// Format output
				const view = options.view || globalOpts.view || 'summary';
				const format = globalOpts.format || 'json';

				// For summary view, we might want to reduce fields in the future
				// For now, return full roster
				const output = formatOutput(roster, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error listing roster: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster get <personaName> - Get a specific roster member
	roster
		.command('get <personaName>')
		.description('Get a specific roster member by persona name')
		.action(async function (this: Command, personaName: string) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Find the member
				const member = await findRosterMember(projectId, personaName, globalOpts);

				if (!member) {
					console.error(`Persona not found: ${personaName}`);
					process.exit(1);
				}

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(member, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error getting roster member: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster set <personaName> - Create or update a roster member
	roster
		.command('set <personaName>')
		.description('Create or update a roster member')
		.requiredOption('--role <roleName>', 'Role name (required)')
		.option('--model <modelId>', 'Model ID')
		.option('--backend <backend>', 'Backend type: asp|mock|playback')
		.option('--harness <harnessId>', 'Harness ID')
		.option('--state <state>', 'State: active|paused|retired')
		.option('--data <json>', 'Escape hatch for raw JSON data')
		.action(async function (
			this: Command,
			personaName: string,
			options: {
				role: string;
				model?: string;
				backend?: string;
				harness?: string;
				state?: string;
				data?: string;
			},
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Build request body
				let body: RosterUpdateBody;

				if (options.data || globalOpts.data) {
					// Use escape hatch data
					const dataStr = options.data || globalOpts.data!;
					body = JSON.parse(dataStr) as RosterUpdateBody;
					// Ensure memberId is set
					body.memberId = personaName;
				} else {
					// Build body from options
					body = {
						memberId: personaName,
					};

					if (options.model) body.modelId = options.model;
					if (options.backend) body.backend = options.backend as 'asp' | 'mock' | 'playback';
					if (options.harness) body.harnessId = options.harness;
					if (options.state) body.state = options.state as 'active' | 'paused' | 'retired';
				}

				// Make PUT request
				const result = await fetchJson<RosterMember>(
					`/admin/projects/${projectId}/roster/roles/${options.role}`,
					{
						method: 'PUT',
						body,
						globalOpts,
					},
				);

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(result, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error setting roster member: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster delete <personaName> - Delete a roster member
	roster
		.command('delete <personaName>')
		.description('Delete a roster member')
		.option('--yes', 'Skip confirmation prompt')
		.action(async function (this: Command, personaName: string, options: { yes?: boolean }) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Find the member to get the roleName
				const member = await findRosterMember(projectId, personaName, globalOpts);

				if (!member) {
					console.error(`Persona not found: ${personaName}`);
					process.exit(1);
				}

				// Confirm deletion unless --yes is provided
				if (!options.yes && !globalOpts.quiet) {
					const confirmed = await confirm(
						`Delete roster member '${personaName}' (role: ${member.roleName})?`,
					);
					if (!confirmed) {
						console.log('Aborted');
						process.exit(0);
					}
				}

				// Make DELETE request
				await fetchJson(`/admin/projects/${projectId}/roster/roles/${member.roleName}`, {
					method: 'DELETE',
					globalOpts,
				});

				// Format output
				const format = globalOpts.format || 'json';
				if (format === 'json') {
					const output = formatOutput(
						{
							success: true,
							message: `Deleted roster member '${personaName}'`,
						},
						format,
					);
					console.log(output);
				} else {
					console.log(`Deleted roster member '${personaName}'`);
				}
			} catch (error: unknown) {
				console.error(
					`Error deleting roster member: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster pause <personaName> - Pause a roster member
	roster
		.command('pause <personaName>')
		.description('Pause a roster member')
		.action(async function (this: Command, personaName: string) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Find the member to get the roleName
				const member = await findRosterMember(projectId, personaName, globalOpts);

				if (!member) {
					console.error(`Persona not found: ${personaName}`);
					process.exit(1);
				}

				// Update state to paused
				const result = await fetchJson<RosterMember>(
					`/admin/projects/${projectId}/roster/roles/${member.roleName}`,
					{
						method: 'PUT',
						body: {
							memberId: personaName,
							state: 'paused',
						},
						globalOpts,
					},
				);

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(result, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error pausing roster member: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster resume <personaName> - Resume a roster member
	roster
		.command('resume <personaName>')
		.description('Resume a roster member')
		.action(async function (this: Command, personaName: string) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Find the member to get the roleName
				const member = await findRosterMember(projectId, personaName, globalOpts);

				if (!member) {
					console.error(`Persona not found: ${personaName}`);
					process.exit(1);
				}

				// Update state to active
				const result = await fetchJson<RosterMember>(
					`/admin/projects/${projectId}/roster/roles/${member.roleName}`,
					{
						method: 'PUT',
						body: {
							memberId: personaName,
							state: 'active',
						},
						globalOpts,
					},
				);

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(result, format);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error resuming roster member: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster clear-session <personaName> - Clear a roster member's session
	roster
		.command('clear-session <personaName>')
		.description("Clear a roster member's session")
		.option('--yes', 'Skip confirmation prompt')
		.action(async function (this: Command, personaName: string, options: { yes?: boolean }) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Find the member to get the roleName
				const member = await findRosterMember(projectId, personaName, globalOpts);

				if (!member) {
					console.error(`Persona not found: ${personaName}`);
					process.exit(1);
				}

				// Confirm session clear unless --yes is provided
				if (!options.yes && !globalOpts.quiet) {
					const confirmed = await confirm(
						`Clear session for roster member '${personaName}' (role: ${member.roleName})?`,
					);
					if (!confirmed) {
						console.log('Aborted');
						process.exit(0);
					}
				}

				// Make DELETE request to clear session
				await fetchJson(`/admin/projects/${projectId}/roster/roles/${member.roleName}/session`, {
					method: 'DELETE',
					globalOpts,
				});

				// Format output
				const format = globalOpts.format || 'json';
				if (format === 'json') {
					const output = formatOutput(
						{
							success: true,
							message: `Cleared session for roster member '${personaName}'`,
						},
						format,
					);
					console.log(output);
				} else {
					console.log(`Cleared session for roster member '${personaName}'`);
				}
			} catch (error: unknown) {
				console.error(
					`Error clearing session: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster export - Export roster as JSON
	roster
		.command('export')
		.description('Export roster as normalized JSON')
		.option('--out <file>', 'Output file (default: stdout)')
		.action(async function (this: Command, options: { out?: string }) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Fetch roster
				const roster = await fetchRoster(projectId, globalOpts);

				// Format as JSON (always JSON for export)
				const output = JSON.stringify(roster, null, 2);

				// Write to file or stdout
				if (options.out) {
					await fs.writeFile(options.out, output, 'utf-8');
					if (!globalOpts.quiet) {
						console.error(`Roster exported to ${options.out}`);
					}
				} else {
					console.log(output);
				}
			} catch (error: unknown) {
				console.error(
					`Error exporting roster: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// roster apply - Apply roster from file (placeholder)
	roster
		.command('apply')
		.description('Apply roster from file (not yet implemented)')
		.option('-f, --file <file>', 'Roster spec file')
		.action(async function (this: Command) {
			console.log('Not yet implemented');
			process.exit(1);
		});

	return roster;
}
