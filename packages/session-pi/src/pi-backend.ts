import type {
	AttachmentRef,
	HookPermissionResponse,
	ProjectConfig,
	ProjectId,
	SessionBackend,
	SessionStatus,
} from '@rex/shared';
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
	event: import('@rex/shared').RexSessionEvent,
	runId?: string,
) => void;

/**
 * Configuration options for PiSessionBackend.
 */
export interface PiSessionBackendOptions {
	/** Default model to use if not specified in project config */
	defaultModel?: string;
	/** Default provider to use if not specified in project config */
	defaultProvider?: string;
	/** Default thinking level */
	defaultThinkingLevel?: 'none' | 'low' | 'medium' | 'high';
	/** State directory for pi sessions (default: REX_STATE_DIR/pi) */
	stateDir?: string;
}

/**
 * SessionBackend implementation using pi-coding-agent.
 *
 * This backend:
 * - Runs pi-coding-agent as an in-process session
 * - Forwards pi's AgentSessionEvent directly to Rex's EventHub
 * - Integrates with Rex's permission system via tool wrapping
 * - Supports one long-lived session per project
 */
export class PiSessionBackend implements SessionBackend {
	private readonly sessions = new Map<ProjectId, PiSession>();

	constructor(
		private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
		private readonly hookEventBus: PiHookEventBusAdapter,
		private readonly emitRexEvent: EmitRexEvent,
		private readonly options: PiSessionBackendOptions = {},
	) {}

	/**
	 * Ensure a pi session is started for the project.
	 * Creates a new session if one doesn't exist.
	 */
	async ensureStarted(project: ProjectConfig): Promise<void> {
		const existing = this.sessions.get(project.projectId);
		if (existing?.isHealthy()) {
			return;
		}

		// Clean up any existing unhealthy session
		if (existing) {
			await existing.stop('restarting');
			this.sessions.delete(project.projectId);
		}

		// Resolve configuration from project config
		const config = this.resolveSessionConfig(project);

		// Create and start new session
		const session = await createPiSession(config, this.hookEventBus, this.emitRexEvent);
		await session.start();
		this.sessions.set(project.projectId, session);
	}

	/**
	 * Restart the session for a project.
	 */
	async restart(projectId: ProjectId, reason?: string): Promise<void> {
		const existing = this.sessions.get(projectId);
		if (existing) {
			await existing.stop(reason ?? 'restart requested');
			this.sessions.delete(projectId);
		}

		const project = this.getProject(projectId);
		if (project) {
			await this.ensureStarted(project);
		}
	}

	/**
	 * Get the status of the pi session for a project.
	 */
	async status(projectId: ProjectId): Promise<SessionStatus> {
		const session = this.sessions.get(projectId);

		if (!session) {
			return {
				projectId,
				healthy: false,
				backendKind: 'pi',
			};
		}

		return {
			projectId,
			healthy: session.isHealthy(),
			backendKind: 'pi',
			pid: process.pid, // Pi runs in-process
			sdkSessionId: session.getSessionId(),
			lastSeenAt: session.getLastActivityAt(),
		};
	}

	/**
	 * Send a user prompt to the pi session.
	 */
	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: { attachments?: AttachmentRef[]; runId?: string },
	): Promise<void> {
		const session = this.sessions.get(projectId);
		if (!session || !session.isHealthy()) {
			throw new Error(`No healthy pi session for project ${projectId}`);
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
		await session.sendPrompt(content, opts?.runId);
	}

	/**
	 * Resolve session configuration from project config.
	 */
	private resolveSessionConfig(project: ProjectConfig): PiSessionConfig {
		const backend = project.sessionBackend;
		const piConfig = backend?.kind === 'pi' ? backend : undefined;

		return {
			projectId: project.projectId,
			cwd: project.rootDir,
			model: piConfig?.model ?? this.options.defaultModel,
			provider: piConfig?.provider ?? this.options.defaultProvider,
			thinkingLevel: piConfig?.thinkingLevel ?? this.options.defaultThinkingLevel ?? 'none',
			additionalTools: piConfig?.additionalTools,
			persistSessions: piConfig?.persistSessions ?? true,
			stateDir: this.options.stateDir,
		};
	}

	/**
	 * Get all active sessions (for debugging).
	 */
	getActiveSessions(): Map<ProjectId, PiSession> {
		return new Map(this.sessions);
	}

	/**
	 * Stop all sessions (for shutdown).
	 */
	async stopAll(reason?: string): Promise<void> {
		const stopPromises: Promise<void>[] = [];
		for (const [projectId, session] of this.sessions) {
			stopPromises.push(session.stop(reason ?? 'backend shutdown'));
			this.sessions.delete(projectId);
		}
		await Promise.all(stopPromises);
	}
}
