import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunKind,
	SessionBackend,
	SessionBackendKind,
	SessionStatus,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';
import { AgentSession, resolveSessionConfig } from './agent-session.js';
import type { HookEventBusAdapter } from './hooks-bridge.js';

/**
 * Configuration for the AgentSDKBackend.
 */
export interface AgentSDKBackendOptions {
	/** Default model to use if not specified in project config */
	defaultModel?: 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';
	/** Default allowed tools if not specified in project config */
	defaultAllowedTools?: string[];
}

type AgentModel = 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';

/**
 * SessionBackend implementation using the Claude Agent SDK.
 *
 * This backend:
 * - Runs Claude Code as an in-process SDK session
 * - Receives hooks programmatically (no external rex-hook process)
 * - Supports one session per project
 */
export class AgentSDKBackend implements SessionBackend {
	private readonly sessions = new Map<ProjectId, { session: AgentSession; model: AgentModel }>();

	constructor(
		private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
		private readonly hookEventBus: HookEventBusAdapter,
		private readonly options: AgentSDKBackendOptions = {},
	) {}

	/**
	 * Ensure a session is started for the project.
	 * Creates a new session if one doesn't exist.
	 */
	async ensureStarted(project: ProjectConfig): Promise<void> {
		const existing = this.sessions.get(project.projectId);
		if (existing?.session.isHealthy()) {
			return;
		}

		// Clean up any existing unhealthy session
		if (existing) {
			existing.session.stop('restarting');
			this.sessions.delete(project.projectId);
		}

		this.startSession(project);
	}

	/**
	 * Restart the session for a project.
	 */
	async restart(projectId: ProjectId, reason?: string): Promise<void> {
		const existing = this.sessions.get(projectId);
		if (existing) {
			existing.session.stop(reason ?? 'restart requested');
			this.sessions.delete(projectId);
		}

		const project = this.getProject(projectId);
		if (project) {
			await this.ensureStarted(project);
		}
	}

	/**
	 * Get the status of the session for a project.
	 */
	async status(projectId: ProjectId): Promise<SessionStatus> {
		const entry = this.sessions.get(projectId);

		if (!entry) {
			return {
				projectId,
				healthy: false,
				backendKind: 'agent-sdk',
			};
		}

		return {
			projectId,
			healthy: entry.session.isHealthy(),
			backendKind: 'agent-sdk',
			pid: entry.session.getPid(),
			sdkSessionId: entry.session.getSdkSessionId(),
			lastSeenAt: entry.session.getLastActivityAt(),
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
			sessionId?: string;
			workItemId?: WorkItemId;
			kind?: RunKind;
			role?: WorkItemRoleName;
			model?: string;
			backendKind?: SessionBackendKind;
			traceId?: string;
		},
	): Promise<void> {
		const overrideModel = this.resolveOverrideModel(opts?.model);
		let entry = this.sessions.get(projectId);
		if (!entry || !entry.session.isHealthy() || (overrideModel && overrideModel !== entry.model)) {
			const project = this.getProject(projectId);
			if (!project) {
				throw new Error(`Unknown projectId: ${projectId}`);
			}
			if (entry) {
				entry.session.stop('restarting');
				this.sessions.delete(projectId);
			}
			this.startSession(project, overrideModel);
			entry = this.sessions.get(projectId);
		}

		if (!entry || !entry.session.isHealthy()) {
			throw new Error(`No healthy session for project ${projectId}`);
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

		entry.session.sendPrompt(content);
	}

	/**
	 * Get all active sessions.
	 */
	getActiveSessions(): Map<ProjectId, AgentSession> {
		return new Map(
			Array.from(this.sessions.entries(), ([projectId, entry]) => [projectId, entry.session]),
		);
	}

	/**
	 * Stop all sessions (for shutdown).
	 */
	stopAll(reason?: string): void {
		for (const [projectId, session] of this.sessions) {
			session.session.stop(reason ?? 'backend shutdown');
			this.sessions.delete(projectId);
		}
	}

	private startSession(project: ProjectConfig, overrideModel?: AgentModel): void {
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

		const session = new AgentSession(config, this.hookEventBus);
		session.start();
		this.sessions.set(project.projectId, { session, model: config.model });
	}

	private resolveOverrideModel(model?: string): AgentModel | undefined {
		if (model === 'haiku' || model === 'sonnet' || model === 'opus' || model === 'opus-4-5') {
			return model;
		}
		return undefined;
	}
}
