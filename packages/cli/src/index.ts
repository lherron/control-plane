#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import type { Binding, ProjectConfig } from '@rex/shared';
import { Command } from 'commander';
import { rexFetchJson } from './http.js';

const program = new Command();
program.name('rex').description('Rex vNext CLI').version('0.2.0');

const token = process.env.REX_TOKEN;

const project = program.command('project').description('Manage projects');

project
	.command('add <rootDir>')
	.option('--id <projectId>', 'Project id (defaults to directory name)')
	.option('--tmux <tmuxSession>', 'tmux session name (defaults to rex-<id>)')
	.action(async (rootDir, options) => {
		const created = await rexFetchJson<ProjectConfig>('/admin/projects', {
			method: 'POST',
			token,
			body: {
				rootDir,
				projectId: options.id,
				tmuxSession: options.tmux,
			},
		});
		console.log(JSON.stringify(created, null, 2));
	});

project.command('list').action(async () => {
	const projects = await rexFetchJson<ProjectConfig[]>('/admin/projects', { token });
	console.log(JSON.stringify(projects, null, 2));
});

project.command('remove <projectId>').action(async (projectId) => {
	await rexFetchJson<void>(`/admin/projects/${encodeURIComponent(projectId)}`, {
		method: 'DELETE',
		token,
	});
	console.log('ok');
});

const bind = program.command('bind').description('Manage bindings');

bind
	.command('discord <guildId> <channelId> <projectId>')
	.option('--thread <threadId>', 'Thread id')
	.option('--gateway <gatewayId>', 'Gateway id (default: discord-main)', 'discord-main')
	.action(async (guildId, channelId, projectId, options) => {
		const binding: Binding = {
			bindingId: randomUUID(),
			gatewayId: options.gateway,
			conversation: {
				kind: 'discord',
				workspaceId: guildId,
				channelId,
				threadId: options.thread || undefined,
			},
			projectId,
			createdAt: Date.now(),
		};

		const created = await rexFetchJson<Binding>('/admin/bindings', {
			method: 'POST',
			token,
			body: { binding },
		});
		console.log(JSON.stringify(created, null, 2));
	});

bind.command('list').action(async () => {
	const bindings = await rexFetchJson<Binding[]>('/admin/bindings', { token });
	console.log(JSON.stringify(bindings, null, 2));
});

bind.command('remove <bindingId>').action(async (bindingId) => {
	await rexFetchJson<void>(`/admin/bindings/${encodeURIComponent(bindingId)}`, {
		method: 'DELETE',
		token,
	});
	console.log('ok');
});

program.command('status').action(async () => {
	const status = await rexFetchJson<unknown>('/admin/status', { token });
	console.log(JSON.stringify(status, null, 2));
});

program
	.command('tail-ledger')
	.option('--tail <n>', 'Number of entries', '200')
	.action(async (options) => {
		const tail = Number.parseInt(options.tail, 10) || 200;
		const events = await rexFetchJson<unknown[]>(`/debug/ledger?tail=${tail}`, { token });
		console.log(JSON.stringify(events, null, 2));
	});

program.parse();
