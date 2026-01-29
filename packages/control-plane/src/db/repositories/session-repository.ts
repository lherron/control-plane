/**
 * SessionRepositoryDb: SQLite-backed implementation of session storage.
 *
 * Sessions are stored in the SQLite sessions table with JSON columns for complex
 * nested structures.
 *
 * Key behaviors:
 * - Session resolution logic for bindings and Discord threads
 * - Callback mechanism for session removal notifications
 * - In-memory cache for fast reads (write-through to DB)
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type {
	Binding,
	ConversationRef,
	GhosttySurfaceId,
	HarnessContinuationRef,
	HarnessProcessId,
	ProjectId,
	ProviderDomain,
	SessionBackendKind,
	SessionBackendRef,
	SessionGatewayMeta,
	SessionId,
	SessionRecord,
	SessionRecordStatus,
	SessionRuntimeBinding,
	TmuxPaneRef,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';
import type Database from 'better-sqlite3';
import { ensureDir } from '../../fs.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Types
// =============================================================================

/** Options for creating a new session */
export interface CreateSessionOptions {
	projectId: ProjectId;
	backendKind: SessionBackendKind;
	/** Provider domain for harness continuation (defaults to 'unknown') */
	provider?: ProviderDomain;
	name?: string;
	description?: string;
	backend?: SessionBackendRef;
	source?: SessionRecord['source'];
	gatewayMeta?: SessionGatewayMeta;
	/** WorkItem association for multi-agent coordination */
	workItemId?: WorkItemId;
	/** Role this session is bound to */
	roleName?: WorkItemRoleName;
}

/** Options for updating a session */
export interface UpdateSessionOptions {
	name?: string;
	description?: string;
	backend?: SessionBackendRef;
	source?: SessionRecord['source'];
	gatewayMeta?: SessionGatewayMeta;
	lastActivityAt?: number;
	/** WorkItem association for multi-agent coordination */
	workItemId?: WorkItemId | null;
	/** Role this session is bound to */
	roleName?: WorkItemRoleName | null;
}

export interface SessionRepositoryCallbacks {
	/** Called when a new session is created */
	onSessionCreated?: (session: SessionRecord) => void;
	/** Called when a session is archived or deleted */
	onSessionRemoved?: (sessionId: SessionId) => void;
}

// =============================================================================
// Row Types
// =============================================================================

interface SessionRow {
	session_id: string;
	project_id: string;
	status: string;
	created_at: number;
	last_activity_at: number;
	name: string | null;
	description: string | null;
	backend_kind: string;
	backend_json: string | null;
	source_json: string | null;
	gateway_meta_json: string | null;
	work_item_id: string | null;
	role_name: string | null;
	// Legacy field - migrated to harness_provider + harness_continuation_key
	harness_session_id: string | null;
	// New fields (post-migration 029)
	harness_provider?: string | null;
	harness_continuation_key?: string | null;
	active_harness_process_id?: string | null;
	active_tmux_pane_json?: string | null;
	active_ghostty_surface_id?: string | null;
	runtime_updated_at?: number | null;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function sessionRowToRecord(row: SessionRow): SessionRecord {
	// Determine provider - use new column if present, else default to 'unknown'
	const provider: ProviderDomain = (row.harness_provider as ProviderDomain) ?? 'unknown';

	// Determine continuation key - use new column if present, else fall back to legacy harness_session_id
	const continuationKey = row.harness_continuation_key ?? row.harness_session_id ?? undefined;

	// Build harness continuation ref (required field in new model)
	const harness: HarnessContinuationRef = {
		provider,
		...(continuationKey ? { continuationKey } : {}),
	};

	// Build active runtime binding if any fields present
	let active: SessionRuntimeBinding | undefined;
	if (row.active_harness_process_id || row.active_tmux_pane_json || row.active_ghostty_surface_id) {
		active = {};
		if (row.active_harness_process_id) {
			active.harnessProcessId = row.active_harness_process_id;
		}
		if (row.active_tmux_pane_json) {
			active.tmuxPane = JSON.parse(row.active_tmux_pane_json);
		}
		if (row.active_ghostty_surface_id) {
			active.ghosttySurfaceId = row.active_ghostty_surface_id;
		}
	}

	const record: SessionRecord = {
		sessionId: row.session_id,
		projectId: row.project_id,
		status: row.status as SessionRecordStatus,
		createdAt: row.created_at,
		lastActivityAt: row.last_activity_at,
		backendKind: row.backend_kind as SessionBackendKind,
		harness,
	};

	if (row.name) {
		record.name = row.name;
	}
	if (row.description) {
		record.description = row.description;
	}
	if (row.backend_json) {
		record.backend = JSON.parse(row.backend_json);
	}
	if (row.source_json) {
		record.source = JSON.parse(row.source_json);
	}
	if (row.gateway_meta_json) {
		record.gatewayMeta = JSON.parse(row.gateway_meta_json);
	}
	if (row.work_item_id) {
		record.workItemId = row.work_item_id;
	}
	if (row.role_name) {
		record.roleName = row.role_name;
	}
	if (active) {
		record.active = active;
	}
	if (row.runtime_updated_at) {
		record.runtimeUpdatedAt = row.runtime_updated_at;
	}

	return record;
}

// =============================================================================
// SessionRepositoryDb Class
// =============================================================================

export class SessionRepositoryDb {
	private sessions = new Map<SessionId, SessionRecord>();
	private callbacks: SessionRepositoryCallbacks = {};

	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	/** Set callbacks for session lifecycle events */
	setCallbacks(callbacks: SessionRepositoryCallbacks): void {
		this.callbacks = callbacks;
	}

	private sessionDir(sessionId: SessionId): string {
		return join(this.stateDir, 'sessions', sessionId);
	}

	/**
	 * Load sessions from SQLite into memory cache.
	 */
	async load(): Promise<void> {
		ensureDir(join(this.stateDir, 'sessions'));

		const rows = this.db
			.prepare('SELECT * FROM sessions ORDER BY last_activity_at DESC')
			.all() as SessionRow[];

		for (const row of rows) {
			const record = sessionRowToRecord(row);
			this.sessions.set(record.sessionId, record);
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
		const provider: ProviderDomain = opts.provider ?? 'unknown';

		const session: SessionRecord = {
			sessionId,
			projectId: opts.projectId,
			status: 'active',
			createdAt: now,
			lastActivityAt: now,
			backendKind: opts.backendKind,
			harness: { provider },
			...(opts.name ? { name: opts.name } : {}),
			...(opts.description ? { description: opts.description } : {}),
			...(opts.backend ? { backend: opts.backend } : {}),
			...(opts.source ? { source: opts.source } : {}),
			...(opts.gatewayMeta ? { gatewayMeta: opts.gatewayMeta } : {}),
			...(opts.workItemId ? { workItemId: opts.workItemId } : {}),
			...(opts.roleName ? { roleName: opts.roleName } : {}),
		};

		// Insert into DB - use harness_session_id for backward compatibility until migration 029
		// After migration, this will be harness_provider + harness_continuation_key
		this.db
			.prepare(
				`
			INSERT INTO sessions (
				session_id, project_id, status, created_at, last_activity_at,
				name, description, backend_kind, backend_json, source_json, gateway_meta_json,
				work_item_id, role_name, harness_session_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				session.sessionId,
				session.projectId,
				session.status,
				session.createdAt,
				session.lastActivityAt,
				session.name ?? null,
				session.description ?? null,
				session.backendKind,
				session.backend ? JSON.stringify(session.backend) : null,
				session.source ? JSON.stringify(session.source) : null,
				session.gatewayMeta ? JSON.stringify(session.gatewayMeta) : null,
				session.workItemId ?? null,
				session.roleName ?? null,
				null, // harness_session_id - set via updateContinuationKey after first turn
			);

		this.sessions.set(sessionId, session);
		ensureDir(this.sessionDir(sessionId));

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

		// Handle workItemId: undefined = no change, null = clear, value = set
		let workItemId = existing.workItemId;
		if (opts.workItemId !== undefined) {
			workItemId = opts.workItemId ?? undefined;
		}

		// Handle roleName: undefined = no change, null = clear, value = set
		let roleName = existing.roleName;
		if (opts.roleName !== undefined) {
			roleName = opts.roleName ?? undefined;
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
			...(workItemId !== undefined ? { workItemId } : {}),
			...(roleName !== undefined ? { roleName } : {}),
		};

		// Remove undefined fields (when clearing)
		if (workItemId === undefined) updated.workItemId = undefined;
		if (roleName === undefined) updated.roleName = undefined;

		// Update in DB - continuation key updates are handled separately via updateContinuationKey
		this.db
			.prepare(
				`
			UPDATE sessions SET
				last_activity_at = ?,
				name = ?,
				description = ?,
				backend_json = ?,
				source_json = ?,
				gateway_meta_json = ?,
				work_item_id = ?,
				role_name = ?
			WHERE session_id = ?
		`,
			)
			.run(
				updated.lastActivityAt,
				updated.name ?? null,
				updated.description ?? null,
				updated.backend ? JSON.stringify(updated.backend) : null,
				updated.source ? JSON.stringify(updated.source) : null,
				updated.gatewayMeta ? JSON.stringify(updated.gatewayMeta) : null,
				updated.workItemId ?? null,
				updated.roleName ?? null,
				sessionId,
			);

		this.sessions.set(sessionId, updated);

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
			const now = Date.now();
			existing.lastActivityAt = now;
			this.db
				.prepare('UPDATE sessions SET last_activity_at = ? WHERE session_id = ?')
				.run(now, sessionId);
		}
	}

	/** Archive a session (mark inactive but keep record) */
	archiveSession(sessionId: SessionId): SessionRecord | undefined {
		const existing = this.sessions.get(sessionId);
		if (!existing) return undefined;

		const now = Date.now();
		const updated: SessionRecord = {
			...existing,
			status: 'archived',
			lastActivityAt: now,
		};

		this.db
			.prepare('UPDATE sessions SET status = ?, last_activity_at = ? WHERE session_id = ?')
			.run('archived', now, sessionId);

		this.sessions.set(sessionId, updated);

		// Notify observers to clean up
		this.callbacks.onSessionRemoved?.(sessionId);

		return updated;
	}

	/** Delete a session entirely */
	deleteSession(sessionId: SessionId): boolean {
		const existed = this.sessions.delete(sessionId);
		if (existed) {
			this.db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId);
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
	 * Find session by provider and continuation key.
	 * Used for routing turns to the correct CP session when resuming.
	 */
	findByContinuationKey(
		provider: ProviderDomain,
		continuationKey: string,
	): SessionRecord | undefined {
		for (const session of this.sessions.values()) {
			if (
				session.harness.provider === provider &&
				session.harness.continuationKey === continuationKey
			) {
				return session;
			}
		}
		return undefined;
	}

	/**
	 * Update the continuation key for a session.
	 * Called after the first successful turn to persist the continuity key.
	 */
	updateContinuationKey(
		sessionId: SessionId,
		provider: ProviderDomain,
		continuationKey: string,
	): SessionRecord {
		const existing = this.sessions.get(sessionId);
		if (!existing) {
			throw new Error(`Session not found: ${sessionId}`);
		}

		const now = Date.now();
		const updated: SessionRecord = {
			...existing,
			lastActivityAt: now,
			harness: { provider, continuationKey },
			runtimeUpdatedAt: now,
		};

		// Update in DB - use harness_session_id for backward compat until migration 029
		this.db
			.prepare(
				`
			UPDATE sessions SET
				last_activity_at = ?,
				harness_session_id = ?
			WHERE session_id = ?
		`,
			)
			.run(now, continuationKey, sessionId);

		this.sessions.set(sessionId, updated);
		return updated;
	}

	/**
	 * Clear the continuation key for a session.
	 * Used for harness_session_not_found recovery to create a new harness session.
	 */
	clearContinuationKey(sessionId: SessionId): SessionRecord {
		const existing = this.sessions.get(sessionId);
		if (!existing) {
			throw new Error(`Session not found: ${sessionId}`);
		}

		const now = Date.now();
		const updated: SessionRecord = {
			...existing,
			lastActivityAt: now,
			harness: { provider: existing.harness.provider },
			runtimeUpdatedAt: now,
		};

		// Update in DB
		this.db
			.prepare(
				`
			UPDATE sessions SET
				last_activity_at = ?,
				harness_session_id = NULL
			WHERE session_id = ?
		`,
			)
			.run(now, sessionId);

		this.sessions.set(sessionId, updated);
		return updated;
	}

	/**
	 * Update active harness process binding.
	 */
	updateActiveHarnessProcess(
		sessionId: SessionId,
		harnessProcessId: HarnessProcessId | null,
	): SessionRecord {
		const existing = this.sessions.get(sessionId);
		if (!existing) {
			throw new Error(`Session not found: ${sessionId}`);
		}

		const now = Date.now();
		const active: SessionRuntimeBinding = { ...existing.active };
		if (harnessProcessId) {
			active.harnessProcessId = harnessProcessId;
		} else {
			active.harnessProcessId = undefined;
		}

		const updated: SessionRecord = {
			...existing,
			active: Object.keys(active).length > 0 ? active : undefined,
			runtimeUpdatedAt: now,
		};

		this.sessions.set(sessionId, updated);
		return updated;
	}

	/**
	 * Update active tmux pane binding.
	 */
	updateActiveTmuxPane(sessionId: SessionId, tmuxPane: TmuxPaneRef | null): SessionRecord {
		const existing = this.sessions.get(sessionId);
		if (!existing) {
			throw new Error(`Session not found: ${sessionId}`);
		}

		const now = Date.now();
		const active: SessionRuntimeBinding = { ...existing.active };
		if (tmuxPane) {
			active.tmuxPane = tmuxPane;
		} else {
			active.tmuxPane = undefined;
		}

		const updated: SessionRecord = {
			...existing,
			active: Object.keys(active).length > 0 ? active : undefined,
			runtimeUpdatedAt: now,
		};

		this.sessions.set(sessionId, updated);
		return updated;
	}

	/**
	 * Update active Ghostty surface binding.
	 */
	updateActiveGhosttySurface(
		sessionId: SessionId,
		ghosttySurfaceId: GhosttySurfaceId | null,
	): SessionRecord {
		const existing = this.sessions.get(sessionId);
		if (!existing) {
			throw new Error(`Session not found: ${sessionId}`);
		}

		const now = Date.now();
		const active: SessionRuntimeBinding = { ...existing.active };
		if (ghosttySurfaceId) {
			active.ghosttySurfaceId = ghosttySurfaceId;
		} else {
			active.ghosttySurfaceId = undefined;
		}

		const updated: SessionRecord = {
			...existing,
			active: Object.keys(active).length > 0 ? active : undefined,
			runtimeUpdatedAt: now,
		};

		this.sessions.set(sessionId, updated);
		return updated;
	}

	/**
	 * Clear all active runtime bindings.
	 */
	clearActiveBindings(sessionId: SessionId): SessionRecord {
		const existing = this.sessions.get(sessionId);
		if (!existing) {
			throw new Error(`Session not found: ${sessionId}`);
		}

		const now = Date.now();
		const updated: SessionRecord = {
			...existing,
			active: undefined,
			runtimeUpdatedAt: now,
		};

		this.sessions.set(sessionId, updated);
		return updated;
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

	// =========================================================================
	// WorkItem-Scoped Session Queries
	// =========================================================================

	/**
	 * List all sessions associated with a WorkItem.
	 * Supports filtering by role, name, and status.
	 */
	listSessionsForWorkItem(
		workItemId: WorkItemId,
		query?: {
			roleName?: WorkItemRoleName;
			name?: string;
			status?: 'active' | 'archived';
			select?: 'all' | 'latest';
		},
	): SessionRecord[] {
		let sessions = [...this.sessions.values()].filter((s) => s.workItemId === workItemId);

		// Apply filters
		if (query?.roleName) {
			sessions = sessions.filter((s) => s.roleName === query.roleName);
		}
		if (query?.name) {
			sessions = sessions.filter((s) => s.name === query.name);
		}
		if (query?.status) {
			sessions = sessions.filter((s) => s.status === query.status);
		}

		// Sort by lastActivityAt descending (most recent first)
		sessions.sort((a, b) => b.lastActivityAt - a.lastActivityAt);

		// If select=latest, return only the most recent
		if (query?.select === 'latest' && sessions.length > 0) {
			return [sessions[0]];
		}

		return sessions;
	}

	/**
	 * Get session by (workItemId, roleName, name).
	 * Returns undefined if not found or if multiple matches exist.
	 */
	getSessionByWorkItemRoleName(
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
		name: string,
	): SessionRecord | undefined {
		const matches = [...this.sessions.values()].filter(
			(s) =>
				s.workItemId === workItemId &&
				s.roleName === roleName &&
				s.name === name &&
				s.status === 'active',
		);

		// Return undefined if multiple matches (ambiguous)
		if (matches.length !== 1) {
			return undefined;
		}

		return matches[0];
	}

	/**
	 * Get most recent active session for a role on a WorkItem.
	 */
	getLatestSessionForWorkItemRole(
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
	): SessionRecord | undefined {
		const sessions = this.listSessionsForWorkItem(workItemId, {
			roleName,
			status: 'active',
			select: 'latest',
		});
		return sessions[0];
	}

	/**
	 * Bind an existing session to a WorkItem and role.
	 * Updates the session's workItemId and roleName fields.
	 */
	bindSessionToWorkItem(
		sessionId: SessionId,
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
	): SessionRecord {
		return this.updateSession(sessionId, { workItemId, roleName });
	}
}
