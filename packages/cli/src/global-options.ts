import type { Command } from 'commander';

/**
 * Global options available to all CLI commands
 */
export interface GlobalOptions {
	url?: string;
	token?: string;
	project?: string;
	actor?: string;
	format?: 'json' | 'jsonl' | 'text' | 'table';
	view?: 'summary' | 'full';
	data?: string;
	quiet?: boolean;
	failWithBody?: boolean;
}

/**
 * Adds global options to a Commander command
 * @param command - The Commander command to add options to
 * @returns The command with global options added
 */
export function addGlobalOptions(command: Command): Command {
	return command
		.option('--url <baseUrl>', 'Base URL for the control plane', process.env.CP_URL)
		.option('--token <token>', 'Authentication token', process.env.CP_TOKEN)
		.option('-p, --project <projectId>', 'Project ID override', process.env.CP_PROJECT_ID)
		.option('--actor <actor>', 'Actor for attribution', process.env.ATEAM_ACTOR || 'hannibal')
		.option('--format <format>', 'Output format: json|jsonl|text|table', 'json')
		.option('--view <view>', 'Detail level: summary|full', 'summary')
		.option('--data <data>', 'Escape hatch for raw JSON data')
		.option('--quiet', 'Suppress non-essential output')
		.option('--fail-with-body', 'Include response body in error messages');
}
