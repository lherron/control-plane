import type {
	AttachmentRef,
	SpaceConfig,
	SpaceId,
	SessionBackend,
	SessionStatus,
} from '@lherron/shared';
import { AgentSession, resolveSessionConfig } from './agent-session.js';
import type { HookEventBusAdapter } from './hooks-bridge.js';

/**
 * Configuration for the AgentSDKBackend.
 */
export interface AgentSDKBackendOptions {
	/** Default model to use if not specified in space config */
	defaultModel?: 'haiku' | 'sonnet' | 'opus';
	/** Default allowed tools if not specified in space config */
	defaultAllowedTools?: string[];
}

/**
 * SessionBackend implementation using the Claude Agent SDK.
 *
 * This backend:
 * - Runs Claude Code as an in-process SDK session
 * - Receives hooks programmatically (no external rex-hook process)
 * - Supports one session per space
 */
export class AgentSDKBackend implements SessionBackend {
	private readonly sessions = new Map<SpaceId, AgentSession>();

	constructor(
		private readonly getSpace: (spaceId: SpaceId) => SpaceConfig | undefined,
		private readonly hookEventBus: HookEventBusAdapter,
		private readonly options: AgentSDKBackendOptions = {},
	) {}

	/**
	 * Ensure a session is started for the space.
	 * Creates a new session if one doesn't exist.
	 */
	async ensureStarted(space: SpaceConfig): Promise<void> {
		const existing = this.sessions.get(space.spaceId);
		if (existing?.isHealthy()) {
			return;
		}

		// Clean up any existing unhealthy session
		if (existing) {
			existing.stop('restarting');
			this.sessions.delete(space.spaceId);
		}

		// Resolve configuration
		const config = resolveSessionConfig(space);

		// Apply defaults from options
		if (!config.model) {
			config.model = this.options.defaultModel ?? 'opus';
		}
		if (!config.allowedTools && this.options.defaultAllowedTools?.length) {
			config.allowedTools = this.options.defaultAllowedTools;
		}

		// Create and start new session
		const session = new AgentSession(config, this.hookEventBus);
		session.start();
		this.sessions.set(space.spaceId, session);
	}

	/**
	 * Restart the session for a space.
	 */
	async restart(spaceId: SpaceId, reason?: string): Promise<void> {
		const existing = this.sessions.get(spaceId);
		if (existing) {
			existing.stop(reason ?? 'restart requested');
			this.sessions.delete(spaceId);
		}

		const space = this.getSpace(spaceId);
		if (space) {
			await this.ensureStarted(space);
		}
	}

	/**
	 * Get the status of the session for a space.
	 */
	async status(spaceId: SpaceId): Promise<SessionStatus> {
		const session = this.sessions.get(spaceId);

		if (!session) {
			return {
				spaceId,
				healthy: false,
				backendKind: 'agent-sdk',
			};
		}

		return {
			spaceId,
			healthy: session.isHealthy(),
			backendKind: 'agent-sdk',
			pid: session.getPid(),
			sdkSessionId: `sdk-${spaceId}`,
			lastSeenAt: session.getLastActivityAt(),
		};
	}

	/**
	 * Send a user prompt to the session.
	 */
	async sendUserPrompt(
		spaceId: SpaceId,
		text: string,
		opts?: { attachments?: AttachmentRef[] },
	): Promise<void> {
		const session = this.sessions.get(spaceId);
		if (!session || !session.isHealthy()) {
			throw new Error(`No healthy session for space ${spaceId}`);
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
	getActiveSessions(): Map<SpaceId, AgentSession> {
		return new Map(this.sessions);
	}

	/**
	 * Stop all sessions (for shutdown).
	 */
	stopAll(reason?: string): void {
		for (const [spaceId, session] of this.sessions) {
			session.stop(reason ?? 'backend shutdown');
			this.sessions.delete(spaceId);
		}
	}
}
