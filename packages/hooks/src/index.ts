#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { handleNotification } from './notification.js';
import { handlePermissionRequest } from './permission-request.js';
import { handlePostToolUse } from './post-tool-use.js';
import { handlePreToolUse } from './pre-tool-use.js';
import { handleStop } from './stop.js';

const SUBCOMMANDS = {
	'pre-tool-use': handlePreToolUse,
	'post-tool-use': handlePostToolUse,
	'permission-request': handlePermissionRequest,
	stop: handleStop,
	notification: handleNotification,
} as const;

type Subcommand = keyof typeof SUBCOMMANDS;

async function main(): Promise<void> {
	const subcommand = process.argv[2] as Subcommand;

	if (!subcommand || !SUBCOMMANDS[subcommand]) {
		console.error(`Usage: rex-hooks <${Object.keys(SUBCOMMANDS).join('|')}>`);
		process.exit(1);
	}

	// Read hook input from stdin (Claude Code pipes JSON)
	let input: unknown;
	try {
		const stdin = readFileSync(0, 'utf-8');
		input = JSON.parse(stdin);
	} catch {
		console.error('[rex-hooks] Failed to parse stdin as JSON');
		process.exit(1);
	}

	// Get project ID from environment (set in hook command)
	const projectId = process.env.REX_PROJECT_ID;
	if (!projectId) {
		console.error('[rex-hooks] REX_PROJECT_ID environment variable required');
		process.exit(1);
	}

	// Execute the appropriate handler
	const handler = SUBCOMMANDS[subcommand];
	await handler(projectId, input);

	process.exit(0);
}

main().catch((error) => {
	console.error('[rex-hooks] Unexpected error:', error);
	process.exit(1);
});
