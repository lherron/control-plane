#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
	type BackfillBackend,
	buildBackfillSource,
	runBackfill,
} from '@lherron/control-plane/backfill';
import {
	RecordingsRepositoryDb,
	RunHistoryRepositoryDb,
	SqliteState,
} from '@lherron/control-plane/db';
import type {
	Binding,
	ProjectConfig,
	SessionBackendConfig,
	SessionBackendKind,
} from '@lherron/shared';
import { Command } from 'commander';
import { createApiCommand } from './commands/api.js';
import { createChatCommand } from './commands/chat.js';
import { createClaimCommand } from './commands/claim.js';
import { createCtxCommand } from './commands/ctx.js';
import { createDebugCommand } from './commands/debug.js';
import { createOutputsCommand } from './commands/outputs.js';
import { createProjectCommand } from './commands/project.js';
import { createRosterCommand } from './commands/roster.js';
import { createRunCommand } from './commands/run.js';
import { addGlobalOptions } from './global-options.js';
import { rexFetchJson } from './http.js';

const program = new Command();
program
	.name('ateam')
	.description('ATeam CLI - Control Plane orchestration for multi-agent systems')
	.version('1.0.0-alpha.1');

// Add global options to the program
addGlobalOptions(program);

// Add ctx command
program.addCommand(createCtxCommand());

// Add project command
program.addCommand(createProjectCommand());

// Add roster command
program.addCommand(createRosterCommand());

// Add chat command
program.addCommand(createChatCommand());

// Add run command
program.addCommand(createRunCommand());

// Add outputs command
program.addCommand(createOutputsCommand());

// Add claim command
program.addCommand(createClaimCommand());

// Add debug command
program.addCommand(createDebugCommand());

// Add api command
program.addCommand(createApiCommand());

const token = process.env.CP_TOKEN;

const space = program.command('space').description('Manage spaces');

/**
 * CLI backend kind - accepts SessionBackendKind values or harness IDs.
 */
type CliBackendKind = SessionBackendKind | (string & {});

/**
 * Build sessionBackend config from CLI options.
 * Supports mock/playback, explicit asp + harness, or a harness ID directly.
 */
function buildSessionBackend(
	backend: CliBackendKind | undefined,
	model: string | undefined,
	recordingId: string | undefined,
	harness: string | undefined,
	aspTarget: string | undefined,
): SessionBackendConfig | undefined {
	if (!backend) {
		return undefined;
	}

	if (backend === 'mock') {
		return { kind: 'mock' };
	}

	if (backend === 'playback') {
		if (!recordingId) throw new Error('playback backend requires --recording <recordingId>');
		return { kind: 'playback', recordingId };
	}

	if (backend === 'asp') {
		if (!harness) {
			throw new Error("asp backend requires --harness <harness> (e.g., 'agent-sdk', 'pi-sdk')");
		}
		if (!aspTarget) {
			throw new Error("asp backend requires --asp-target <target> (e.g., 'dev')");
		}
		const config: SessionBackendConfig = { kind: 'asp', harness, aspTarget };
		if (model) config.model = model;
		return config;
	}

	// Treat any other value as a harness ID for asp backend
	if (!aspTarget) {
		throw new Error("asp harness backends require --asp-target <target> (e.g., 'dev')");
	}
	const config: SessionBackendConfig = { kind: 'asp', harness: backend, aspTarget };
	if (model) config.model = model;
	return config;
}

space
	.command('add <rootDir>')
	.option('--id <projectId>', 'Project id (defaults to directory name)')
	.option(
		'--backend <kind>',
		'Session backend: mock, playback, or harness id (e.g., agent-sdk, pi-sdk)',
	)
	.option('--harness <harness>', "Harness for --backend asp (e.g., 'agent-sdk', 'pi-sdk')")
	.option('--model <model>', "Model identifier (e.g., 'opus', 'sonnet', 'haiku')")
	.option('--asp-target <target>', "ASP target (required for asp/harness backends, e.g., 'dev')")
	.option('--recording <recordingId>', 'Recording id for playback backend')
	.action(async (rootDir, options) => {
		const sessionBackend = buildSessionBackend(
			options.backend,
			options.model,
			options.recording,
			options.harness,
			options.aspTarget,
		);

		const body: Record<string, unknown> = {
			rootDir,
			projectId: options.id,
		};

		if (sessionBackend) body.sessionBackend = sessionBackend;

		const created = await rexFetchJson<ProjectConfig>('/admin/projects', {
			method: 'POST',
			token,
			body,
		});
		console.log(JSON.stringify(created, null, 2));
	});

space.command('list').action(async () => {
	const projects = await rexFetchJson<ProjectConfig[]>('/admin/projects', { token });
	console.log(JSON.stringify(projects, null, 2));
});

space.command('remove <projectId>').action(async (projectId) => {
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
	.option('--no-verbose', 'Only show final response (hide tool calls and progress)')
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
			...(options.verbose === false ? { verbose: false } : {}),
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

// Backfill command - runs locally without requiring control plane
const backfill = program
	.command('backfill')
	.description('Backfill run history and recordings from JSONL files');

backfill
	.command('run')
	.requiredOption('--backend <backend>', 'Source backend: pi or agent-sdk')
	.requiredOption('--project <projectId>', 'Project id')
	.option('--source <path>', 'Source JSONL file path (default: auto-detected from backend)')
	.option('--session <sessionId>', 'Filter to specific session')
	.option('--write-runs', 'Write run history', false)
	.option('--write-recording', 'Write recording for playback', false)
	.option('--recording-name <name>', 'Name for the recording')
	.option('--since <timestamp>', 'Only process events after this timestamp (ms)')
	.option('--dry-run', 'Show what would be done without writing', false)
	.option(
		'--state-dir <path>',
		'Control plane state directory',
		join(homedir(), '.control-plane', 'state'),
	)
	.action(async (options) => {
		const stateDir = options.stateDir;
		const backend = options.backend as BackfillBackend;
		let sqliteState: SqliteState | null = null;

		if (backend !== 'pi' && backend !== 'agent-sdk') {
			console.error(`Invalid backend: ${backend}. Must be 'pi' or 'agent-sdk'`);
			process.exit(1);
		}

		if (!options.writeRuns && !options.writeRecording) {
			console.error('At least one of --write-runs or --write-recording must be specified');
			process.exit(1);
		}

		try {
			// Build source configuration
			const source = buildBackfillSource({
				backend,
				projectId: options.project,
				stateDir,
				path: options.source,
				sessionId: options.session,
			});

			console.log(`[backfill] Source: ${source.path}`);
			console.log(`[backfill] Backend: ${backend}`);
			console.log(`[backfill] Project: ${options.project}`);

			// Initialize SQLite-backed repositories
			sqliteState = SqliteState.open({ stateDir });
			const projectRow = sqliteState.db
				.prepare('SELECT project_id FROM projects WHERE project_id = ?')
				.get(options.project) as { project_id: string } | undefined;
			if (!projectRow) {
				console.error(
					`[backfill] Project '${options.project}' not found in SQLite. Create it first with \`rex space add\`.`,
				);
				sqliteState.close();
				sqliteState = null;
				process.exit(1);
			}

			const runHistoryRepo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, {
				maxRuns: 1000,
			});
			const recordingsRepo = new RecordingsRepositoryDb(sqliteState.db, stateDir);

			await runHistoryRepo.load();
			await recordingsRepo.load();

			// Run backfill
			const result = runBackfill({
				options: {
					source,
					writeRuns: options.writeRuns,
					writeRecording: options.writeRecording,
					recordingName: options.recordingName,
					since: options.since ? Number(options.since) : undefined,
					dryRun: options.dryRun,
				},
				runHistoryRepo,
				recordingsRepo,
			});

			sqliteState.close();
			sqliteState = null;

			console.log(`[backfill] Events read: ${result.eventsRead}`);
			console.log(`[backfill] Runs written: ${result.runsWritten}`);
			console.log(`[backfill] Recordings written: ${result.recordingsWritten}`);

			if (result.warnings.length > 0) {
				console.log('[backfill] Warnings:');
				for (const warning of result.warnings) {
					console.log(`  - ${warning}`);
				}
			}
		} catch (err) {
			sqliteState?.close();
			console.error(`[backfill] Error: ${err}`);
			process.exit(1);
		}
	});

program.parse();
