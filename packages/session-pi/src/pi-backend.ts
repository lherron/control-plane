import { resolve as resolvePath } from 'node:path';
import type {
	AttachmentRef,
	HookPermissionResponse,
	PromptContext,
	SpaceConfig,
	SpaceId,
	SessionBackend,
	SessionId,
	SessionRecord,
	SessionStatus,
} from '@lherron/shared';
import type { PiSession } from './pi-session.js';
import { type PiSessionConfig, createPiSession } from './pi-session.js';

/**
 * Adapter interface for Rex's hook event bus.
 * This allows the pi backend to emit hooks and request permissions from Rex.
 */
export interface PiHookEventBusAdapter {
	emitHook(spaceId: SpaceId, hook: Record<string, unknown>): void;
	requestPermission(
		spaceId: SpaceId,
		hook: Record<string, unknown>,
	): Promise<HookPermissionResponse>;
	isToolAutoAllowed(spaceId: SpaceId, toolName: string): boolean;
}

/**
 * Callback to emit Rex session events directly to the EventHub.
 */
export type EmitRexEvent = (
	spaceId: SpaceId,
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
	/** State directory for pi sessions (default: REX_STATE_DIR/pi) */
	stateDir?: string;
	/** Optional injection provider for runtime code injections */
	injectionProvider?: {
		getSessionInjections: (sessionId: string) => import('@lherron/shared').CodeInjection[];
		consumeRunInjections: (sessionId: string) => import('@lherron/shared').CodeInjection[];
	};
}

/**
 * Generate a key for session storage.
 * Uses sessionId if provided, otherwise falls back to spaceId for backward compatibility.
 */
function sessionKey(spaceId: SpaceId, sessionId?: SessionId): string {
	return sessionId ? `${spaceId}:${sessionId}` : spaceId;
}

/**
 * SessionBackend implementation using pi-coding-agent.
 *
 * This backend:
 * - Runs pi-coding-agent as an in-process session
 * - Forwards pi's AgentSessionEvent directly to Rex's EventHub
 * - Integrates with Rex's permission system via tool wrapping
 * - Supports multiple sessions per space (threaded sessions)
 */
export class PiSessionBackend implements SessionBackend {
	private readonly sessions = new Map<string, PiSession>();

	constructor(
		private readonly getSpace: (spaceId: SpaceId) => SpaceConfig | undefined,
		private readonly hookEventBus: PiHookEventBusAdapter,
		private readonly emitRexEvent: EmitRexEvent,
		private readonly options: PiSessionBackendOptions = {},
	) {}

	/**
	 * Ensure a pi session is started for the space.
	 * When session is provided, creates/manages a session-specific instance.
	 */
	async ensureStarted(space: SpaceConfig, session?: SessionRecord): Promise<void> {
		const key = sessionKey(space.spaceId, session?.sessionId);
		const existing = this.sessions.get(key);
		if (existing?.isHealthy()) {
			return;
		}

		// Clean up any existing unhealthy session
		if (existing) {
			await existing.stop('restarting');
			this.sessions.delete(key);
		}

		// Resolve configuration from space config and session
		const config = this.resolveSessionConfig(space, session);

		// Create and start new session
		const piSession = await createPiSession(config, this.hookEventBus, this.emitRexEvent);
		await piSession.start();
		this.sessions.set(key, piSession);
	}

	async previewPrompt(
		spaceId: SpaceId,
		sessionId?: SessionId,
		userPrompt?: string,
	): Promise<PromptContext> {
		const key = sessionKey(spaceId, sessionId);
		const session = this.sessions.get(key);
		if (!session || !session.isHealthy()) {
			const sessionDesc = sessionId ? `session ${sessionId}` : `space ${spaceId}`;
			throw new Error(`No healthy pi session for ${sessionDesc}`);
		}
		return session.previewPrompt(userPrompt);
	}

	/**
	 * Restart the session for a space.
	 * When sessionId is provided, restarts only that session.
	 */
	async restart(spaceId: SpaceId, reason?: string, sessionId?: SessionId): Promise<void> {
		const key = sessionKey(spaceId, sessionId);
		const existing = this.sessions.get(key);
		if (existing) {
			await existing.stop(reason ?? 'restart requested');
			this.sessions.delete(key);
		}

		const space = this.getSpace(spaceId);
		if (space) {
			// Note: For full session-aware restart, caller should provide SessionRecord
			// This maintains backward compatibility for space-level restarts
			await this.ensureStarted(space);
		}
	}

	/**
	 * Get the status of the pi session for a space.
	 * When sessionId is provided, returns status for that specific session.
	 */
	async status(spaceId: SpaceId, sessionId?: SessionId): Promise<SessionStatus> {
		const key = sessionKey(spaceId, sessionId);
		const session = this.sessions.get(key);

		if (!session) {
			return {
				spaceId,
				sessionId,
				healthy: false,
				backendKind: 'pi',
			};
		}

		return {
			spaceId,
			sessionId,
			healthy: session.isHealthy(),
			backendKind: 'pi',
			pid: process.pid, // Pi runs in-process
			sdkSessionId: session.getSessionId(),
			lastSeenAt: session.getLastActivityAt(),
		};
	}

	/**
	 * Send a user prompt to the pi session.
	 * When sessionId is provided in opts, routes to that specific session.
	 */
	async sendUserPrompt(
		spaceId: SpaceId,
		text: string,
		opts?: { attachments?: AttachmentRef[]; runId?: string; sessionId?: SessionId },
	): Promise<void> {
		const key = sessionKey(spaceId, opts?.sessionId);
		const session = this.sessions.get(key);
		if (!session || !session.isHealthy()) {
			const sessionDesc = opts?.sessionId ? `session ${opts.sessionId}` : `space ${spaceId}`;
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
		await session.sendPrompt(content, opts?.runId);
	}

	/**
	 * Resolve session configuration from space config and optional session record.
	 */
	private resolveSessionConfig(space: SpaceConfig, session?: SessionRecord): PiSessionConfig {
		const backend = space.sessionBackend;
		const piConfig = backend?.kind === 'pi' ? backend : undefined;
		const codeSource = piConfig?.codeSource ?? 'injected';
		const materializedDir = piConfig?.materializedDir;
		const materializedCwd = piConfig?.materializedCwd ?? 'space';
		const resolvedMaterializedDir = materializedDir
			? materializedDir.startsWith('/')
				? materializedDir
				: resolvePath(space.rootDir, materializedDir)
			: undefined;
		const resolvedCwd =
			codeSource === 'materialized' &&
			resolvedMaterializedDir &&
			materializedCwd === 'materialized'
				? resolvedMaterializedDir
				: space.rootDir;

		// Determine session-specific path for persistence
		// Priority: stored path > generate from stateDir + sessionId > undefined (use cwd)
		let customSessionPath: string | undefined = session?.backend?.sessionPath;
		if (!customSessionPath && session?.sessionId && this.options.stateDir) {
			// Generate path: <stateDir>/pi/<spaceId>/<sessionId>
			customSessionPath = `${this.options.stateDir}/pi/${space.spaceId}/${session.sessionId}`;
		}

		return {
			spaceId: space.spaceId,
			cwd: resolvedCwd,
			model: piConfig?.model ?? this.options.defaultModel,
			provider: piConfig?.provider ?? this.options.defaultProvider,
			thinkingLevel: piConfig?.thinkingLevel ?? this.options.defaultThinkingLevel ?? 'none',
			additionalTools: piConfig?.additionalTools,
			persistSessions: piConfig?.persistSessions ?? true,
			systemPrompt: piConfig?.systemPrompt,
			stateDir: this.options.stateDir,
			spaceCode: space.code,
			codeSource,
			materializedDir: resolvedMaterializedDir,
			materializedCwd,
			injectionProvider: this.options.injectionProvider,
			// Session-specific overrides
			customSessionPath,
			customSessionId: session?.sessionId,
		};
	}

	/**
	 * Get all active sessions (for debugging).
	 */
	getActiveSessions(): Map<SpaceId, PiSession> {
		return new Map(this.sessions);
	}

	/**
	 * Stop all sessions (for shutdown).
	 */
	async stopAll(reason?: string): Promise<void> {
		const stopPromises: Promise<void>[] = [];
		for (const [spaceId, session] of this.sessions) {
			stopPromises.push(session.stop(reason ?? 'backend shutdown'));
			this.sessions.delete(spaceId);
		}
		await Promise.all(stopPromises);
	}
}
