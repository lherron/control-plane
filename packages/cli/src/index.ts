#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import type { Binding, ProjectConfig, SessionBackendConfig, SessionBackendKind } from '@rex/shared';
import { Command } from 'commander';
import { rexFetchJson } from './http.js';

const program = new Command();
program.name('rex').description('Rex vNext CLI').version('0.2.0');

const token = process.env.REX_TOKEN;

const project = program.command('project').description('Manage projects');

/**
 * Build sessionBackend config from CLI options.
 */
function buildSessionBackend(
	backend: SessionBackendKind | undefined,
	tmuxSession: string | undefined,
	model: string | undefined,
	recordingId: string | undefined,
): SessionBackendConfig | undefined {
	if (!backend) {
		// Legacy mode: if only tmuxSession provided, don't set sessionBackend
		return undefined;
	}

	switch (backend) {
		case 'tmux-claude':
			return {
				kind: 'tmux-claude',
				tmuxSession: tmuxSession || 'rex-default',
			};
		case 'agents-sdk':
			return {
				kind: 'agents-sdk',
				model: (model as 'haiku' | 'sonnet' | 'opus') || 'opus',
			};
		case 'mock':
			return { kind: 'mock' };
		case 'playback':
			if (!recordingId) throw new Error('playback backend requires --recording <recordingId>');
			return { kind: 'playback', recordingId };
		default:
			throw new Error(`Unknown backend: ${backend}`);
	}
}

project
	.command('add <rootDir>')
	.option('--id <projectId>', 'Project id (defaults to directory name)')
	.option('--tmux <tmuxSession>', 'tmux session name (defaults to rex-<id>)')
	.option('--backend <kind>', 'Session backend: tmux-claude, agents-sdk, playback, or mock')
	.option('--model <model>', 'Model for agents-sdk backend: haiku, sonnet, opus (default: opus)')
	.option('--recording <recordingId>', 'Recording id for playback backend')
	.action(async (rootDir, options) => {
		const sessionBackend = buildSessionBackend(
			options.backend,
			options.tmux,
			options.model,
			options.recording,
		);

		const body: Record<string, unknown> = {
			rootDir,
			projectId: options.id,
		};

		if (sessionBackend) {
			body.sessionBackend = sessionBackend;
		} else if (options.tmux) {
			// Legacy mode: just set tmuxSession
			body.tmuxSession = options.tmux;
		}

		const created = await rexFetchJson<ProjectConfig>('/admin/projects', {
			method: 'POST',
			token,
			body,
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

const record = program.command('record').description('Record hook sessions for playback');

record
	.command('start')
	.requiredOption('--project <projectId>', 'Project id to record')
	.requiredOption('--name <name>', 'Recording name')
	.action(async (options) => {
		const started = await rexFetchJson<unknown>('/debug/recordings/start', {
			method: 'POST',
			token,
			body: { projectId: options.project, name: options.name },
		});
		console.log(JSON.stringify(started, null, 2));
	});

record
	.command('stop')
	.requiredOption('--project <projectId>', 'Project id to stop recording')
	.action(async (options) => {
		const stopped = await rexFetchJson<unknown>('/debug/recordings/stop', {
			method: 'POST',
			token,
			body: { projectId: options.project },
		});
		console.log(JSON.stringify(stopped, null, 2));
	});

record.command('list').action(async () => {
	const recordings = await rexFetchJson<unknown>('/debug/recordings', { token });
	console.log(JSON.stringify(recordings, null, 2));
});

program.parse();
