import { resolve as resolvePath } from 'node:path';
import type {
	AttachmentRef,
	HookPermissionResponse,
	ProjectConfig,
	ProjectId,
	PromptContext,
	RunKind,
	SessionBackend,
	SessionBackendKind,
	SessionId,
	SessionRecord,
	SessionStatus,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';
import type { PiSession } from './pi-session.js';
import { type PiSessionConfig, createPiSession } from './pi-session.js';

/**
 * Adapter interface for Rex's hook event bus.
 * This allows the pi backend to emit hooks and request permissions from Rex.
 */
export interface PiHookEventBusAdapter {
	emitHook(projectId: ProjectId, hook: Record<string, unknown>): void;
	requestPermission(
		projectId: ProjectId,
		hook: Record<string, unknown>,
	): Promise<HookPermissionResponse>;
	isToolAutoAllowed(projectId: ProjectId, toolName: string): boolean;
}

/**
 * Callback to emit Rex session events directly to the EventHub.
 */
export type EmitRexEvent = (
	projectId: ProjectId,
	event: import('@lherron/shared').RexSessionEvent,
	runId?: string,
) => void;

/**
 * Configuration options for PiSessionBackend.
 */
export interface PiSessionBackendOptions {
	/** Default model to use if not specified in space config */
	defaultModel?: string;
	/** Default provider to use if not specified in space config */
	defaultProvider?: string;
	/** Default thinking level */
	defaultThinkingLevel?: 'none' | 'low' | 'medium' | 'high';
	/** State directory for pi sessions (default: CP_STATE_DIR/pi) */
	stateDir?: string;
	/** Optional injection provider for runtime code injections */
	injectionProvider?: {
		getSessionInjections: (sessionId: string) => import('@lherron/shared').CodeInjection[];
		consumeRunInjections: (sessionId: string) => import('@lherron/shared').CodeInjection[];
	};
	/** Optional agent-spaces service for pi-sdk bundle materialization */
	agentSpaces?: {
		materializePiSdkForProject(project: ProjectConfig): Promise<{ bundleRoot: string } | null>;
	} | null;
}

/**
 * Generate a key for session storage.
 * Uses sessionId if provided, otherwise falls back to projectId for backward compatibility.
 */
function sessionKey(projectId: ProjectId, sessionId?: SessionId): string {
	return sessionId ? `${projectId}:${sessionId}` : projectId;
}

/**
 * SessionBackend implementation using pi-coding-agent.
 *
 * This backend:
 * - Runs pi-coding-agent as an in-process session
 * - Forwards pi's AgentSessionEvent directly to Rex's EventHub
 * - Integrates with Rex's permission system via tool wrapping
 * - Supports multiple sessions per project (threaded sessions)
 */
export class PiSessionBackend implements SessionBackend {
	private readonly sessions = new Map<string, { session: PiSession; model?: string }>();

	constructor(
		private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
		private readonly hookEventBus: PiHookEventBusAdapter,
		private readonly emitRexEvent: EmitRexEvent,
		private readonly options: PiSessionBackendOptions = {},
		private readonly getSession?: (sessionId: SessionId) => SessionRecord | undefined,
	) {}

	/**
	 * Ensure a pi session is started for the project.
	 * When session is provided, creates/manages a session-specific instance.
	 */
	async ensureStarted(project: ProjectConfig, session?: SessionRecord): Promise<void> {
		const key = sessionKey(project.projectId, session?.sessionId);
		const existing = this.sessions.get(key);
		if (existing?.session.isHealthy()) {
			return;
		}

		// Clean up any existing unhealthy session
		if (existing) {
			await existing.session.stop('restarting');
			this.sessions.delete(key);
		}

		await this.startSession(project, session);
	}

	async previewPrompt(
		projectId: ProjectId,
		sessionId?: SessionId,
		userPrompt?: string,
	): Promise<PromptContext> {
		const key = sessionKey(projectId, sessionId);
		const session = this.sessions.get(key);
		if (!session || !session.session.isHealthy()) {
			const sessionDesc = sessionId ? `session ${sessionId}` : `project ${projectId}`;
			throw new Error(`No healthy pi session for ${sessionDesc}`);
		}
		return session.session.previewPrompt(userPrompt);
	}

	/**
	 * Restart the session for a project.
	 * When sessionId is provided, restarts only that session.
	 */
	async restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void> {
		const key = sessionKey(projectId, sessionId);
		const existing = this.sessions.get(key);
		if (existing) {
			await existing.session.stop(reason ?? 'restart requested');
			this.sessions.delete(key);
		}

		const project = this.getProject(projectId);
		if (project) {
			// Note: For full session-aware restart, caller should provide SessionRecord
			// This maintains backward compatibility for project-level restarts
			await this.ensureStarted(project);
		}
	}

	/**
	 * Get the status of the pi session for a project.
	 * When sessionId is provided, returns status for that specific session.
	 */
	async status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus> {
		const key = sessionKey(projectId, sessionId);
		const session = this.sessions.get(key);

		if (!session) {
			return {
				projectId,
				sessionId,
				healthy: false,
				backendKind: 'pi',
			};
		}

		return {
			projectId,
			sessionId,
			healthy: session.session.isHealthy(),
			backendKind: 'pi',
			pid: process.pid, // Pi runs in-process
			sdkSessionId: session.session.getSessionId(),
			lastSeenAt: session.session.getLastActivityAt(),
		};
	}

	/**
	 * Send a user prompt to the pi session.
	 * When sessionId is provided in opts, routes to that specific session.
	 */
	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: {
			attachments?: AttachmentRef[];
			runId?: string;
			sessionId?: SessionId;
			workItemId?: WorkItemId;
			kind?: RunKind;
			role?: WorkItemRoleName;
			model?: string;
			backendKind?: SessionBackendKind;
			traceId?: string;
		},
	): Promise<void> {
		const key = sessionKey(projectId, opts?.sessionId);
		const overrideModel = this.normalizeModelOverride(opts?.model);
		let entry = this.sessions.get(key);
		if (!entry || !entry.session.isHealthy() || (overrideModel && overrideModel !== entry.model)) {
			const project = this.getProject(projectId);
			if (!project) {
				throw new Error(`Unknown projectId: ${projectId}`);
			}
			const sessionRecord =
				opts?.sessionId && this.getSession ? this.getSession(opts.sessionId) : undefined;
			if (entry) {
				await entry.session.stop('restarting');
				this.sessions.delete(key);
			}
			await this.startSession(project, sessionRecord, overrideModel);
			entry = this.sessions.get(key);
		}

		if (!entry || !entry.session.isHealthy()) {
			const sessionDesc = opts?.sessionId ? `session ${opts.sessionId}` : `project ${projectId}`;
			throw new Error(`No healthy pi session for ${sessionDesc}`);
		}

		// Build prompt with attachments if present
		let content = text;
		if (opts?.attachments?.length) {
			const attachmentLines = opts.attachments.map((a) => {
				if (a.kind === 'url') {
					return `- ${a.url ?? '[url]'}${a.filename ? ` (${a.filename})` : ''}`;
				}
				return `- ${a.filename ?? '[file]'}${a.sha256 ? ` (${a.sha256})` : ''}`;
			});
			content += `\n\nAttachments:\n${attachmentLines.join('\n')}`;
		}

		// Pass the CP's runId for event correlation
		await entry.session.sendPrompt(content, opts?.runId);
	}

	/**
	 * Resolve session configuration from project config and optional session record.
	 */
	private async resolveSessionConfig(
		project: ProjectConfig,
		session?: SessionRecord,
		overrides?: { model?: string },
	): Promise<PiSessionConfig> {
		const backend = project.sessionBackend;
		const piConfig = backend?.kind === 'pi' ? backend : undefined;
		const codeSource = piConfig?.codeSource ?? 'injected';
		const materializedDir = piConfig?.materializedDir;
		const materializedCwd = piConfig?.materializedCwd ?? 'project';
		const resolvedMaterializedDir = materializedDir
			? materializedDir.startsWith('/')
				? materializedDir
				: resolvePath(project.rootDir, materializedDir)
			: undefined;
		const resolvedCwd =
			codeSource === 'materialized' && resolvedMaterializedDir && materializedCwd === 'materialized'
				? resolvedMaterializedDir
				: project.rootDir;

		// Determine session-specific path for persistence
		// Priority: stored path > generate from stateDir + sessionId > undefined (use cwd)
		let customSessionPath: string | undefined = session?.backend?.sessionPath;
		if (!customSessionPath && session?.sessionId && this.options.stateDir) {
			// Generate path: <stateDir>/pi/<projectId>/<sessionId>
			customSessionPath = `${this.options.stateDir}/pi/${project.projectId}/${session.sessionId}`;
		}

		let piSdkBundleDir: string | undefined;
		const hasAgentSpacesConfig =
			(project.agentSpaces && project.agentSpaces.length > 0) || Boolean(project.aspTarget);
		if (this.options.agentSpaces && hasAgentSpacesConfig) {
			const bundle = await this.options.agentSpaces.materializePiSdkForProject(project);
			piSdkBundleDir = bundle?.bundleRoot;
		}

		// Session-level config overrides (like agent-sdk-session supports)
		const sessionConfig = session?.backend?.config as
			| { model?: string; provider?: string; thinkingLevel?: string }
			| undefined;

		return {
			projectId: project.projectId,
			cwd: resolvedCwd,
			model:
				overrides?.model ?? sessionConfig?.model ?? piConfig?.model ?? this.options.defaultModel,
			provider: sessionConfig?.provider ?? piConfig?.provider ?? this.options.defaultProvider,
			thinkingLevel:
				(sessionConfig?.thinkingLevel as 'none' | 'low' | 'medium' | 'high') ??
				piConfig?.thinkingLevel ??
				this.options.defaultThinkingLevel ??
				'none',
			additionalTools: piConfig?.additionalTools,
			persistSessions: piConfig?.persistSessions ?? true,
			systemPrompt: piConfig?.systemPrompt,
			stateDir: this.options.stateDir,
			projectCode: project.code,
			codeSource,
			materializedDir: resolvedMaterializedDir,
			materializedCwd,
			piSdkBundleDir,
			injectionProvider: this.options.injectionProvider,
			// Session-specific overrides
			customSessionPath,
			customSessionId: session?.sessionId,
		};
	}

	/**
	 * Get all active sessions (for debugging).
	 */
	getActiveSessions(): Map<ProjectId, PiSession> {
		return new Map(Array.from(this.sessions.entries(), ([key, entry]) => [key, entry.session]));
	}

	/**
	 * Stop all sessions (for shutdown).
	 */
	async stopAll(reason?: string): Promise<void> {
		const stopPromises: Promise<void>[] = [];
		for (const [projectId, session] of this.sessions) {
			stopPromises.push(session.session.stop(reason ?? 'backend shutdown'));
			this.sessions.delete(projectId);
		}
		await Promise.all(stopPromises);
	}

	private async startSession(
		project: ProjectConfig,
		session?: SessionRecord,
		overrideModel?: string,
	): Promise<void> {
		const key = sessionKey(project.projectId, session?.sessionId);
		const config = await this.resolveSessionConfig(
			project,
			session,
			overrideModel ? { model: overrideModel } : undefined,
		);

		const piSession = await createPiSession(config, this.hookEventBus, this.emitRexEvent);
		await piSession.start();
		this.sessions.set(key, { session: piSession, model: config.model });
	}

	private normalizeModelOverride(model?: string): string | undefined {
		if (typeof model !== 'string') return undefined;
		const trimmed = model.trim();
		return trimmed.length > 0 ? trimmed : undefined;
	}
}
