import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunKind,
	SessionBackend,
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

/**
 * SessionBackend implementation using the Claude Agent SDK.
 *
 * This backend:
 * - Runs Claude Code as an in-process SDK session
 * - Receives hooks programmatically (no external rex-hook process)
 * - Supports one session per project
 */
export class AgentSDKBackend implements SessionBackend {
	private readonly sessions = new Map<ProjectId, AgentSession>();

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
		if (existing?.isHealthy()) {
			return;
		}

		// Clean up any existing unhealthy session
		if (existing) {
			existing.stop('restarting');
			this.sessions.delete(project.projectId);
		}

		// Resolve configuration
		const config = resolveSessionConfig(project);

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

		// Create and start new session
		const session = new AgentSession(config, this.hookEventBus);
		session.start();
		this.sessions.set(project.projectId, session);
	}

	/**
	 * Restart the session for a project.
	 */
	async restart(projectId: ProjectId, reason?: string): Promise<void> {
		const existing = this.sessions.get(projectId);
		if (existing) {
			existing.stop(reason ?? 'restart requested');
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
		const session = this.sessions.get(projectId);

		if (!session) {
			return {
				projectId,
				healthy: false,
				backendKind: 'agent-sdk',
			};
		}

		return {
			projectId,
			healthy: session.isHealthy(),
			backendKind: 'agent-sdk',
			pid: session.getPid(),
			sdkSessionId: session.getSdkSessionId(),
			lastSeenAt: session.getLastActivityAt(),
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
			traceId?: string;
		},
	): Promise<void> {
		const session = this.sessions.get(projectId);
		if (!session || !session.isHealthy()) {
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

		session.sendPrompt(content);
	}

	/**
	 * Get all active sessions.
	 */
	getActiveSessions(): Map<ProjectId, AgentSession> {
		return new Map(this.sessions);
	}

	/**
	 * Stop all sessions (for shutdown).
	 */
	stopAll(reason?: string): void {
		for (const [projectId, session] of this.sessions) {
			session.stop(reason ?? 'backend shutdown');
			this.sessions.delete(projectId);
		}
	}
}
