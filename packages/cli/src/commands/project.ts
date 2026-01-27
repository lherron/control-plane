import { Command } from 'commander';
import type { GlobalOptions } from '../global-options.js';
import { fetchJson } from '../http.js';
import { formatOutput } from '../output.js';
import { resolveProjectId } from '../resolve-project.js';

/**
 * Project structure returned by the API
 */
interface Project {
	projectId: string;
	rootDir?: string;
	sessionBackend?: {
		kind: string;
		harness?: string;
		model?: string;
		recordingId?: string;
	};
	agentSpaces?: string[];
	createdAt?: number;
	[key: string]: unknown; // Allow additional fields
}

/**
 * Project with roster summary
 */
interface ProjectWithRoster extends Project {
	roster?: Array<{
		memberId: string;
		roleName: string;
		state?: string;
		[key: string]: unknown;
	}>;
}

/**
 * Integrity check result
 */
interface IntegrityCheckResult {
	valid: boolean;
	checks: {
		roster?: {
			valid: boolean;
			errors?: string[];
		};
		harness?: {
			valid: boolean;
			errors?: string[];
		};
		backend?: {
			valid: boolean;
			errors?: string[];
		};
	};
	errors?: string[];
	[key: string]: unknown;
}

/**
 * Creates the project command group with all subcommands
 */
export function createProjectCommand(): Command {
	const project = new Command('project').description('Manage projects');

	// ateam project list
	project
		.command('list')
		.description('List all projects')
		.option('--format <format>', 'Output format: json|jsonl|text|table', 'json')
		.action(async function (this: Command, options: { format?: string }) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Fetch all projects
				const projects = await fetchJson<Project[]>('/admin/projects', {
					globalOpts,
				});

				// Use format from option or global
				const format = options.format || globalOpts.format || 'json';

				// Format output
				const output = formatOutput(projects, format as 'json' | 'jsonl' | 'text' | 'table');
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error listing projects: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam project get [<projectId>]
	project
		.command('get')
		.description('Get full project config with roster summary')
		.argument('[projectId]', 'Project ID (optional if set via --project, env, or context)')
		.option('--view <view>', 'Detail level: summary|full', 'summary')
		.action(async function (
			this: Command,
			projectId: string | undefined,
			options: { view?: string },
		) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Resolve projectId - use argument if provided, otherwise use resolver
				const resolvedProjectId = projectId || (await resolveProjectId(globalOpts.project));

				// Fetch project details
				const projectData = await fetchJson<ProjectWithRoster>(
					`/admin/projects/${encodeURIComponent(resolvedProjectId)}`,
					{
						globalOpts,
					},
				);

				// Use view from option or global
				const view = options.view || globalOpts.view;

				// Format output
				const format = globalOpts.format || 'json';
				const output = formatOutput(
					projectData,
					format as 'json' | 'jsonl' | 'text' | 'table',
					view as 'summary' | 'full' | undefined,
				);
				console.log(output);
			} catch (error: unknown) {
				console.error(
					`Error getting project: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ateam project integrity [<projectId>]
	project
		.command('integrity')
		.description(
			'Check project integrity (roster configs, harness availability, backend connectivity)',
		)
		.argument('[projectId]', 'Project ID (optional if set via --project, env, or context)')
		.action(async function (this: Command, projectId: string | undefined) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Resolve projectId - use argument if provided, otherwise use resolver
				const resolvedProjectId = projectId || (await resolveProjectId(globalOpts.project));

				// First, check if the integrity endpoint exists by attempting the request
				try {
					const integrityResult = await fetchJson<IntegrityCheckResult>(
						`/admin/projects/${encodeURIComponent(resolvedProjectId)}/integrity`,
						{
							globalOpts,
						},
					);

					// Format output
					const format = globalOpts.format || 'json';
					const output = formatOutput(
						integrityResult,
						format as 'json' | 'jsonl' | 'text' | 'table',
					);
					console.log(output);
				} catch (error: unknown) {
					// Check if it's a 404 error (endpoint not available)
					if (error instanceof Error && error.message.includes('404')) {
						const errorResponse = {
							error: 'Integrity check endpoint not available',
							message:
								'The /admin/projects/:projectId/integrity endpoint is not implemented on this control plane instance',
							projectId: resolvedProjectId,
						};

						const format = globalOpts.format || 'json';
						const output = formatOutput(
							errorResponse,
							format as 'json' | 'jsonl' | 'text' | 'table',
						);
						console.log(output);
						process.exit(1);
					}

					// Re-throw other errors to be caught by outer catch
					throw error;
				}
			} catch (error: unknown) {
				console.error(
					`Error checking project integrity: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return project;
}
