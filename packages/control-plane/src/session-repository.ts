/**
 * SessionRepository manages canonical session records for threaded sessions.
 *
 * Storage structure:
 *   CP_STATE_DIR/sessions/index.json - Master session index
 *   CP_STATE_DIR/sessions/<sessionId>/events.jsonl - Per-session event log
 */

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
	Binding,
	ConversationRef,
	ProjectId,
	SessionBackendKind,
	SessionBackendRef,
	SessionGatewayMeta,
	SessionId,
	SessionRecord,
	SessionsIndex,
} from '@lherron/shared';
import { atomicWriteJson, ensureDir } from './fs.js';

/** Options for creating a new session */
export interface CreateSessionOptions {
	projectId: ProjectId;
	backendKind: SessionBackendKind;
	name?: string;
	description?: string;
	backend?: SessionBackendRef;
	source?: SessionRecord['source'];
	gatewayMeta?: SessionGatewayMeta;
}

/** Options for updating a session */
export interface UpdateSessionOptions {
	name?: string;
	description?: string;
	backend?: SessionBackendRef;
	source?: SessionRecord['source'];
	gatewayMeta?: SessionGatewayMeta;
	lastActivityAt?: number;
}

export interface SessionRepositoryCallbacks {
	/** Called when a new session is created */
	onSessionCreated?: (session: SessionRecord) => void;
	/** Called when a session is archived or deleted */
	onSessionRemoved?: (sessionId: SessionId) => void;
}

export class SessionRepository {
	private sessions = new Map<SessionId, SessionRecord>();
	private callbacks: SessionRepositoryCallbacks = {};

	constructor(private readonly stateDir: string) {}

	/** Set callbacks for session lifecycle events */
	setCallbacks(callbacks: SessionRepositoryCallbacks): void {
		this.callbacks = callbacks;
	}

	private indexPath(): string {
		return join(this.stateDir, 'sessions', 'index.json');
	}

	private sessionDir(sessionId: SessionId): string {
		return join(this.stateDir, 'sessions', sessionId);
	}

	async load(): Promise<void> {
		ensureDir(join(this.stateDir, 'sessions'));

		if (existsSync(this.indexPath())) {
			try {
				const raw = JSON.parse(readFileSync(this.indexPath(), 'utf-8')) as SessionsIndex;
				if (raw.v === 1 && Array.isArray(raw.sessions)) {
					for (const session of raw.sessions) {
						this.sessions.set(session.sessionId, session);
					}
				}
			} catch (err) {
				console.error('[SessionRepository] Failed to load sessions index:', err);
			}
		}
	}

	/** List all sessions */
	listSessions(): SessionRecord[] {
		return [...this.sessions.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
	}

	/** List sessions for a project */
	listSessionsForProject(projectId: ProjectId): SessionRecord[] {
		return this.listSessions().filter((s) => s.projectId === projectId);
	}

	/** List active sessions for a project */
	listActiveSessionsForProject(projectId: ProjectId): SessionRecord[] {
		return this.listSessionsForProject(projectId).filter((s) => s.status === 'active');
	}

	/** Get a session by ID */
	getSession(sessionId: SessionId): SessionRecord | undefined {
		return this.sessions.get(sessionId);
	}

	/** Create a new session */
	createSession(opts: CreateSessionOptions): SessionRecord {
		const now = Date.now();
		const sessionId = randomUUID();

		const session: SessionRecord = {
			sessionId,
			projectId: opts.projectId,
			status: 'active',
			createdAt: now,
			lastActivityAt: now,
			backendKind: opts.backendKind,
			...(opts.name ? { name: opts.name } : {}),
			...(opts.description ? { description: opts.description } : {}),
			...(opts.backend ? { backend: opts.backend } : {}),
			...(opts.source ? { source: opts.source } : {}),
			...(opts.gatewayMeta ? { gatewayMeta: opts.gatewayMeta } : {}),
		};

		this.sessions.set(sessionId, session);
		ensureDir(this.sessionDir(sessionId));
		this.persist();

		// Notify callback
		this.callbacks.onSessionCreated?.(session);

		return session;
	}

	/** Update session fields */
	updateSession(sessionId: SessionId, opts: UpdateSessionOptions): SessionRecord {
		const existing = this.sessions.get(sessionId);
		if (!existing) {
			throw new Error(`Session not found: ${sessionId}`);
		}

		const updated: SessionRecord = {
			...existing,
			lastActivityAt: opts.lastActivityAt ?? Date.now(),
			...(opts.name !== undefined ? { name: opts.name } : {}),
			...(opts.description !== undefined ? { description: opts.description } : {}),
			...(opts.backend ? { backend: { ...existing.backend, ...opts.backend } } : {}),
			...(opts.source ? { source: opts.source } : {}),
			...(opts.gatewayMeta
				? { gatewayMeta: { ...existing.gatewayMeta, ...opts.gatewayMeta } }
				: {}),
		};

		this.sessions.set(sessionId, updated);
		this.persist();

		return updated;
	}

	/** Update backend reference (e.g., after first hook provides backend session ID) */
	updateBackendRef(sessionId: SessionId, backend: SessionBackendRef): SessionRecord {
		return this.updateSession(sessionId, { backend });
	}

	/** Touch session's lastActivityAt */
	touchSession(sessionId: SessionId): void {
		const existing = this.sessions.get(sessionId);
		if (existing) {
			existing.lastActivityAt = Date.now();
			this.persist();
		}
	}

	/** Archive a session (mark inactive but keep record) */
	archiveSession(sessionId: SessionId): SessionRecord | undefined {
		const existing = this.sessions.get(sessionId);
		if (!existing) return undefined;

		const updated: SessionRecord = {
			...existing,
			status: 'archived',
			lastActivityAt: Date.now(),
		};

		this.sessions.set(sessionId, updated);
		this.persist();

		// Notify observers to clean up
		this.callbacks.onSessionRemoved?.(sessionId);

		return updated;
	}

	/** Delete a session entirely */
	deleteSession(sessionId: SessionId): boolean {
		const existed = this.sessions.delete(sessionId);
		if (existed) {
			this.persist();
			// Notify observers to clean up
			this.callbacks.onSessionRemoved?.(sessionId);
		}
		return existed;
	}

	/**
	 * Find session by backend session ID.
	 * Used for routing hooks from backends that emit their own session IDs.
	 */
	findByBackendSessionId(backendSessionId: string): SessionRecord | undefined {
		for (const session of this.sessions.values()) {
			if (session.backend?.sessionId === backendSessionId) {
				return session;
			}
		}
		return undefined;
	}

	/**
	 * Find or create a session for a conversation.
	 * This is the main session resolution entry point.
	 */
	resolveSession(
		projectId: ProjectId,
		conversation: ConversationRef,
		bindings: Binding[],
		backendKind: SessionBackendKind,
	): { session: SessionRecord; created: boolean } {
		// 1. Check if there's an explicit binding with sessionId
		const explicitBinding = this.findBindingForConversation(conversation, bindings);
		if (explicitBinding?.sessionId) {
			const session = this.getSession(explicitBinding.sessionId);
			if (session && session.status === 'active') {
				return { session, created: false };
			}
		}

		// 2. For Discord threads, auto-create a dedicated session
		if (conversation.kind === 'discord' && conversation.threadId) {
			// Look for existing session for this thread
			const existing = this.findSessionForThread(
				projectId,
				conversation.channelId!,
				conversation.threadId,
			);
			if (existing) {
				return { session: existing, created: false };
			}

			// Create new session for thread
			const session = this.createSession({
				projectId,
				backendKind,
				name: `Thread ${conversation.threadId.slice(-6)}`,
				gatewayMeta: {
					discord: {
						channelId: conversation.channelId,
						threadId: conversation.threadId,
					},
				},
			});
			return { session, created: true };
		}

		// 3. For channels without explicit session, use or create default session
		const defaultSession = this.findOrCreateDefaultSession(projectId, backendKind);
		return defaultSession;
	}

	/**
	 * Find binding that matches a conversation (exact match first, then channel fallback).
	 */
	private findBindingForConversation(
		conversation: ConversationRef,
		bindings: Binding[],
	): Binding | undefined {
		// Exact match first
		const exact = bindings.find(
			(b) =>
				b.conversation.kind === conversation.kind &&
				b.conversation.workspaceId === conversation.workspaceId &&
				b.conversation.channelId === conversation.channelId &&
				b.conversation.threadId === conversation.threadId,
		);
		if (exact) return exact;

		// Channel fallback (for threads inheriting channel binding)
		if (conversation.threadId) {
			return bindings.find(
				(b) =>
					b.conversation.kind === conversation.kind &&
					b.conversation.workspaceId === conversation.workspaceId &&
					b.conversation.channelId === conversation.channelId &&
					!b.conversation.threadId,
			);
		}

		return undefined;
	}

	/**
	 * Find session for a Discord thread.
	 */
	private findSessionForThread(
		projectId: ProjectId,
		channelId: string,
		threadId: string,
	): SessionRecord | undefined {
		for (const session of this.sessions.values()) {
			if (
				session.projectId === projectId &&
				session.status === 'active' &&
				session.gatewayMeta?.discord?.channelId === channelId &&
				session.gatewayMeta?.discord?.threadId === threadId
			) {
				return session;
			}
		}
		return undefined;
	}

	/**
	 * Find or create the default session for a project.
	 * The default session is used for channel conversations without explicit session bindings.
	 */
	private findOrCreateDefaultSession(
		projectId: ProjectId,
		backendKind: SessionBackendKind,
	): { session: SessionRecord; created: boolean } {
		// Look for existing default session (active, no gateway-specific thread binding)
		const activeSessions = this.listActiveSessionsForProject(projectId);
		const defaultSession = activeSessions.find(
			(s) => !s.gatewayMeta?.discord?.threadId && !s.name?.startsWith('Thread '),
		);

		if (defaultSession) {
			return { session: defaultSession, created: false };
		}

		// Create new default session
		const session = this.createSession({
			projectId,
			backendKind,
			name: 'Default',
		});
		return { session, created: true };
	}

	/**
	 * Create a new session and optionally rebind a channel to it.
	 * Used for `/rex session clear` command.
	 */
	createAndRebind(
		projectId: ProjectId,
		backendKind: SessionBackendKind,
		_channelId?: string,
	): SessionRecord {
		const session = this.createSession({
			projectId,
			backendKind,
			name: `Session ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
		});
		// Note: Actual binding update happens in the caller (registry)
		return session;
	}

	private persist(): void {
		const index: SessionsIndex = {
			v: 1,
			sessions: this.listSessions(),
		};
		atomicWriteJson(this.indexPath(), index);
	}
}
