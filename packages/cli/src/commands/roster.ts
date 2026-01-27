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
	persona: string;
	agentTarget?: string;
	model?: string;
	backendKind?: 'asp' | 'mock' | 'playback';
	harness?: string;
	state?: 'active' | 'paused' | 'retired';
	session?: { activeSessionId: string | null };
	[key: string]: unknown; // Allow additional fields
}

/**
 * Request body for roster updates
 */
interface RosterUpdateBody {
	persona?: string;
	agentTarget?: string;
	model?: string;
	backendKind?: 'asp' | 'mock' | 'playback';
	harness?: string;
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
	const response = await fetchJson<{ roster: { members: RosterMember[] } | null }>(
		`/admin/projects/${projectId}/roster`,
		{ globalOpts },
	);
	return response.roster?.members ?? [];
}

/**
 * Find a roster member by persona name
 */
async function findRosterMember(
	projectId: string,
	personaName: string,
	globalOpts: GlobalOptions,
): Promise<RosterMember | null> {
	const roster = await fetchRoster(projectId, globalOpts);
	const member = roster.find((m) => m.persona === personaName);
	return member || null;
}

/**
 * Roster spec structure
 */
interface RosterSpec {
	members: RosterMember[];
	version?: string;
}

/**
 * Change types for roster diff
 */
interface RosterChanges {
	create: RosterMember[];
	update: Array<{ old: RosterMember; new: RosterMember }>;
	delete: RosterMember[];
}

/**
 * Result of applying changes
 */
interface ApplyResults {
	succeeded: number;
	failed: number;
	errors: Array<{ operation: string; member: string; error: string }>;
}

/**
 * Deep comparison of two roster members to check if they're different
 */
function isRosterMemberDifferent(a: RosterMember, b: RosterMember): boolean {
	// Compare key fields
	if (a.roleName !== b.roleName) return true;
	if (a.modelId !== b.modelId) return true;
	if (a.backend !== b.backend) return true;
	if (a.harnessId !== b.harnessId) return true;
	if (a.state !== b.state) return true;

	// Compare additional fields (ignoring memberId which is the key)
	const aKeys = Object.keys(a).filter((k) => k !== 'memberId');
	const bKeys = Object.keys(b).filter((k) => k !== 'memberId');

	// Check if they have the same set of keys
	const allKeys = new Set([...aKeys, ...bKeys]);
	for (const key of allKeys) {
		if (key === 'memberId') continue;
		if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
			return true;
		}
	}

	return false;
}

/**
 * Compute the changes needed to transform current roster into desired spec
 */
function computeRosterChanges(
	current: RosterMember[],
	desired: RosterMember[],
	prune: boolean,
): RosterChanges {
	const changes: RosterChanges = {
		create: [],
		update: [],
		delete: [],
	};

	// Build maps for quick lookup
	const currentMap = new Map<string, RosterMember>();
	for (const member of current) {
		currentMap.set(member.memberId, member);
	}

	const desiredMap = new Map<string, RosterMember>();
	for (const member of desired) {
		desiredMap.set(member.memberId, member);
	}

	// Find creates and updates
	for (const desiredMember of desired) {
		const currentMember = currentMap.get(desiredMember.memberId);
		if (!currentMember) {
			// Member doesn't exist - CREATE
			changes.create.push(desiredMember);
		} else if (isRosterMemberDifferent(currentMember, desiredMember)) {
			// Member exists but is different - UPDATE
			changes.update.push({ old: currentMember, new: desiredMember });
		}
	}

	// Find deletes (only if prune is enabled)
	if (prune) {
		for (const currentMember of current) {
			if (!desiredMap.has(currentMember.memberId)) {
				// Member exists in current but not in desired - DELETE
				changes.delete.push(currentMember);
			}
		}
	}

	return changes;
}

/**
 * Display the planned changes in a readable format
 */
function displayPlannedChanges(changes: RosterChanges): void {
	console.log('\nPlanned changes:');

	if (changes.create.length > 0) {
		console.log('\nCREATE:');
		for (const member of changes.create) {
			console.log(`  - personaName: ${member.memberId} (role: ${member.roleName})`);
		}
	}

	if (changes.update.length > 0) {
		console.log('\nUPDATE:');
		for (const { old, new: newMember } of changes.update) {
			console.log(`  - personaName: ${newMember.memberId}`);
			// Show what changed
			if (old.roleName !== newMember.roleName) {
				console.log(`      role: ${old.roleName} -> ${newMember.roleName}`);
			}
			if (old.modelId !== newMember.modelId) {
				console.log(`      model: ${old.modelId || '(none)'} -> ${newMember.modelId || '(none)'}`);
			}
			if (old.backend !== newMember.backend) {
				console.log(
					`      backend: ${old.backend || '(none)'} -> ${newMember.backend || '(none)'}`,
				);
			}
			if (old.harnessId !== newMember.harnessId) {
				console.log(
					`      harness: ${old.harnessId || '(none)'} -> ${newMember.harnessId || '(none)'}`,
				);
			}
			if (old.state !== newMember.state) {
				console.log(`      state: ${old.state || '(none)'} -> ${newMember.state || '(none)'}`);
			}
		}
	}

	if (changes.delete.length > 0) {
		console.log('\nDELETE:');
		for (const member of changes.delete) {
			console.log(`  - personaName: ${member.memberId} (removed from spec)`);
		}
	}
}

/**
 * Apply the roster changes via API calls
 */
async function applyRosterChanges(
	projectId: string,
	changes: RosterChanges,
	globalOpts: GlobalOptions,
): Promise<ApplyResults> {
	const results: ApplyResults = {
		succeeded: 0,
		failed: 0,
		errors: [],
	};

	console.log('\nApplying changes...');

	// Apply creates
	for (const member of changes.create) {
		try {
			await fetchJson(`/admin/projects/${projectId}/roster/roles/${member.roleName}`, {
				method: 'PUT',
				body: member,
				globalOpts,
			});
			console.log(`  ✓ Created ${member.memberId}`);
			results.succeeded++;
		} catch (error: unknown) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			console.error(`  ✗ Failed to create ${member.memberId}: ${errorMsg}`);
			results.failed++;
			results.errors.push({
				operation: 'CREATE',
				member: member.memberId,
				error: errorMsg,
			});
		}
	}

	// Apply updates
	for (const { new: newMember } of changes.update) {
		try {
			await fetchJson(`/admin/projects/${projectId}/roster/roles/${newMember.roleName}`, {
				method: 'PUT',
				body: newMember,
				globalOpts,
			});
			console.log(`  ✓ Updated ${newMember.memberId}`);
			results.succeeded++;
		} catch (error: unknown) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			console.error(`  ✗ Failed to update ${newMember.memberId}: ${errorMsg}`);
			results.failed++;
			results.errors.push({
				operation: 'UPDATE',
				member: newMember.memberId,
				error: errorMsg,
			});
		}
	}

	// Apply deletes
	for (const member of changes.delete) {
		try {
			await fetchJson(`/admin/projects/${projectId}/roster/roles/${member.roleName}`, {
				method: 'DELETE',
				globalOpts,
			});
			console.log(`  ✓ Deleted ${member.memberId}`);
			results.succeeded++;
		} catch (error: unknown) {
			const errorMsg = error instanceof Error ? error.message : String(error);
			console.error(`  ✗ Failed to delete ${member.memberId}: ${errorMsg}`);
			results.failed++;
			results.errors.push({
				operation: 'DELETE',
				member: member.memberId,
				error: errorMsg,
			});
		}
	}

	return results;
}

/**
 * Display the results of applying changes
 */
function displayApplyResults(results: ApplyResults): void {
	console.log('\nResults:');
	console.log(`  Succeeded: ${results.succeeded}`);
	console.log(`  Failed: ${results.failed}`);

	if (results.errors.length > 0) {
		console.log('\nErrors:');
		for (const error of results.errors) {
			console.log(`  ${error.operation} ${error.member}: ${error.error}`);
		}
	}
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
		.requiredOption('--role <roleName>', 'Role name / ASP target (required)')
		.option('--model <model>', 'Model: sonnet|opus|haiku|etc')
		.option('--backend-kind <kind>', 'Backend type: asp|mock|playback')
		.option('--agent-target <target>', 'ASP target (defaults to roleName)')
		.option('--harness <harness>', 'Harness ID')
		.option('--state <state>', 'State: active|paused|retired')
		.option('--data <json>', 'Escape hatch for raw JSON data')
		.action(async function (
			this: Command,
			personaName: string,
			options: {
				role: string;
				model?: string;
				backendKind?: string;
				agentTarget?: string;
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
					// Ensure persona is set from CLI argument
					body.persona = personaName;
				} else {
					// Build body from options - persona is the CLI argument, role is the ASP target
					body = {
						persona: personaName,
					};

					if (options.model) body.model = options.model;
					if (options.backendKind)
						body.backendKind = options.backendKind as 'asp' | 'mock' | 'playback';
					if (options.agentTarget) body.agentTarget = options.agentTarget;
					if (options.harness) body.harness = options.harness;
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

	// roster apply - Apply roster from file
	roster
		.command('apply')
		.description('Apply roster from file')
		.requiredOption('-f, --file <file>', 'Roster spec file to apply')
		.option('--dry-run', 'Show what would be done without doing it')
		.option('--prune', 'Delete personas not present in file (off by default)')
		.option('--yes', 'Skip confirmation prompt')
		.action(async function (
			this: Command,
			options: { file: string; dryRun?: boolean; prune?: boolean; yes?: boolean },
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();
				const projectId = await resolveProjectId(globalOpts.project);

				// Step 1: Read and parse the roster spec file
				let fileContent: string;
				try {
					fileContent = await fs.readFile(options.file, 'utf-8');
				} catch (error: unknown) {
					console.error(
						`Error reading file '${options.file}': ${error instanceof Error ? error.message : String(error)}`,
					);
					process.exit(1);
				}

				// Parse JSON
				let specMembers: RosterMember[];
				try {
					const parsed = JSON.parse(fileContent);
					// Support both array format and {members: []} format
					if (Array.isArray(parsed)) {
						specMembers = parsed;
					} else if (parsed.members && Array.isArray(parsed.members)) {
						specMembers = parsed.members;
					} else {
						throw new Error(
							'Invalid roster spec format. Expected array or object with "members" array',
						);
					}
				} catch (error: unknown) {
					console.error(
						`Error parsing JSON from '${options.file}': ${error instanceof Error ? error.message : String(error)}`,
					);
					process.exit(1);
				}

				// Step 2: Fetch current roster from API
				let currentRoster: RosterMember[];
				try {
					currentRoster = await fetchRoster(projectId, globalOpts);
				} catch (error: unknown) {
					console.error(
						`Error fetching current roster: ${error instanceof Error ? error.message : String(error)}`,
					);
					process.exit(1);
				}

				// Step 3: Perform client-side diffing
				const changes = computeRosterChanges(currentRoster, specMembers, options.prune || false);

				// Step 4: Display the planned changes
				displayPlannedChanges(changes);

				// Check if there are any changes
				const hasChanges =
					changes.create.length > 0 || changes.update.length > 0 || changes.delete.length > 0;

				if (!hasChanges) {
					console.log('\nNo changes needed.');
					return;
				}

				// Step 5: If --dry-run, exit after displaying changes
				if (options.dryRun) {
					console.log('\nDry run - no changes applied.');
					return;
				}

				// Step 6: Prompt for confirmation unless --yes flag
				if (!options.yes && !globalOpts.quiet) {
					const confirmed = await confirm('\nApply these changes?');
					if (!confirmed) {
						console.log('Aborted');
						process.exit(0);
					}
				}

				// Step 7: Apply changes via individual API calls
				const results = await applyRosterChanges(projectId, changes, globalOpts);

				// Display results
				displayApplyResults(results);

				// Exit with error if any operations failed
				if (results.failed > 0) {
					process.exit(1);
				}
			} catch (error: unknown) {
				console.error(
					`Error applying roster: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return roster;
}
