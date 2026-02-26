/**
 * Terminal Router
 *
 * HTTP API for terminal control via Ghostty's v2 REST API.
 * Proxies requests to the local Ghostty terminal emulator.
 */

import { execFile } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
	type HarnessContinuationRef as AspContinuationRef,
	type ProviderDomain as AspProviderDomain,
	createAgentSpacesClient,
} from '@lherron/agent-spaces/runtime';
import { buildSpaceSpec } from '@lherron/session-agent-spaces';
import type {
	ExecTargetRef,
	GhosttySurfaceId,
	ProviderDomain,
	SessionBackendKind,
	SessionRecord,
	TmuxPaneRef,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import express from 'express';
import { z } from 'zod';
import type { HarnessProcessManager } from './harness-process-manager.js';
import { requireAuth } from './middleware/auth.js';
import type { IProjectRepository, ISessionRepository } from './repository-interfaces.js';
import type {
	CreateTerminalRequest,
	GhosttyClient,
	StatusBarRequest,
} from './services/ghostty-client.js';
import { type WrkqCli, WrkqCliError } from './services/wrkq-cli.js';
import {
	WrkqDbUnavailableError,
	WrkqNotFoundError,
	parseMeta,
	resolveWrkqDbPath,
} from './services/wrkq-utils.js';
import type { SessionBackendRouter } from './session-backend-router.js';

const log = createLogger({ component: 'control-plane' });

// Request validation schemas
const StatusBarSchema = z.object({
	left: z.string().optional(),
	center: z.string().optional(),
	right: z.string().optional(),
	visible: z.boolean().optional(),
	toggle: z.boolean().optional(),
	scope: z.enum(['surface', 'window']).optional(),
	fgColor: z.string().optional(),
	bgColor: z.string().optional(),
});

const CreateTerminalSchema = z.object({
	location: z.enum(['window', 'tab']).optional(),
	working_directory: z.string().optional(),
	command: z.string().optional(),
	env: z.record(z.string()).optional(),
	parent: z.string().optional(),
	statusbar: StatusBarSchema.optional(),
});

const TitleSchema = z.object({
	mode: z.enum(['auto', 'custom', 'off']).optional(),
	text: z.string().optional(),
	maxLen: z.number().int().positive().optional(),
});

const ToolSchema = z.object({
	kind: z.enum(['claude', 'codex', 'shell']).optional(),
	command: z.string().optional(),
	resume: z
		.object({
			policy: z.enum(['auto', 'force', 'never']).optional(),
			/** CP session ID for resume (deprecated; prefer cpSession.sessionId) */
			sessionId: z.string().optional(),
			/** Optional explicit continuation key override */
			continuationKey: z.string().optional(),
		})
		.optional(),
});

const TaskSchema = z.object({
	id: z.string(),
	slug: z.string().optional(),
	title: z.string().optional(),
});

const WorkItemContextSchema = z.object({
	workItemId: z.string().optional(),
	kind: z.string().optional(),
	roleName: z.string().optional(),
	agentId: z.string().optional(),
	parentRunId: z.string().optional(),
	workspaceId: z.string().optional(),
});

const ExecTargetSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('local') }),
	z.object({
		kind: z.literal('remote'),
		remoteRef: z.string().optional(),
		host: z.string().optional(),
		user: z.string().optional(),
	}),
]);

const HostingSchema = z.object({
	tmux: z
		.object({
			enabled: z.boolean(),
			execTarget: ExecTargetSchema.optional(),
			panePolicy: z.enum(['new']).optional(),
		})
		.optional(),
});

const CpSessionSchema = z.object({
	policy: z.enum(['new', 'resume']).optional(),
	sessionId: z.string().optional(),
	name: z.string().optional(),
	backendKind: z.enum(['asp', 'mock', 'playback']).optional(),
	model: z.string().optional(),
	aspTargetName: z.string().optional(),
});

const LaunchSchema = z.object({
	projectId: z.string(),
	location: z.enum(['window', 'tab']).optional(),
	parentSurfaceId: z.string().optional(),
	cwd: z.string().optional(),
	origin: z.string().optional(),
	preset: z.enum(['wrkq.triage', 'wrkq.implement', 'interactive']).optional(),
	prompt: z.string().optional(),
	tool: ToolSchema.optional(),
	task: TaskSchema.optional(),
	env: z.record(z.string()).optional(),
	keepOpen: z.boolean().optional(),
	title: TitleSchema.optional(),
	statusbar: StatusBarSchema.optional(),
	foregroundColor: z.string().optional(),
	backgroundColor: z.string().optional(),
	cpSession: CpSessionSchema.optional(),
	hosting: HostingSchema.optional(),
	workItem: WorkItemContextSchema.optional(),
});

export interface TerminalRouterDeps {
	authToken: string;
	ghosttyClient: GhosttyClient;
	registry: IProjectRepository;
	wrkqCli: WrkqCli;
	aspHome: string;
	/** Session repository for CP session lookup (resume by sessionId) */
	sessionRepository?: ISessionRepository;
	/** Session backend router for backend kind validation */
	sessionBackends?: SessionBackendRouter;
	/** Default backend kind for new sessions (fallback to env) */
	defaultBackendKind?: SessionBackendKind;
	/** Harness process manager for ghostty surface binding */
	harnessProcessManager?: HarnessProcessManager;
	runManager?: {
		createTerminalRun: (
			projectId: string,
			options?: {
				sessionId?: string;
				workItemId?: string;
				kind?: string;
				roleName?: string;
				agentId?: string;
				parentRunId?: string;
				workspaceId?: string;
			},
		) => { runId: string };
	};
}

const DEFAULT_TITLE_MAX_LEN = 50;
const TASK_TITLE_TRUNCATE = 30;

type LaunchPreset = 'wrkq.triage' | 'wrkq.implement' | 'interactive';

type LaunchToolKind = 'claude' | 'codex' | 'shell';

type ResumePolicy = 'auto' | 'force' | 'never';

type CliFrontend = 'claude-code' | 'codex-cli';
type ModelSource = 'explicit' | 'project' | 'none';

type WrkqTaskSummary = {
	id: string;
	slug?: string;
	title?: string;
	meta?: Record<string, unknown> | null;
};

type StatusBarInput = z.infer<typeof StatusBarSchema>;
type ExecTargetInput = z.infer<typeof ExecTargetSchema>;
type CpSessionInput = z.infer<typeof CpSessionSchema>;
type HostingInput = z.infer<typeof HostingSchema>;

function escapeSingleQuotes(input: string): string {
	return input.replace(/'/g, "'\\''");
}

function escapeDoubleQuotes(input: string): string {
	return input.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function shellQuote(input: string): string {
	if (/^[a-zA-Z0-9_./-]+$/.test(input)) return input;
	return `'${input.replace(/'/g, "'\\''")}'`;
}

function truncateText(value: string, maxLen: number): string {
	if (value.length <= maxLen) return value;
	return `${value.slice(0, Math.max(0, maxLen - 3))}...`;
}

function normalizeHexColor(input: string): string | null {
	let value = input.trim();
	if (value.startsWith('#')) value = value.slice(1);
	if (value.length !== 6) return null;
	if (!/^[0-9a-fA-F]{6}$/.test(value)) return null;
	return `#${value.toLowerCase()}`;
}

function buildColorOsc(options: {
	foreground?: string | null;
	background?: string | null;
}): string | null {
	let payload = '';
	if (options.foreground) {
		payload += `\u001b]10;${options.foreground}\u0007`;
	}
	if (options.background) {
		payload += `\u001b]11;${options.background}\u0007`;
	}
	return payload ? payload : null;
}

function buildTitleValue(options: {
	mode?: 'auto' | 'custom' | 'off';
	text?: string;
	maxLen?: number;
	projectName: string;
	task?: WrkqTaskSummary | null;
	toolKind: LaunchToolKind;
}): string | null {
	const mode = options.mode ?? 'auto';
	if (mode === 'off') return null;
	if (mode === 'custom') {
		if (!options.text) return null;
		return truncateText(options.text, options.maxLen ?? DEFAULT_TITLE_MAX_LEN);
	}
	const base = options.task?.id
		? `${options.projectName} - ${options.task.id} - ${options.task.title ?? options.task.id}`
		: `${options.projectName} - ${options.toolKind}`;
	return truncateText(base, options.maxLen ?? DEFAULT_TITLE_MAX_LEN);
}

function buildPresetDefaults(
	preset?: LaunchPreset,
	taskId?: string,
): {
	prompt?: string;
	statusCenter?: string;
} {
	if (!preset) return {};
	switch (preset) {
		case 'wrkq.triage':
			return {
				prompt: taskId
					? `Task ${taskId}: Run /triage-shaping on:\n\n  $(wrkq cat ${taskId})\n`
					: undefined,
				statusCenter: 'triage',
			};
		case 'wrkq.implement':
			return {
				prompt: taskId ? `run /implement-features for ${taskId}` : undefined,
				statusCenter: 'implement',
			};
		case 'interactive':
			return { statusCenter: 'interactive' };
		default:
			return {};
	}
}

function resolveWorkingDirectory(rootDir: string, cwd?: string): string | undefined {
	if (!cwd) return rootDir;
	return isAbsolute(cwd) ? cwd : join(rootDir, cwd);
}

/**
 * Determine if auto-resume should be attempted.
 *
 * Note: Auto-resume by task metadata is currently disabled pending EXT-3
 * (wrkq CLI update to use cp_session_id instead of sdk_session_id).
 * For now, auto-resume always returns false. Users can still force resume
 * by explicitly providing a sessionId in tool.resume.sessionId.
 */
function shouldResumeAuto(_task: WrkqTaskSummary | null | undefined): boolean {
	// TODO: Re-enable when EXT-3 provides cp_session_id on tasks
	// if (!task?.meta?.cp_session_id) return false;
	// return task.meta.triage_agent === 'agent-sdk';
	return false;
}

function normalizeCliModel(frontend: CliFrontend, model: string): string {
	const trimmed = model.trim();
	if (!trimmed) return trimmed;

	if (frontend === 'claude-code') {
		let normalized = trimmed;
		if (normalized.startsWith('claude/')) {
			normalized = normalized.slice('claude/'.length);
		}
		if (/^(opus|sonnet|haiku)-4-5$/.test(normalized)) {
			normalized = `claude-${normalized}`;
		}
		return normalized;
	}

	let normalized = trimmed;
	if (normalized.startsWith('openai-codex/')) {
		normalized = normalized.slice('openai-codex/'.length);
	}
	if (normalized.startsWith('api/')) {
		normalized = normalized.slice('api/'.length);
	}
	return normalized;
}

function isModelNotSupportedError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : '';
	return /model not supported/i.test(message);
}

function buildCommand(options: {
	toolKind: LaunchToolKind;
	prompt?: string;
	command?: string;
	keepOpen: boolean;
	titleValue?: string | null;
	resumePolicy: ResumePolicy;
	/** Continuation key to pass to --resume flag (resolved from CP session) */
	resumeContinuationKey?: string;
}): string | null {
	const setTitleCmd = options.titleValue
		? `printf '\\033]0;%s\\007' '${escapeSingleQuotes(options.titleValue)}'`
		: null;
	let baseCommand: string | null = null;

	if (options.toolKind === 'shell') {
		baseCommand = options.command ?? null;
	} else {
		const toolBin = options.toolKind === 'claude' ? 'claude' : 'codex';
		const prompt = options.prompt ? escapeDoubleQuotes(options.prompt) : '';
		let resumeFlag = '';
		if (options.toolKind === 'claude') {
			// Pass continuation key to --resume if available (for force or auto policy)
			if (options.resumeContinuationKey && options.resumePolicy !== 'never') {
				resumeFlag = `--resume ${options.resumeContinuationKey} `;
			}
		}
		baseCommand = prompt
			? `${toolBin} ${resumeFlag}"${prompt}"`
			: `${toolBin} ${resumeFlag}`.trim();
	}

	if (!baseCommand) return null;
	const segments = [setTitleCmd, baseCommand].filter(Boolean);
	let finalCommand = segments.join('; ');
	if (options.keepOpen) {
		finalCommand = `${finalCommand}; exec $SHELL -l`;
	}
	return finalCommand;
}

function buildCommandFromBase(options: {
	baseCommand: string;
	keepOpen: boolean;
	titleValue?: string | null;
}): string {
	const setTitleCmd = options.titleValue
		? `printf '\\033]0;%s\\007' '${escapeSingleQuotes(options.titleValue)}'`
		: null;
	const segments = [setTitleCmd, options.baseCommand].filter(Boolean);
	let finalCommand = segments.join('; ');
	if (options.keepOpen) {
		finalCommand = `${finalCommand}; exec $SHELL -l`;
	}
	return finalCommand;
}

function buildStatusbarRequest(
	input?: StatusBarInput,
	options: { autoShow?: boolean } = {},
): StatusBarRequest | null {
	if (!input) return null;
	const { fgColor, bgColor, ...rest } = input;
	const hasText = rest.left !== undefined || rest.center !== undefined || rest.right !== undefined;
	const hasColors = fgColor !== undefined || bgColor !== undefined;
	const shouldAutoShow =
		options.autoShow === true &&
		(hasText || hasColors) &&
		rest.visible === undefined &&
		rest.toggle === undefined;
	const request: StatusBarRequest = {
		...rest,
		...(fgColor !== undefined ? { fg: fgColor } : {}),
		...(bgColor !== undefined ? { bg: bgColor } : {}),
		...(shouldAutoShow ? { visible: true } : {}),
	};
	if (Object.keys(request).length === 0) return null;
	return request;
}

const execFileAsync = promisify(execFile);

function normalizeExecTarget(input?: ExecTargetInput): ExecTargetRef {
	if (!input || input.kind === 'local') return { kind: 'local' };
	const host = input.remoteRef ?? input.host ?? '';
	return input.user ? { kind: 'remote', host, user: input.user } : { kind: 'remote', host };
}

function buildEnvPrefix(env?: Record<string, string>): string {
	if (!env || Object.keys(env).length === 0) return '';
	const parts = Object.entries(env).map(([key, value]) => `${key}='${escapeSingleQuotes(value)}'`);
	return `env ${parts.join(' ')} `;
}

function buildTmuxSessionName(sessionId: string): string {
	const sanitized = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
	const trimmed = sanitized.length > 64 ? sanitized.slice(0, 64) : sanitized;
	return `cp_${trimmed}`;
}

async function createTmuxPane(options: {
	sessionName: string;
	command: string;
	cwd?: string;
}): Promise<{ paneId: string }> {
	const args = ['new-session', '-d', '-P', '-F', '#{pane_id}', '-s', options.sessionName];
	if (options.cwd) {
		args.push('-c', options.cwd);
	}
	args.push(options.command);
	const { stdout } = await execFileAsync('tmux', args);
	const paneId = stdout.trim().split(/\s+/)[0];
	if (!paneId) {
		throw new Error('tmux did not return a pane id');
	}
	return { paneId };
}

async function delayMs(ms: number): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendTmuxPrompt(paneId: string, prompt: string): Promise<void> {
	await execFileAsync('tmux', ['send-keys', '-t', paneId, prompt, 'Enter']);
}

async function sendGhosttyPrompt(surfaceId: string, prompt: string): Promise<void> {
	await execFileAsync('ghostmux', ['send-keys', '-t', surfaceId, prompt]);
}

async function fetchWrkqTask(
	wrkqCli: WrkqCli,
	dbPath: string,
	taskId: string,
): Promise<WrkqTaskSummary | null> {
	const data = (await wrkqCli.runJson(['cat', taskId], { dbPath })) as Array<
		Record<string, unknown>
	> | null;
	const row = data?.[0];
	if (!row) return null;
	const meta = parseMeta(row.meta);
	return {
		id: String(row.id ?? taskId),
		slug: typeof row.slug === 'string' ? row.slug : undefined,
		title: typeof row.title === 'string' ? row.title : undefined,
		meta,
	};
}

export function createTerminalRouter(deps: TerminalRouterDeps): express.Router {
	const router = express.Router();
	const {
		authToken,
		ghosttyClient,
		registry,
		wrkqCli,
		aspHome,
		sessionRepository,
		sessionBackends,
		defaultBackendKind,
		harnessProcessManager,
		runManager,
	} = deps;

	router.use(requireAuth(authToken));

	/**
	 * POST /terminal/new
	 *
	 * Create a new terminal window or tab.
	 *
	 * Request body:
	 * - location: "window" (default) or "tab"
	 * - working_directory: Initial working directory path
	 * - command: Command to execute after shell initialization
	 * - env: Environment variables as key-value pairs
	 * - parent: Parent terminal ID (auto-resolved to focused terminal for tabs if not provided)
	 *
	 * Response: Ghostty terminal object
	 */
	router.post('/new', async (req, res) => {
		const parseResult = CreateTerminalSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return res.status(400).json({
				error: 'Validation error',
				details: parseResult.error.errors.map((e) => ({
					path: e.path.join('.'),
					message: e.message,
				})),
			});
		}

		const { statusbar, ...terminalData } = parseResult.data;
		const request: CreateTerminalRequest = { ...terminalData };
		const statusbarRequest = buildStatusbarRequest(statusbar, { autoShow: true });

		// For tabs, auto-resolve parent to focused terminal if not provided
		// If no windows exist (no focused terminal), fall back to creating a window
		if (request.location === 'tab' && !request.parent) {
			try {
				const focused = await ghosttyClient.getFocusedTerminal();
				if (focused) {
					request.parent = focused.id;
				} else {
					// No focused terminal means no windows - create a window instead
					log.info('terminal.tab-fallback-to-window', {
						message: 'No focused terminal found, creating window instead of tab',
					});
					request.location = 'window';
				}
			} catch {
				// Error getting focused terminal - fall back to window
				log.info('terminal.tab-fallback-to-window', {
					message: 'Could not get focused terminal, creating window instead of tab',
				});
				request.location = 'window';
			}
		}

		log.info('terminal.create', {
			message: 'Creating terminal',
			data: { location: request.location ?? 'window', parent: request.parent },
		});

		try {
			const terminal = await ghosttyClient.createTerminal(request);

			// Set statusbar if provided
			if (statusbarRequest) {
				try {
					await ghosttyClient.setStatusBar(terminal.id, statusbarRequest);
				} catch (statusbarError) {
					// Log but don't fail terminal creation if statusbar fails
					log.warn('terminal.statusbar-failed', {
						message: 'Failed to set statusbar on new terminal',
						data: { terminalId: terminal.id },
						err: {
							message: statusbarError instanceof Error ? statusbarError.message : 'Unknown error',
						},
					});
				}
			}

			return res.json(terminal);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to create terminal';

			// Check if it's a connection error (Ghostty not running)
			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				log.warn('terminal.ghostty-unavailable', {
					message: 'Ghostty API not available',
				});
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			log.error('terminal.create-failed', {
				message: 'Failed to create terminal',
				err: { message },
			});
			return res.status(500).json({ error: message });
		}
	});

	/**
	 * POST /terminal/launch
	 *
	 * High-level terminal launch endpoint with preset-driven defaults.
	 *
	 * Request body additions:
	 * - foregroundColor: Terminal foreground color (RRGGBB or #RRGGBB)
	 * - backgroundColor: Terminal background color (RRGGBB or #RRGGBB)
	 */
	router.post('/launch', async (req, res) => {
		const parseResult = LaunchSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return res.status(400).json({
				error: 'Validation error',
				details: parseResult.error.errors.map((e) => ({
					path: e.path.join('.'),
					message: e.message,
				})),
			});
		}

		const data = parseResult.data;
		if (data.title?.mode === 'custom' && !data.title.text) {
			return res.status(400).json({ error: 'title.text is required when title.mode=custom' });
		}
		const foregroundColor = data.foregroundColor ? normalizeHexColor(data.foregroundColor) : null;
		if (data.foregroundColor && !foregroundColor) {
			return res.status(400).json({
				error: 'foregroundColor must be a hex color like RRGGBB or #RRGGBB',
			});
		}
		const backgroundColor = data.backgroundColor ? normalizeHexColor(data.backgroundColor) : null;
		if (data.backgroundColor && !backgroundColor) {
			return res.status(400).json({
				error: 'backgroundColor must be a hex color like RRGGBB or #RRGGBB',
			});
		}
		const project = registry.getProject(data.projectId);
		if (!project) {
			return res.status(404).json({ error: `Project not found: ${data.projectId}` });
		}

		const toolKind = (data.tool?.kind ?? 'claude') as LaunchToolKind;
		const resumePolicy = (data.tool?.resume?.policy ?? 'auto') as ResumePolicy;
		if (toolKind === 'shell' && !data.tool?.command) {
			return res.status(400).json({ error: 'tool.command is required when tool.kind=shell' });
		}
		const toolResumeContinuationKey = data.tool?.resume?.continuationKey;

		let preset = data.preset as LaunchPreset | undefined;
		if (!preset && !data.prompt && toolKind !== 'shell') {
			preset = 'interactive';
		}

		if ((preset === 'wrkq.triage' || preset === 'wrkq.implement') && !data.task?.id) {
			return res.status(400).json({ error: 'task.id is required for wrkq presets' });
		}

		const projectName = project.wrkqDisplayName || project.projectId;
		const workingDirectory = resolveWorkingDirectory(project.rootDir, data.cwd);

		let taskSummary: WrkqTaskSummary | null = null;
		if (data.task?.id) {
			taskSummary = {
				id: data.task.id,
				slug: data.task.slug,
				title: data.task.title,
			};
		}

		const presetDefaults = buildPresetDefaults(preset, taskSummary?.id);
		const needsTaskDetail =
			!!taskSummary?.id &&
			(!taskSummary.title ||
				!taskSummary.slug ||
				(data.title?.mode ?? 'auto') === 'auto' ||
				(toolKind === 'claude' && resumePolicy === 'auto'));

		if (needsTaskDetail && taskSummary?.id) {
			try {
				const dbPath = resolveWrkqDbPath(project);
				const fetched = await fetchWrkqTask(wrkqCli, dbPath, taskSummary.id);
				if (!fetched) {
					return res.status(404).json({ error: `Task not found: ${taskSummary.id}` });
				}
				taskSummary = {
					...fetched,
					id: taskSummary.id,
					slug: taskSummary.slug ?? fetched.slug,
					title: taskSummary.title ?? fetched.title,
				};
			} catch (error) {
				if (error instanceof WrkqDbUnavailableError) {
					return res.status(503).json({ error: error.message });
				}
				if (error instanceof WrkqNotFoundError) {
					return res.status(404).json({ error: error.message });
				}
				if (error instanceof WrkqCliError) {
					return res.status(500).json({ error: error.stderr.trim() || error.message });
				}
				throw error;
			}
		}

		const envDefaults: Record<string, string> = {};
		envDefaults.WRKQ_PROJECT_ROOT = project.wrkqDisplayName || project.projectId;
		if (taskSummary) {
			envDefaults.WRKQ_TASK_ID = taskSummary.id;
			envDefaults.WRKQ_TASK_TITLE = taskSummary.title ?? taskSummary.id;
			if (taskSummary.slug) {
				envDefaults.WRKQ_TASK_SLUG = taskSummary.slug;
			}
		}
		const env =
			data.env || Object.keys(envDefaults).length > 0
				? { ...envDefaults, ...(data.env ?? {}) }
				: undefined;

		const titleValue = buildTitleValue({
			mode: data.title?.mode,
			text: data.title?.text,
			maxLen: data.title?.maxLen,
			projectName,
			task: taskSummary,
			toolKind,
		});

		const statusbarInput: StatusBarInput = { ...(data.statusbar ?? {}) };
		if (taskSummary) {
			const truncatedTitle = truncateText(taskSummary.title ?? taskSummary.id, TASK_TITLE_TRUNCATE);
			if (statusbarInput.left === undefined) {
				statusbarInput.left = `${taskSummary.id}: ${truncatedTitle}`;
			}
			if (statusbarInput.right === undefined) {
				statusbarInput.right = projectName;
			}
		} else if (statusbarInput.left === undefined) {
			statusbarInput.left = titleValue ?? projectName;
		}

		if (statusbarInput.center === undefined && presetDefaults.statusCenter) {
			statusbarInput.center = presetDefaults.statusCenter;
		}

		const statusbarRequest = buildStatusbarRequest(
			Object.keys(statusbarInput).length > 0 ? statusbarInput : undefined,
			{ autoShow: true },
		);

		const hosting = (data.hosting ?? {}) as HostingInput;
		const tmuxRequest = hosting.tmux;
		const tmuxEnabled = tmuxRequest?.enabled === true;

		const provider: ProviderDomain =
			toolKind === 'claude' ? 'anthropic' : toolKind === 'codex' ? 'openai' : 'unknown';
		const aspProvider: AspProviderDomain | undefined =
			toolKind === 'claude' ? 'anthropic' : toolKind === 'codex' ? 'openai' : undefined;

		const cpSessionInput: CpSessionInput | undefined =
			data.cpSession ??
			(data.tool?.resume?.sessionId
				? { policy: 'resume', sessionId: data.tool.resume.sessionId }
				: undefined);
		const cpSessionPolicy = cpSessionInput?.policy ?? 'new';
		let sessionRecord: SessionRecord | undefined;

		if (!sessionRepository) {
			return res.status(503).json({ error: 'Session repository not available' });
		}

		if (cpSessionPolicy === 'new') {
			const backendKind = (cpSessionInput?.backendKind ??
				project.sessionBackend?.kind ??
				defaultBackendKind ??
				'asp') as SessionBackendKind;

			if (sessionBackends && !sessionBackends.isKindSupported(backendKind)) {
				return res.status(400).json({ error: `Unsupported backendKind: ${backendKind}` });
			}

			const backendConfig =
				cpSessionInput?.model || cpSessionInput?.aspTargetName
					? {
							config: {
								...(cpSessionInput?.model ? { model: cpSessionInput.model } : {}),
								...(cpSessionInput?.aspTargetName
									? { aspTargetName: cpSessionInput.aspTargetName }
									: {}),
							},
						}
					: undefined;

			sessionRecord = sessionRepository.createSession({
				projectId: data.projectId,
				backendKind,
				name: cpSessionInput?.name,
				provider,
				backend: backendConfig,
				...(toolKind === 'claude' ? { source: { kind: 'claude-code', interactive: true } } : {}),
			});
		} else if (cpSessionPolicy === 'resume') {
			const resumeSessionId = cpSessionInput?.sessionId;
			if (!resumeSessionId) {
				return res.status(400).json({ error: 'cpSession.sessionId is required for resume' });
			}
			const existing = sessionRepository.getSession(resumeSessionId);
			if (!existing) {
				return res.status(404).json({ error: `Session not found: ${resumeSessionId}` });
			}
			if (existing.projectId !== data.projectId) {
				return res.status(400).json({ error: 'session does not belong to project' });
			}
			if (cpSessionInput?.backendKind && cpSessionInput.backendKind !== existing.backendKind) {
				return res.status(400).json({ error: 'session backendKind mismatch' });
			}
			if (cpSessionInput?.model) {
				const existingModel = existing.backend?.config?.model;
				if (existingModel && existingModel !== cpSessionInput.model) {
					return res.status(400).json({ error: 'session model mismatch' });
				}
			}
			if (cpSessionInput?.aspTargetName) {
				const existingTarget = existing.backend?.config?.aspTargetName;
				if (existingTarget && existingTarget !== cpSessionInput.aspTargetName) {
					return res.status(400).json({ error: 'session aspTargetName mismatch' });
				}
			}
			if (sessionBackends && !sessionBackends.isKindSupported(existing.backendKind)) {
				return res.status(400).json({ error: `Unsupported backendKind: ${existing.backendKind}` });
			}
			sessionRecord = existing;
		} else {
			return res.status(400).json({ error: `Unsupported cpSession policy: ${cpSessionPolicy}` });
		}

		if (cpSessionPolicy === 'resume' && sessionRecord?.active?.ghosttySurfaceId) {
			return res.status(409).json({
				error: 'session already has active bindings',
				sessionId: sessionRecord.sessionId,
				active: {
					ghosttySurfaceId: sessionRecord.active.ghosttySurfaceId,
					...(sessionRecord.active.tmuxPane ? { tmuxPane: sessionRecord.active.tmuxPane } : {}),
					...(sessionRecord.active.harnessProcessId
						? { harnessProcessId: sessionRecord.active.harnessProcessId }
						: {}),
				},
			});
		}
		if (
			cpSessionPolicy === 'resume' &&
			tmuxEnabled &&
			(sessionRecord?.active?.tmuxPane || sessionRecord?.active?.harnessProcessId)
		) {
			return res.status(409).json({
				error: 'session already has active bindings',
				sessionId: sessionRecord.sessionId,
				active: {
					...(sessionRecord.active?.ghosttySurfaceId
						? { ghosttySurfaceId: sessionRecord.active.ghosttySurfaceId }
						: {}),
					...(sessionRecord.active?.tmuxPane ? { tmuxPane: sessionRecord.active.tmuxPane } : {}),
					...(sessionRecord.active?.harnessProcessId
						? { harnessProcessId: sessionRecord.active.harnessProcessId }
						: {}),
				},
			});
		}

		// Resolve continuation key from CP session if resume is requested
		let resumeContinuationKey: string | undefined = toolResumeContinuationKey;
		if (!resumeContinuationKey && resumePolicy !== 'never') {
			const sessionKey = sessionRecord?.harness?.continuationKey;
			if (sessionKey) {
				resumeContinuationKey = sessionKey;
				log.info('terminal.resume-resolved', {
					message: 'Resolved continuation key for resume',
					data: {
						sessionId: sessionRecord?.sessionId,
						provider: sessionRecord?.harness?.provider,
						hasContinuationKey: true,
					},
				});
			}
		}
		if (resumePolicy === 'force' && !resumeContinuationKey) {
			return res.status(400).json({
				error: 'resume continuationKey is required when policy=force',
			});
		}

		// Create run record for tracking if runManager is available
		let runId: string | undefined;
		if (runManager) {
			const run = runManager.createTerminalRun(data.projectId, {
				sessionId: sessionRecord?.sessionId,
				workItemId: data.workItem?.workItemId,
				kind: data.workItem?.kind,
				roleName: data.workItem?.roleName,
				agentId: data.workItem?.agentId,
				parentRunId: data.workItem?.parentRunId,
				workspaceId: data.workItem?.workspaceId,
			});
			runId = run.runId;
		}

		// Build CP context environment variables
		const cpEnvVars: Record<string, string> = {};
		if (runId) cpEnvVars.CP_RUN_ID = runId;
		if (sessionRecord?.sessionId) cpEnvVars.CP_SESSION_ID = sessionRecord.sessionId;
		if (data.workItem?.workItemId) cpEnvVars.CP_WORK_ITEM_ID = data.workItem.workItemId;
		if (data.workItem?.roleName) cpEnvVars.CP_ROLE = data.workItem.roleName;
		if (data.workItem?.kind) cpEnvVars.CP_KIND = data.workItem.kind;

		// Add CP context to env if any vars are set
		const finalEnv =
			env || Object.keys(cpEnvVars).length > 0 ? { ...(env ?? {}), ...cpEnvVars } : undefined;
		const promptValue = data.prompt ?? presetDefaults.prompt;

		let command: string | null = null;
		let invocationEnv: Record<string, string> | undefined;
		const sessionBackendKind = sessionRecord?.backendKind ?? 'asp';

		if (toolKind === 'shell') {
			command = buildCommand({
				toolKind,
				prompt: promptValue,
				command: data.tool?.command,
				keepOpen: data.keepOpen ?? true,
				titleValue,
				resumePolicy,
				resumeContinuationKey,
			});
			if (!command) {
				return res.status(400).json({ error: 'Unable to build command for terminal launch' });
			}
		} else {
			if (sessionBackendKind !== 'asp') {
				command = buildCommand({
					toolKind,
					prompt: promptValue,
					command: data.tool?.command,
					keepOpen: data.keepOpen ?? true,
					titleValue,
					resumePolicy,
					resumeContinuationKey,
				});
				if (!command) {
					return res.status(400).json({ error: 'Unable to build command for terminal launch' });
				}
			} else {
				const spec = buildSpaceSpec(project, cpSessionInput?.aspTargetName);
				if (!spec) {
					return res
						.status(400)
						.json({ error: 'Project has no ASP target configured in sessionBackend' });
				}
				const frontend = toolKind === 'claude' ? 'claude-code' : 'codex-cli';
				const interactionMode = 'interactive';
				const continuation: AspContinuationRef | undefined =
					resumeContinuationKey && aspProvider
						? { provider: aspProvider, key: resumeContinuationKey }
						: undefined;
				const rawModelOverride =
					cpSessionInput?.model ??
					(project.sessionBackend?.kind === 'asp' ? project.sessionBackend.model : undefined);
				const modelSource: ModelSource = cpSessionInput?.model
					? 'explicit'
					: project.sessionBackend?.kind === 'asp' && project.sessionBackend.model
						? 'project'
						: 'none';
				const modelOverride = rawModelOverride
					? normalizeCliModel(frontend, rawModelOverride)
					: undefined;
				const agentSpacesClient = createAgentSpacesClient();
				const buildInvocationSpec = async (model?: string) => {
					const result = await agentSpacesClient.buildProcessInvocationSpec({
						cpSessionId: sessionRecord?.sessionId ?? '',
						aspHome,
						spec,
						provider: aspProvider ?? 'anthropic',
						frontend,
						model,
						interactionMode,
						ioMode: 'pty',
						continuation,
						cwd: workingDirectory ?? project.rootDir,
						env: finalEnv,
					});
					return result.spec;
				};

				let invocationSpec;
				try {
					invocationSpec = await buildInvocationSpec(modelOverride);
				} catch (error) {
					if (modelOverride && modelSource !== 'explicit' && isModelNotSupportedError(error)) {
						log.warn('terminal.launch-model-fallback', {
							trace: { projectId: data.projectId },
							data: { toolKind, modelOverride },
						});
						try {
							invocationSpec = await buildInvocationSpec(undefined);
						} catch (fallbackError) {
							const message =
								fallbackError instanceof Error
									? fallbackError.message
									: 'Failed to build invocation spec';
							return res.status(400).json({ error: message });
						}
					} else {
						const message =
							error instanceof Error ? error.message : 'Failed to build invocation spec';
						return res.status(400).json({ error: message });
					}
				}

				const baseCommand = invocationSpec.argv.map(shellQuote).join(' ');
				command = buildCommandFromBase({
					baseCommand,
					keepOpen: data.keepOpen ?? true,
					titleValue,
				});
				invocationEnv = invocationSpec.env;
			}
		}

		if (!command) {
			return res.status(400).json({ error: 'Unable to build command for terminal launch' });
		}
		const launchEnv = invocationEnv ?? finalEnv;

		let tmuxPaneRef: TmuxPaneRef | undefined;
		let tmuxSessionName: string | undefined;
		let tmuxExecTarget: ExecTargetRef | undefined;
		if (tmuxEnabled) {
			const panePolicy = tmuxRequest?.panePolicy ?? 'new';
			if (panePolicy !== 'new') {
				return res.status(400).json({ error: `Unsupported tmux.panePolicy: ${panePolicy}` });
			}
			const execTarget = normalizeExecTarget(tmuxRequest?.execTarget);
			if (execTarget.kind === 'remote') {
				return res.status(400).json({ error: 'Remote tmux execTarget is not supported yet' });
			}
			if (!sessionRecord?.sessionId) {
				return res.status(500).json({ error: 'Session not resolved for tmux hosting' });
			}
			tmuxExecTarget = execTarget;
			tmuxSessionName = buildTmuxSessionName(sessionRecord.sessionId);
			const tmuxCommand = `${buildEnvPrefix(launchEnv)}${command}`;
			try {
				const tmuxPane = await createTmuxPane({
					sessionName: tmuxSessionName,
					command: tmuxCommand,
					cwd: workingDirectory,
				});
				tmuxPaneRef = { execTarget, paneId: tmuxPane.paneId };
			} catch (error) {
				const message = error instanceof Error ? error.message : 'Failed to create tmux pane';
				log.error('terminal.tmux-create-failed', {
					message: 'Failed to create tmux pane',
					err: { message },
				});
				return res.status(500).json({ error: message });
			}
		}

		const terminalCommand = tmuxEnabled ? `tmux attach -t ${tmuxSessionName}` : command;

		const request: CreateTerminalRequest = {
			location: data.location,
			working_directory: tmuxEnabled ? undefined : workingDirectory,
			command: terminalCommand,
			env: tmuxEnabled ? undefined : launchEnv,
			parent: data.parentSurfaceId,
		};

		log.info('terminal.launch', {
			message: 'Launching terminal',
			data: {
				projectId: data.projectId,
				location: request.location ?? 'window',
				preset,
				toolKind,
				origin: data.origin,
				sessionId: sessionRecord?.sessionId,
				runId,
				tmuxEnabled,
				tmuxPaneId: tmuxPaneRef?.paneId,
				workItemId: data.workItem?.workItemId,
				roleName: data.workItem?.roleName,
				kind: data.workItem?.kind,
			},
		});

		try {
			const terminal = await ghosttyClient.createTerminal(request);

			if (statusbarRequest) {
				try {
					await ghosttyClient.setStatusBar(terminal.id, statusbarRequest);
				} catch (statusbarError) {
					log.warn('terminal.statusbar-failed', {
						message: 'Failed to set statusbar on new terminal',
						data: { terminalId: terminal.id },
						err: {
							message: statusbarError instanceof Error ? statusbarError.message : 'Unknown error',
						},
					});
				}
			}

			const colorPayload = buildColorOsc({
				foreground: foregroundColor,
				background: backgroundColor,
			});
			if (colorPayload) {
				try {
					await ghosttyClient.sendOutput(terminal.id, colorPayload);
				} catch (outputError) {
					log.warn('terminal.color-output-failed', {
						message: 'Failed to send terminal color output',
						data: { terminalId: terminal.id },
						err: {
							message: outputError instanceof Error ? outputError.message : 'Unknown error',
						},
					});
				}
			}

			let harnessProcessId: string | undefined;
			if (harnessProcessManager && sessionRecord) {
				try {
					const process = harnessProcessManager.createProcess({
						sessionId: sessionRecord.sessionId,
						projectId: data.projectId,
						provider,
						frontend:
							toolKind === 'claude'
								? 'claude-code'
								: toolKind === 'codex'
									? 'codex-cli'
									: 'codex-cli',
						interactionMode: 'interactive',
						ioMode: 'pty',
						execTarget: tmuxExecTarget ?? { kind: 'local' },
					});
					harnessProcessId = process.processId;

					if (tmuxPaneRef) {
						const bindResult = harnessProcessManager.bindTmuxPane({
							sessionId: sessionRecord.sessionId,
							projectId: data.projectId,
							tmuxPane: tmuxPaneRef,
							harnessProcessId,
						});
						if (!bindResult.success) {
							log.warn('terminal.tmux-pane-bind-failed', {
								message: 'Failed to bind tmux pane to session',
								data: {
									sessionId: sessionRecord.sessionId,
									paneId: tmuxPaneRef.paneId,
									error: bindResult.error,
								},
							});
						}
					}

					const ghosttyBind = harnessProcessManager.bindGhosttySurface({
						sessionId: sessionRecord.sessionId,
						projectId: data.projectId,
						ghosttySurfaceId: terminal.id as GhosttySurfaceId,
						harnessProcessId,
					});
					if (!ghosttyBind.success) {
						log.warn('terminal.ghostty-surface-bind-failed', {
							message: 'Failed to bind ghostty surface to session',
							data: {
								terminalId: terminal.id,
								sessionId: sessionRecord.sessionId,
								error: ghosttyBind.error,
							},
						});
					}
				} catch (bindError) {
					log.warn('terminal.harness-process-bind-error', {
						message: 'Error binding harness process to session',
						data: { terminalId: terminal.id, sessionId: sessionRecord.sessionId },
						err: { message: bindError instanceof Error ? bindError.message : 'Unknown error' },
					});
				}
			}

			if (toolKind !== 'shell' && promptValue) {
				try {
					await delayMs(350);
					if (tmuxPaneRef) {
						await sendTmuxPrompt(tmuxPaneRef.paneId, promptValue);
					} else {
						await sendGhosttyPrompt(terminal.id, promptValue);
					}
				} catch (promptError) {
					log.warn('terminal.prompt-inject-failed', {
						message: 'Failed to inject prompt into interactive session',
						data: { terminalId: terminal.id, tmuxPaneId: tmuxPaneRef?.paneId },
						err: {
							message: promptError instanceof Error ? promptError.message : 'Unknown error',
						},
					});
				}
			}

			const links: Record<string, string> = {};
			if (sessionRecord?.sessionId) {
				links.sessionEventsSse = `/sessions/${sessionRecord.sessionId}/events/stream`;
				links.session = `/admin/sessions/${sessionRecord.sessionId}`;
			}
			if (runId) {
				links.run = `/admin/runs/${runId}`;
			}

			return res.json({
				success: true,
				...(sessionRecord?.sessionId ? { sessionId: sessionRecord.sessionId } : {}),
				...(runId ? { runId } : {}),
				...(harnessProcessId ? { harnessProcessId } : {}),
				...(tmuxPaneRef ? { tmuxPane: tmuxPaneRef } : {}),
				ghosttySurfaceId: terminal.id,
				terminalId: terminal.id,
				...(Object.keys(links).length > 0 ? { links } : {}),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to create terminal';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				log.warn('terminal.ghostty-unavailable', {
					message: 'Ghostty API not available',
				});
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			log.error('terminal.launch-failed', {
				message: 'Failed to launch terminal',
				err: { message },
			});
			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/list
	 *
	 * List all terminals.
	 *
	 * Response: Array of Ghostty terminal objects
	 */
	router.get('/list', async (req, res) => {
		try {
			const terminals = await ghosttyClient.listTerminals();
			return res.json({ terminals });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to list terminals';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/focused
	 *
	 * Get the currently focused terminal.
	 *
	 * Response: Ghostty terminal object or null
	 */
	router.get('/focused', async (req, res) => {
		try {
			const terminal = await ghosttyClient.getFocusedTerminal();
			if (!terminal) {
				return res.status(404).json({ error: 'No focused terminal' });
			}
			return res.json(terminal);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to get focused terminal';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/status
	 *
	 * Check if the Ghostty API is available.
	 *
	 * Response: { available: boolean }
	 */
	router.get('/status', async (req, res) => {
		const available = await ghosttyClient.isAvailable();
		return res.json({ available });
	});

	/**
	 * GET /terminal/screen/:id
	 *
	 * Capture full screen contents including scrollback (like tmux capture-pane -p).
	 *
	 * Response: { id: string, contents: string }
	 */
	router.get('/screen/:id', async (req, res) => {
		const { id } = req.params;

		try {
			const screen = await ghosttyClient.getScreen(id);
			return res.json(screen);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to capture screen';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/visible/:id
	 *
	 * Capture only the visible screen contents (without scrollback).
	 *
	 * Response: { contents: string }
	 */
	router.get('/visible/:id', async (req, res) => {
		const { id } = req.params;

		try {
			const contents = await ghosttyClient.getVisible(id);
			return res.json({ contents });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to capture visible screen';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * GET /terminal/selection/:id
	 *
	 * Get the current text selection from a terminal.
	 *
	 * Response: { selection: string | null }
	 */
	router.get('/selection/:id', async (req, res) => {
		const { id } = req.params;

		try {
			const selection = await ghosttyClient.getSelection(id);
			return res.json({ selection });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to get selection';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			return res.status(500).json({ error: message });
		}
	});

	/**
	 * POST /terminal/statusbar/:id
	 *
	 * Set the programmable status bar for a terminal.
	 *
	 * Request body:
	 * - left: Left-aligned text
	 * - center: Center-aligned text
	 * - right: Right-aligned text
	 * - visible: Show/hide the status bar
	 * - toggle: Toggle visibility (takes precedence over visible)
	 * - scope: "surface" (default) or "window"
	 * - fgColor: Foreground (text) color
	 * - bgColor: Background color
	 *
	 * Response: { success: true }
	 */
	router.post('/statusbar/:id', async (req, res) => {
		const { id } = req.params;

		const parseResult = StatusBarSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return res.status(400).json({
				error: 'Validation error',
				details: parseResult.error.errors.map((e) => ({
					path: e.path.join('.'),
					message: e.message,
				})),
			});
		}

		const statusbarRequest = buildStatusbarRequest(parseResult.data);

		// Require at least one field
		if (!statusbarRequest || Object.keys(statusbarRequest).length === 0) {
			return res.status(400).json({
				error:
					'At least one of left, center, right, visible, toggle, fgColor, or bgColor is required',
			});
		}

		log.info('terminal.set-statusbar', {
			message: 'Setting terminal statusbar',
			data: { terminalId: id, ...statusbarRequest },
		});

		try {
			await ghosttyClient.setStatusBar(id, statusbarRequest);
			return res.json({ success: true });
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to set statusbar';

			if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
				return res.status(503).json({
					error: 'Ghostty not available',
					message: 'The Ghostty terminal emulator is not running or the API is not enabled',
				});
			}

			if (message.includes('404')) {
				return res.status(404).json({ error: 'Terminal not found' });
			}

			log.error('terminal.set-statusbar-failed', {
				message: 'Failed to set statusbar',
				data: { terminalId: id },
				err: { message },
			});
			return res.status(500).json({ error: message });
		}
	});

	return router;
}
