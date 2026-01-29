/**
 * Terminal Router
 *
 * HTTP API for terminal control via Ghostty's v2 REST API.
 * Proxies requests to the local Ghostty terminal emulator.
 */

import { isAbsolute, join } from 'node:path';
import type { GhosttySurfaceId } from '@lherron/shared';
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
	kind: z.enum(['clod', 'codex', 'shell']).optional(),
	command: z.string().optional(),
	resume: z
		.object({
			policy: z.enum(['auto', 'force', 'never']).optional(),
			/** CP session ID for resume - continuation key resolved via session repository */
			sessionId: z.string().optional(),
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

const LaunchSchema = z.object({
	projectId: z.string(),
	location: z.enum(['window', 'tab']).optional(),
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
	workItem: WorkItemContextSchema.optional(),
});

export interface TerminalRouterDeps {
	authToken: string;
	ghosttyClient: GhosttyClient;
	registry: IProjectRepository;
	wrkqCli: WrkqCli;
	/** Session repository for CP session lookup (resume by sessionId) */
	sessionRepository?: ISessionRepository;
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

type LaunchToolKind = 'clod' | 'codex' | 'shell';

type ResumePolicy = 'auto' | 'force' | 'never';

type WrkqTaskSummary = {
	id: string;
	slug?: string;
	title?: string;
	meta?: Record<string, unknown> | null;
};

type StatusBarInput = z.infer<typeof StatusBarSchema>;

function escapeSingleQuotes(input: string): string {
	return input.replace(/'/g, "'\\''");
}

function escapeDoubleQuotes(input: string): string {
	return input.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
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
		? `echo -ne '\\\\033]0;${escapeSingleQuotes(options.titleValue)}\\\\007'`
		: null;
	let baseCommand: string | null = null;

	if (options.toolKind === 'shell') {
		baseCommand = options.command ?? null;
	} else {
		const toolBin = options.toolKind === 'clod' ? 'clod' : 'codex';
		const prompt = options.prompt ? escapeDoubleQuotes(options.prompt) : '';
		let resumeFlag = '';
		if (options.toolKind === 'clod') {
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
		sessionRepository,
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

		const toolKind = (data.tool?.kind ?? 'clod') as LaunchToolKind;
		const resumePolicy = (data.tool?.resume?.policy ?? 'auto') as ResumePolicy;
		if (toolKind === 'shell' && !data.tool?.command) {
			return res.status(400).json({ error: 'tool.command is required when tool.kind=shell' });
		}
		if (resumePolicy === 'force' && !data.tool?.resume?.sessionId) {
			return res.status(400).json({ error: 'tool.resume.sessionId is required when policy=force' });
		}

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
				(toolKind === 'clod' && resumePolicy === 'auto'));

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
			statusbarInput.left = projectName;
		}

		if (statusbarInput.center === undefined && presetDefaults.statusCenter) {
			statusbarInput.center = presetDefaults.statusCenter;
		}

		const statusbarRequest = buildStatusbarRequest(
			Object.keys(statusbarInput).length > 0 ? statusbarInput : undefined,
			{ autoShow: true },
		);

		const envDefaults: Record<string, string> = {};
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

		// Resolve continuation key from CP session if resume is requested
		let resumeContinuationKey: string | undefined;
		const resumeSessionId = data.tool?.resume?.sessionId;
		if (resumeSessionId && resumePolicy !== 'never') {
			if (!sessionRepository) {
				log.warn('terminal.resume-no-session-repo', {
					message: 'Resume requested but sessionRepository not available',
					data: { sessionId: resumeSessionId },
				});
			} else {
				const session = sessionRepository.getSession(resumeSessionId);
				if (!session) {
					return res.status(404).json({ error: `Session not found: ${resumeSessionId}` });
				}
				if (session.harness.continuationKey) {
					resumeContinuationKey = session.harness.continuationKey;
					log.info('terminal.resume-resolved', {
						message: 'Resolved continuation key for resume',
						data: {
							sessionId: resumeSessionId,
							provider: session.harness.provider,
							hasContinuationKey: true,
						},
					});
				} else {
					log.warn('terminal.resume-no-continuation-key', {
						message: 'Session exists but has no continuation key',
						data: {
							sessionId: resumeSessionId,
							provider: session.harness.provider,
						},
					});
					if (resumePolicy === 'force') {
						return res.status(400).json({
							error: `Session ${resumeSessionId} has no continuation key for resume`,
						});
					}
				}
			}
		}

		const command = buildCommand({
			toolKind,
			prompt: data.prompt ?? presetDefaults.prompt,
			command: data.tool?.command,
			keepOpen: data.keepOpen ?? true,
			titleValue,
			resumePolicy,
			resumeContinuationKey,
		});

		if (!command) {
			return res.status(400).json({ error: 'Unable to build command for terminal launch' });
		}

		// Create run record for tracking if runManager is available
		let runId: string | undefined;
		if (runManager) {
			const run = runManager.createTerminalRun(data.projectId, {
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
		if (data.workItem?.workItemId) cpEnvVars.CP_WORK_ITEM_ID = data.workItem.workItemId;
		if (data.workItem?.roleName) cpEnvVars.CP_ROLE = data.workItem.roleName;
		if (data.workItem?.kind) cpEnvVars.CP_KIND = data.workItem.kind;

		// Add CP context to env if any vars are set
		const finalEnv = Object.keys(cpEnvVars).length > 0 ? { ...env, ...cpEnvVars } : env;

		const request: CreateTerminalRequest = {
			location: data.location,
			working_directory: workingDirectory,
			command,
			env: finalEnv,
		};

		log.info('terminal.launch', {
			message: 'Launching terminal',
			data: {
				projectId: data.projectId,
				location: request.location ?? 'window',
				preset,
				toolKind,
				origin: data.origin,
				runId,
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

			// CP-5b: Bind ghostty surface to session if resuming
			// The terminal.id is the ghostty surface UUID (GHOSTTY_SURFACE_UUID)
			if (resumeSessionId && harnessProcessManager) {
				try {
					const bindResult = harnessProcessManager.bindGhosttySurface({
						sessionId: resumeSessionId,
						projectId: data.projectId,
						ghosttySurfaceId: terminal.id as GhosttySurfaceId,
					});
					if (bindResult.success) {
						log.info('terminal.ghostty-surface-bound', {
							message: 'Ghostty surface bound to session',
							data: {
								terminalId: terminal.id,
								sessionId: resumeSessionId,
								previousSessionId: bindResult.previousSessionId,
							},
						});
					} else {
						log.warn('terminal.ghostty-surface-bind-failed', {
							message: 'Failed to bind ghostty surface to session',
							data: {
								terminalId: terminal.id,
								sessionId: resumeSessionId,
								error: bindResult.error,
							},
						});
					}
				} catch (bindError) {
					log.warn('terminal.ghostty-surface-bind-error', {
						message: 'Error binding ghostty surface to session',
						data: { terminalId: terminal.id, sessionId: resumeSessionId },
						err: { message: bindError instanceof Error ? bindError.message : 'Unknown error' },
					});
				}
			}

			return res.json({ success: true, terminalId: terminal.id, runId });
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
