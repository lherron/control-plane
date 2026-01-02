#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { PiSessionBackend } from '../packages/session-pi/dist/pi-backend.js';
import { createPiSession } from '../packages/session-pi/dist/pi-session.js';

const USAGE = `
pi-direct.mjs --project <id> --prompt <text> [options]

Options:
  --mode <backend|session>   Use PiSessionBackend (default) or direct PiSession
  --project <id>             Project ID (required)
  --prompt <text>            Prompt text (required)
  --provider <name>          Override provider (e.g. anthropic)
  --model <id>               Override model id (e.g. claude-opus-4-5)
  --thinking <none|low|medium|high>
  --session-id <id>          Session id to scope to
  --run-id <id>              Run id to tag events
  --state-dir <path>         Rex state dir (default: ~/.control-plane/state or CP_STATE_DIR)
  --wait-ms <n>              Wait before shutdown (default: 15000)
  --no-persist               Disable session persistence (session mode only)
  -h, --help                 Show this help
`;

function parseArgs(argv) {
	const args = {
		mode: 'backend',
		waitMs: 15000,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		switch (arg) {
			case '--mode':
				args.mode = argv[++i] ?? args.mode;
				break;
			case '--project':
				args.projectId = argv[++i];
				break;
			case '--prompt':
				args.prompt = argv[++i];
				break;
			case '--provider':
				args.provider = argv[++i];
				break;
			case '--model':
				args.model = argv[++i];
				break;
			case '--thinking':
				args.thinkingLevel = argv[++i];
				break;
			case '--session-id':
				args.sessionId = argv[++i];
				break;
			case '--run-id':
				args.runId = argv[++i];
				break;
			case '--state-dir':
				args.stateDir = argv[++i];
				break;
			case '--wait-ms':
				args.waitMs = Number(argv[++i]);
				break;
			case '--no-persist':
				args.persist = false;
				break;
			case '--help':
			case '-h':
				console.log(USAGE.trim());
				process.exit(0);
				break;
			default:
				if (!arg.startsWith('--') && !args.prompt) {
					args.prompt = arg;
				} else {
					console.error(`Unknown arg: ${arg}`);
					console.log(USAGE.trim());
					process.exit(1);
				}
		}
	}
	return args;
}

function summarizeEvent(event) {
	switch (event.type) {
		case 'message_update':
			return {
				textDeltaLen: event.textDelta?.length ?? 0,
				contentBlocks: event.contentBlocks?.length ?? 0,
			};
		case 'message_end': {
			const content = event.message?.content;
			const contentLen = typeof content === 'string' ? content.length : content?.length ?? 0;
			return { contentLen };
		}
		case 'tool_execution_end':
			return { toolUseId: event.toolUseId, toolName: event.toolName };
		default:
			return {};
	}
}

async function loadProject(stateDir, projectId) {
	const projectsPath = join(stateDir, 'projects.json');
	const raw = JSON.parse(await readFile(projectsPath, 'utf8'));
	const project = raw.projects?.[projectId];
	if (!project) {
		const known = Object.keys(raw.projects ?? {});
		throw new Error(`Unknown projectId: ${projectId}. Known: ${known.join(', ')}`);
	}
	return project;
}

function buildProjectConfig(project, overrides) {
	const sessionBackend =
		project.sessionBackend?.kind === 'pi' ? { ...project.sessionBackend } : { kind: 'pi' };
	if (overrides.provider) sessionBackend.provider = overrides.provider;
	if (overrides.model) sessionBackend.model = overrides.model;
	if (overrides.thinkingLevel) sessionBackend.thinkingLevel = overrides.thinkingLevel;
	if (overrides.persist === false) sessionBackend.persistSessions = false;
	return { ...project, sessionBackend };
}

async function main() {
	const args = parseArgs(process.argv.slice(2));
	if (!args.projectId || !args.prompt) {
		console.log(USAGE.trim());
		process.exit(1);
	}

	const stateDir = args.stateDir ?? process.env.CP_STATE_DIR ?? join(homedir(), '.rex', 'state');
	const oauthPath = join(homedir(), '.pi', 'agent', 'oauth.json');
	if (!existsSync(oauthPath)) {
		console.warn(`[pi-direct] Warning: missing OAuth file at ${oauthPath}`);
	}

	const project = await loadProject(stateDir, args.projectId);
	const projectConfig = buildProjectConfig(project, args);
	const runId = args.runId ?? `pi-direct-${Date.now()}`;
	const sessionId = args.sessionId;

	const hookEventBus = {
		emitHook: (projectId, hook) => {
			const name = hook?.hook_event_name ?? hook?.hookName ?? hook?.hook ?? 'hook';
			console.log(`[hook] ${projectId} ${name}`);
		},
		requestPermission: async () => ({ decision: 'allow' }),
		isToolAutoAllowed: () => true,
	};

	const emitRexEvent = (projectId, event, eventRunId) => {
		const summary = summarizeEvent(event);
		console.log(`[event] ${projectId} ${event.type} ${eventRunId ?? ''}`.trim(), summary);
	};

	if (args.mode === 'session') {
		const config = {
			projectId: projectConfig.projectId,
			cwd: projectConfig.rootDir,
			model: projectConfig.sessionBackend?.model,
			provider: projectConfig.sessionBackend?.provider,
			thinkingLevel: projectConfig.sessionBackend?.thinkingLevel ?? 'none',
			additionalTools: projectConfig.sessionBackend?.additionalTools,
			persistSessions: projectConfig.sessionBackend?.persistSessions ?? true,
			stateDir,
			projectCode: projectConfig.code,
			codeSource: projectConfig.sessionBackend?.codeSource,
			materializedDir: projectConfig.sessionBackend?.materializedDir,
			materializedCwd: projectConfig.sessionBackend?.materializedCwd,
			systemPrompt: projectConfig.sessionBackend?.systemPrompt,
			customSessionId: sessionId,
		};

		const session = await createPiSession(config, hookEventBus, emitRexEvent);
		await session.start();
		await session.sendPrompt(args.prompt, runId);
		await new Promise((resolve) => setTimeout(resolve, args.waitMs));
		await session.stop('pi-direct done');
		return;
	}

	const backend = new PiSessionBackend(
		() => projectConfig,
		hookEventBus,
		emitRexEvent,
		{ stateDir },
	);

	await backend.ensureStarted(projectConfig, sessionId ? { sessionId } : undefined);
	await backend.sendUserPrompt(args.projectId, args.prompt, { runId, sessionId });
	await new Promise((resolve) => setTimeout(resolve, args.waitMs));
	await backend.stopAll('pi-direct done');
}

main().catch((error) => {
	console.error(`[pi-direct] Failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
});
