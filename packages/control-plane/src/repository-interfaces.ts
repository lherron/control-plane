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
	HookCatalogMeta,
	ProjectConfig,
	ProjectId,
	ProjectSkillResource,
	RunDetail,
	RunId,
	RunStatus,
	RunSummary,
	SessionBackendKind,
	SessionBackendRef,
	SessionGatewayMeta,
	SessionId,
	SessionRecord,
	ToolCatalogMeta,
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
	/** Called when a new session is created */
	onSessionCreated?: (session: SessionRecord) => void;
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

// =============================================================================
// ISkillCatalogStore Interface
// =============================================================================

/**
 * Interface for skill catalog storage.
 *
 * Both SkillCatalogStore (file-based) and SkillCatalogStoreDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 */
export interface ISkillCatalogStore {
	// Query
	readMarkdown(skillId: string): Promise<string>;
	listResources(skillId: string): Promise<ProjectSkillResource[]>;
	hasSkill(skillId: string): Promise<boolean>;

	// Mutations
	writeMarkdown(skillId: string, markdown: string): Promise<string>;
	writeResource(
		skillId: string,
		resourcePath: string,
		content: Buffer,
	): Promise<ProjectSkillResource>;

	// Materialization
	copyToDir(skillId: string, destDir: string): Promise<void>;
	syncFromDir(
		skillId: string,
		sourceDir: string,
		options: { deleteMissing: boolean },
	): Promise<ProjectSkillResource[]>;
}

// =============================================================================
// IHookCatalogStore Interface
// =============================================================================

/**
 * Interface for hook catalog storage.
 *
 * Both HookCatalogStore (file-based) and HookCatalogStoreDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 */
export interface IHookCatalogStore {
	// Query
	readHook(hookId: string): Promise<{ typescript: string; meta: HookCatalogMeta }>;
	hasHook(hookId: string): Promise<boolean>;

	// Mutations
	writeHook(input: {
		hookId: string;
		name: string;
		events: string[];
		typescript: string;
	}): Promise<HookCatalogMeta>;
}

// =============================================================================
// IToolCatalogStore Interface
// =============================================================================

/**
 * Interface for tool catalog storage.
 *
 * Both ToolCatalogStore (file-based) and ToolCatalogStoreDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 */
export interface IToolCatalogStore {
	// Query
	readTool(toolId: string): Promise<{ typescript: string; meta: ToolCatalogMeta }>;
	hasTool(toolId: string): Promise<boolean>;

	// Mutations
	writeTool(input: {
		toolId: string;
		name: string;
		description: string;
		schema: Record<string, unknown>;
		typescript: string;
	}): Promise<ToolCatalogMeta>;
}

// =============================================================================
// Catalogs Type (for dependency injection)
// =============================================================================

/**
 * Type for the catalogs object passed to various services.
 * Contains all three catalog stores.
 */
export interface Catalogs {
	skills: ISkillCatalogStore;
	hooks: IHookCatalogStore;
	tools: IToolCatalogStore;
}

// =============================================================================
// IPreferenceStore Interface
// =============================================================================

/**
 * User preference value (stored as JSON-serializable scalar).
 */
export type PreferenceValue = string | number | boolean | null;

/**
 * Stored preference with metadata.
 */
export interface StoredPreference {
	key: string;
	value: PreferenceValue;
	updatedAt: number;
}

/**
 * Interface for user preference storage.
 *
 * Both PreferenceStore (in-memory) and PreferenceStoreDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 *
 * Preferences are stored per-project with JSON-serializable scalar values.
 */
export interface IPreferenceStore {
	// Query
	get(projectId: ProjectId, key: string): StoredPreference | null;
	list(projectId: ProjectId): StoredPreference[];

	// Mutations
	set(projectId: ProjectId, key: string, value: PreferenceValue): void;
	clear(projectId: ProjectId): void;
}

// =============================================================================
// IMediaRepository Interface
// =============================================================================

/**
 * Media metadata stored in database or file.
 */
export interface MediaMeta {
	id: string;
	filename?: string;
	mimeType?: string;
	size: number;
	createdAt: number;
	projectId?: ProjectId;
	runId?: RunId;
}

/**
 * Media record with resolved file path.
 */
export interface MediaRecord extends MediaMeta {
	/** Resolved absolute path to binary data (for file-backed storage) */
	dataPath?: string;
	/** Storage kind discriminator */
	storageKind: 'file' | 'db';
	/** Binary data (for db-backed storage only) */
	data?: Buffer;
}

/**
 * Options for storing media.
 */
export interface StoreMediaOptions {
	filename?: string;
	mimeType?: string;
	projectId?: ProjectId;
	runId?: RunId;
	/** If true and size is small, store in DB. Default: false (file-backed) */
	preferDb?: boolean;
}

/**
 * Interface for media storage.
 *
 * Both the file-based media functions and MediaRepositoryDb (SQLite)
 * implement this interface, allowing them to be used interchangeably.
 *
 * Media can be stored as:
 * - File-backed (default): metadata in DB/file, binary on disk
 * - DB-backed (optional): both metadata and binary in DB
 */
export interface IMediaRepository {
	// Query
	getMedia(mediaId: string): MediaRecord | null;
	listMedia(options?: {
		projectId?: ProjectId;
		runId?: RunId;
		limit?: number;
	}): MediaMeta[];

	// Mutations
	storeMedia(data: Buffer, options?: StoreMediaOptions): MediaRecord;
	deleteMedia(mediaId: string): boolean;
}

// =============================================================================
// ISessionOutputsRepository Interface
// =============================================================================

/**
 * Session output metadata stored in database.
 */
export interface SessionOutputMeta {
	outputId: string;
	sessionId: SessionId;
	kind: string;
	storageRootKind: string;
	relativePath: string;
	pathAbs?: string;
	sizeBytes?: number;
	contentHash?: string;
	createdAt: number;
	lastSeenAt?: number;
}

/**
 * Session output record with resolved file path.
 */
export interface SessionOutputRecord extends SessionOutputMeta {
	/** Resolved absolute path to file (for serving) */
	resolvedPath?: string;
}

/**
 * Options for creating a session output.
 */
export interface CreateSessionOutputOptions {
	sessionId: SessionId;
	kind: string;
	storageRootKind: string;
	relativePath: string;
	pathAbs?: string;
	sizeBytes?: number;
	contentHash?: string;
}

/**
 * Interface for session output storage.
 *
 * Session outputs track file-backed artifacts (transcripts, pi sessions, etc.)
 * associated with sessions. The actual content remains on disk; the database
 * stores metadata and paths for secure resolution.
 *
 * Key design:
 * - storage_root_kind + relative_path enable secure file serving
 * - path_abs is for debugging only; never used for serving
 * - content_hash allows ETag generation for caching
 */
export interface ISessionOutputsRepository {
	// Query
	getOutput(outputId: string): SessionOutputRecord | null;
	listOutputs(options?: {
		sessionId?: SessionId;
		kind?: string;
		limit?: number;
	}): SessionOutputMeta[];
	getOutputByPath(sessionId: SessionId, relativePath: string): SessionOutputRecord | null;

	// Mutations
	createOutput(options: CreateSessionOutputOptions): SessionOutputRecord;
	updateOutput(
		outputId: string,
		patch: {
			sizeBytes?: number;
			contentHash?: string;
			lastSeenAt?: number;
		},
	): SessionOutputRecord;
	deleteOutput(outputId: string): boolean;
	deleteOutputsForSession(sessionId: SessionId): number;
}
