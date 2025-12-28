#!/usr/bin/env node
import { program } from 'commander';
import { render } from 'ink';
import React from 'react';
import { App } from './App.js';

// Clear terminal on startup
process.stdout.write('\x1B[2J\x1B[0f');

program
	.name('rex-gateway-terminal')
	.description('Terminal gateway for Rex control-plane')
	.requiredOption('--project <projectId>', 'Project ID to watch/attach')
	.option('--attach <runId>', 'Attach to a specific run')
	.option('--watch', 'Watch mode (default when --attach is omitted)')
	.option('--ws <url>', 'WebSocket URL for control-plane (default: REX_CP_WS_URL)')
	.option('--gateway-id <id>', 'Gateway ID (default: terminal-<uuid>)')
	.parse();

const opts = program.opts<{
	project: string;
	attach?: string;
	watch?: boolean;
	ws?: string;
	gatewayId?: string;
}>();

const wsUrl = opts.ws ?? process.env.REX_CP_WS_URL;
const authToken = process.env.REX_TOKEN;

if (!wsUrl) {
	console.error('Error: WebSocket URL required. Set REX_CP_WS_URL or use --ws');
	process.exit(1);
}

if (!authToken) {
	console.error('Error: REX_TOKEN environment variable required');
	process.exit(1);
}

const mode = opts.attach ? 'attach' : 'watch';

render(
	<App
		projectId={opts.project}
		mode={mode}
		runId={opts.attach}
		wsUrl={wsUrl}
		authToken={authToken}
		gatewayId={opts.gatewayId}
	/>,
);
