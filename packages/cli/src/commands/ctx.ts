import { Command } from 'commander';
import { clearContext, loadContext, saveContext } from '../context.js';
import type { GlobalOptions } from '../global-options.js';
import { formatOutput } from '../output.js';
import { resolveProjectId } from '../resolve-project.js';

/**
 * Context source indicates where the projectId was resolved from
 */
type ContextSource = 'explicit' | 'env' | 'persisted' | 'none';

/**
 * Structure for the ctx show command output
 */
interface ContextShowOutput {
	projectId?: string;
	source: ContextSource;
	cpUrl: string;
	tokenPresent: boolean;
	actor: string;
}

/**
 * Determines the source of the projectId based on priority
 */
async function getContextSource(explicitProject?: string): Promise<ContextSource> {
	if (explicitProject) {
		return 'explicit';
	}

	if (process.env.CP_PROJECT_ID) {
		return 'env';
	}

	const context = await loadContext();
	if (context?.projectId) {
		return 'persisted';
	}

	return 'none';
}

/**
 * Creates the ctx command group with show, use, and clear subcommands
 */
export function createCtxCommand(): Command {
	const ctx = new Command('ctx').description('Manage CLI context (project settings)');

	// ctx show - Display the resolved context
	ctx
		.command('show')
		.description('Display the resolved context')
		.action(async function (this: Command) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Determine the source
				const source = await getContextSource(globalOpts.project);

				// Try to resolve projectId (may fail if none is set)
				let projectId: string | undefined;
				try {
					projectId = await resolveProjectId(globalOpts.project);
				} catch (error) {
					// No projectId available - this is fine for ctx show
					projectId = undefined;
				}

				// Get CP_URL with fallback to default
				const cpUrl = globalOpts.url || process.env.CP_URL || 'http://localhost:3000';

				// Check token presence without exposing the value
				const tokenPresent = !!(globalOpts.token || process.env.CP_TOKEN);

				// Get actor with fallback to default
				const actor = globalOpts.actor || process.env.ATEAM_ACTOR || 'hannibal';

				const output: ContextShowOutput = {
					projectId,
					source,
					cpUrl,
					tokenPresent,
					actor,
				};

				const formatted = formatOutput(output, globalOpts.format || 'json');
				console.log(formatted);
			} catch (error: unknown) {
				console.error(
					`Error showing context: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ctx use <projectId> - Save a projectId to context
	ctx
		.command('use <projectId>')
		.description('Set the default project ID')
		.option('--verify', 'Verify project exists (not yet implemented)')
		.action(async function (this: Command, projectId: string, options: { verify?: boolean }) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// TODO: Implement verification when needed
				if (options.verify) {
					console.warn('Warning: --verify flag is not yet implemented');
				}

				// Save the context
				await saveContext({
					projectId,
					savedAt: Date.now(),
				});

				const format = globalOpts.format || 'json';

				if (format === 'json') {
					const output = {
						success: true,
						message: `Context updated: now using project '${projectId}'`,
						projectId,
					};
					console.log(formatOutput(output, format));
				} else {
					console.log(`Context updated: now using project '${projectId}'`);
				}
			} catch (error: unknown) {
				console.error(
					`Error saving context: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	// ctx clear - Clear the saved context
	ctx
		.command('clear')
		.description('Clear the saved context')
		.action(async function (this: Command) {
			try {
				const globalOpts = this.optsWithGlobals<GlobalOptions>();

				// Clear the context
				await clearContext();

				const format = globalOpts.format || 'json';

				if (format === 'json') {
					const output = {
						success: true,
						message: 'Context cleared',
					};
					console.log(formatOutput(output, format));
				} else {
					console.log('Context cleared');
				}
			} catch (error: unknown) {
				console.error(
					`Error clearing context: ${error instanceof Error ? error.message : String(error)}`,
				);
				process.exit(1);
			}
		});

	return ctx;
}
