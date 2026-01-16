import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunKind,
	SessionBackend,
	SessionBackendKind,
	SessionId,
	SessionRecord,
	SessionStatus,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';
import { AgentSession, resolveSessionConfig } from './agent-session.js';
import type { HookEventBusAdapter } from './hooks-bridge.js';

/**
 * Configuration for the AgentSDKSessionBackend.
 */
export interface AgentSDKSessionBackendOptions {
	/** Default model to use if not specified in project config */
	defaultModel?: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';
	/** Default allowed tools if not specified in project config */
	defaultAllowedTools?: string[];
}

type AgentModel = 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';

/**
 * SessionBackend implementation using the Claude Agent SDK, keyed by CP sessionId.
 *
 * This backend:
 * - Creates one AgentSession per CP sessionId
 * - Reuses the same SDK session across turns for resume
 * - Requires a SessionRecord to ensureStarted/sendUserPrompt
 */
export class AgentSDKSessionBackend implements SessionBackend {
	private readonly sessions = new Map<SessionId, { session: AgentSession; model: AgentModel }>();

	constructor(
		private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
		private readonly hookEventBus: HookEventBusAdapter,
		private readonly options: AgentSDKSessionBackendOptions = {},
		private readonly onSdkSessionId?: (sessionId: SessionId, sdkSessionId: string) => void,
		private readonly getSession?: (sessionId: SessionId) => SessionRecord | undefined,
	) {}

	/**
	 * Ensure a session is started for the CP session.
	 */
	async ensureStarted(project: ProjectConfig, session?: SessionRecord): Promise<void> {
		if (!session) {
			throw new Error('agent-sdk-session backend requires a session record');
		}

		const existing = this.sessions.get(session.sessionId);
		if (existing?.session.isHealthy()) return;

		if (existing) {
			existing.session.stop('restarting');
			this.sessions.delete(session.sessionId);
		}

		this.startSession(project, session);
	}

	/**
	 * Restart the SDK session for a CP session.
	 */
	async restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void> {
		if (!sessionId) {
			throw new Error('agent-sdk-session backend requires sessionId for restart');
		}

		const existing = this.sessions.get(sessionId);
		if (existing) {
			existing.session.stop(reason ?? 'restart requested');
			this.sessions.delete(sessionId);
		}

		const project = this.getProject(projectId);
		const session = this.getSession ? this.getSession(sessionId) : undefined;
		if (project && session) {
			await this.ensureStarted(project, session);
		}
	}

	/**
	 * Get the status of the session for a project + sessionId.
	 */
	async status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus> {
		if (!sessionId) {
			return { projectId, healthy: false, backendKind: 'agent-sdk-session' };
		}

		const session = this.sessions.get(sessionId);
		if (!session) {
			return {
				projectId,
				sessionId,
				healthy: false,
				backendKind: 'agent-sdk-session',
			};
		}

		return {
			projectId,
			sessionId,
			healthy: session.session.isHealthy(),
			backendKind: 'agent-sdk-session',
			pid: session.session.getPid(),
			sdkSessionId: session.session.getSdkSessionId(),
			lastSeenAt: session.session.getLastActivityAt(),
		};
	}

	/**
	 * Send a user prompt to the session.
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
		const sessionId = opts?.sessionId;
		if (!sessionId) {
			throw new Error('agent-sdk-session backend requires sessionId for sendUserPrompt');
		}
		const overrideModel = this.resolveOverrideModel(opts?.model);
		let entry = this.sessions.get(sessionId);
		if (!entry || !entry.session.isHealthy() || (overrideModel && overrideModel !== entry.model)) {
			const project = this.getProject(projectId);
			const session = this.getSession ? this.getSession(sessionId) : undefined;
			if (!project || !session) {
				throw new Error(`No session record for project ${projectId} session ${sessionId}`);
			}
			if (entry) {
				entry.session.stop('restarting');
				this.sessions.delete(sessionId);
			}
			this.startSession(project, session, overrideModel);
			entry = this.sessions.get(sessionId);
		}

		if (!entry || !entry.session.isHealthy()) {
			throw new Error(`No healthy session for project ${projectId} session ${sessionId}`);
		}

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

		entry.session.sendPrompt(content);
	}

	/**
	 * Check whether a CP session has an active SDK session.
	 */
	hasSession(sessionId: SessionId): boolean {
		return this.sessions.has(sessionId);
	}

	/**
	 * Stop all sessions (for shutdown).
	 */
	stopAll(reason?: string): void {
		for (const [sessionId, session] of this.sessions) {
			session.session.stop(reason ?? 'backend shutdown');
			this.sessions.delete(sessionId);
		}
	}

	private startSession(
		project: ProjectConfig,
		session: SessionRecord,
		overrideModel?: AgentModel,
	): void {
		const config = resolveSessionConfig(
			project,
			overrideModel ? { model: overrideModel } : undefined,
		);

		// Apply defaults from options
		if (!config.model) {
			config.model = this.options.defaultModel ?? 'opus';
		}
		if (!config.allowedTools && this.options.defaultAllowedTools?.length) {
			config.allowedTools = this.options.defaultAllowedTools;
		}
		if (config.allowedTools && !config.allowedTools.includes('Skill')) {
			config.allowedTools = [...config.allowedTools, 'Skill'];
		}

		// Apply per-session config overrides
		const maxTurnsRaw = session.backend?.config?.maxTurns;
		if (typeof maxTurnsRaw === 'number' && Number.isFinite(maxTurnsRaw)) {
			config.maxTurns = Math.max(1, Math.floor(maxTurnsRaw));
		}
		const modelRaw = session.backend?.config?.model;
		const resolvedModel =
			typeof modelRaw === 'string' ? this.resolveOverrideModel(modelRaw) : undefined;
		if (!overrideModel && resolvedModel) {
			config.model = resolvedModel;
		}
		config.sessionId = session.sessionId;

		const pluginDirsRaw = session.backend?.config?.pluginDirs;
		const pluginDirs = Array.isArray(pluginDirsRaw)
			? pluginDirsRaw.filter(
					(entry): entry is string => typeof entry === 'string' && entry.length > 0,
				)
			: [];
		if (pluginDirs.length > 0) {
			config.plugins = pluginDirs.map((path) => ({ type: 'local', path }));
		}

		const agentSession = new AgentSession(config, this.hookEventBus, {
			onSdkSessionId: (sdkSessionId) => this.onSdkSessionId?.(session.sessionId, sdkSessionId),
		});
		agentSession.start();
		this.sessions.set(session.sessionId, { session: agentSession, model: config.model });
	}

	private resolveOverrideModel(model?: string): AgentModel | undefined {
		if (model === 'haiku' || model === 'sonnet' || model === 'opus' || model === 'opus-4-5') {
			return model;
		}
		return undefined;
	}
}
