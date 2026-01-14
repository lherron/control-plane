/**
 * Repository interfaces for project and session storage.
 *
 * These interfaces define the public contract for both file-based
 * and SQLite-backed implementations, allowing them to be used
 * interchangeably throughout the codebase.
 */

import type {
	Binding,
	ConversationRef,
	GatewayId,
	ProjectConfig,
	ProjectId,
	RunDetail,
	RunId,
	RunStatus,
	RunSummary,
	SessionBackendKind,
	SessionBackendRef,
	SessionGatewayMeta,
	SessionId,
	SessionRecord,
} from '@lherron/shared';

// =============================================================================
// Session Repository Types
// =============================================================================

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

/** Callbacks for session lifecycle events */
export interface SessionRepositoryCallbacks {
	/** Called when a session is archived or deleted */
	onSessionRemoved?: (sessionId: SessionId) => void;
}

// =============================================================================
// IProjectRepository Interface
// =============================================================================

/**
 * Interface for project and binding storage.
 *
 * Both ProjectRegistry (file-based) and ProjectRepositoryDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 */
export interface IProjectRepository {
	// Lifecycle
	load(): Promise<void>;

	// Projects
	listProjects(): ProjectConfig[];
	getProject(projectId: ProjectId): ProjectConfig | undefined;
	upsertProject(input: Partial<ProjectConfig> & { rootDir: string }): ProjectConfig;
	updateProject(projectId: ProjectId, patch: Partial<ProjectConfig>): ProjectConfig;
	removeProject(projectId: ProjectId): boolean;
	resolveProjectIdForPath(path: string): ProjectId | undefined;

	// Deprecated aliases
	/** @deprecated use listProjects */
	listSpaces(): ProjectConfig[];
	/** @deprecated use getProject */
	getSpace(spaceId: ProjectId): ProjectConfig | undefined;
	/** @deprecated use upsertProject */
	upsertSpace(input: Partial<ProjectConfig> & { rootDir: string }): ProjectConfig;
	/** @deprecated use updateProject */
	updateSpace(spaceId: ProjectId, patch: Partial<ProjectConfig>): ProjectConfig;
	/** @deprecated use removeProject */
	removeSpace(spaceId: ProjectId): boolean;

	// Bindings
	listBindings(): Binding[];
	listBindingsForProject(projectId: ProjectId): Binding[];
	listBindingsForGateway(gatewayId: GatewayId): Binding[];
	upsertBinding(binding: Binding): Binding;
	removeBinding(bindingId: string): boolean;
}

// =============================================================================
// ISessionRepository Interface
// =============================================================================

/**
 * Interface for session storage.
 *
 * Both SessionRepository (file-based) and SessionRepositoryDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 */
export interface ISessionRepository {
	// Lifecycle
	load(): Promise<void>;
	setCallbacks(callbacks: SessionRepositoryCallbacks): void;

	// Query
	listSessions(): SessionRecord[];
	listSessionsForProject(projectId: ProjectId): SessionRecord[];
	listActiveSessionsForProject(projectId: ProjectId): SessionRecord[];
	getSession(sessionId: SessionId): SessionRecord | undefined;
	findByBackendSessionId(backendSessionId: string): SessionRecord | undefined;

	// Mutations
	createSession(opts: CreateSessionOptions): SessionRecord;
	updateSession(sessionId: SessionId, opts: UpdateSessionOptions): SessionRecord;
	updateBackendRef(sessionId: SessionId, backend: SessionBackendRef): SessionRecord;
	touchSession(sessionId: SessionId): void;
	archiveSession(sessionId: SessionId): SessionRecord | undefined;
	deleteSession(sessionId: SessionId): boolean;

	// Session resolution
	resolveSession(
		projectId: ProjectId,
		conversation: ConversationRef,
		bindings: Binding[],
		backendKind: SessionBackendKind,
	): { session: SessionRecord; created: boolean };

	createAndRebind(
		projectId: ProjectId,
		backendKind: SessionBackendKind,
		_channelId?: string,
	): SessionRecord;
}

// =============================================================================
// Run History Index Entry
// =============================================================================

/**
 * Index entry for a run (lightweight summary used for listing).
 */
export interface RunHistoryIndexEntry {
	runId: RunId;
	projectId: ProjectId;
	sessionId?: SessionId;
	status: RunStatus;
	createdAt: number;
	completedAt?: number;
	inputPreview?: string;
}

// =============================================================================
// IRunHistoryRepository Interface
// =============================================================================

/**
 * Interface for run history storage.
 *
 * Both RunHistoryRepository (file-based) and RunHistoryRepositoryDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 */
export interface IRunHistoryRepository {
	// Lifecycle
	load(): Promise<void>;

	// Query
	getRunDetail(runId: RunId): RunDetail | undefined;
	listRunSummaries(options?: {
		projectId?: ProjectId;
		sessionId?: SessionId;
		status?: RunStatus;
		limit?: number;
	}): RunSummary[];
	listIndexEntries(options?: {
		projectId?: ProjectId;
		sessionId?: SessionId;
		status?: RunStatus;
		limit?: number;
	}): RunHistoryIndexEntry[];

	// Mutations
	saveRunDetail(detail: RunDetail): void;
}

// =============================================================================
// WrkqActorRecord Type
// =============================================================================

/**
 * A wrkq actor record representing a user or agent identity.
 */
export interface WrkqActorRecord {
	actor_id: string;
	slug: string;
	display_name?: string;
	role: 'human' | 'agent' | 'system';
	meta?: Record<string, unknown>;
	created_at: string;
	updated_at: string;
}

// =============================================================================
// IWrkqActorDirectory Interface
// =============================================================================

/**
 * Interface for wrkq actor directory storage.
 *
 * Both WrkqActorDirectory (file-based) and WrkqActorDirectoryDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 */
export interface IWrkqActorDirectory {
	// Lifecycle
	load(): Promise<void>;

	// Query
	list(): WrkqActorRecord[];
	getById(actorId: string): WrkqActorRecord | null;
	getBySlug(slug: string): WrkqActorRecord | null;

	// Mutations
	create(input: {
		slug: string;
		display_name?: string;
		role?: WrkqActorRecord['role'];
		meta?: Record<string, unknown>;
	}): WrkqActorRecord;

	update(
		actorId: string,
		patch: {
			slug?: string;
			display_name?: string | null;
			role?: WrkqActorRecord['role'];
			meta?: Record<string, unknown> | null;
		},
	): WrkqActorRecord;
}
