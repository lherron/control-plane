/**
 * Repository interfaces for project and session storage.
 *
 * These interfaces define the public contract for SQLite-backed
 * implementations throughout the codebase.
 */

import type {
	Binding,
	ConversationRef,
	CronDelivery,
	CronJob,
	CronJobState,
	CronPayload,
	CronSchedule,
	CronSessionTarget,
	CronWakeMode,
	ExecTargetRef,
	GatewayId,
	GhosttySurfaceId,
	HarnessFrontend,
	HarnessProcess,
	HarnessProcessId,
	HeartbeatConfig,
	HookCatalogMeta,
	InteractionMode,
	IoMode,
	ProcessStatus,
	ProjectConfig,
	ProjectId,
	ProjectSkillResource,
	ProviderDomain,
	RexSessionEvent,
	RunDetail,
	RunId,
	RunKind,
	RunOutput,
	RunOutputId,
	RunStatus,
	RunSummary,
	SessionBackendKind,
	SessionBackendRef,
	SessionGatewayMeta,
	SessionId,
	SessionRecord,
	SystemEvent,
	SystemEventKind,
	TaskState,
	TmuxPaneRef,
	ToolCatalogMeta,
	WorkItem,
	WorkItemEvent,
	WorkItemEventId,
	WorkItemId,
	WorkItemLock,
	WorkItemLockId,
	WorkItemLockMode,
	WorkItemLockResource,
	WorkItemRoleBinding,
	WorkItemRoleName,
	WorkItemRosterV1,
	WorkItemSourceKind,
	WorkItemSourceRef,
	WorkspaceId,
} from '@lherron/shared';

// =============================================================================
// Session Repository Types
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

/** Callbacks for session lifecycle events */
export interface SessionRepositoryCallbacks {
	/** Called when a new session is created */
	onSessionCreated?: (session: SessionRecord) => void;
	/** Called when a session is archived or deleted */
	onSessionRemoved?: (sessionId: SessionId) => void;
}

/** Query options for WorkItem-scoped session lookups */
export interface WorkItemSessionQuery {
	/** Filter by role name */
	roleName?: WorkItemRoleName;
	/** Filter by session name */
	name?: string;
	/** Filter by session status */
	status?: 'active' | 'archived';
	/** Selection strategy: 'all' returns array, 'latest' returns most recent */
	select?: 'all' | 'latest';
}

// =============================================================================
// IProjectRepository Interface
// =============================================================================

/**
 * Interface for project and binding storage.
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
	/** Find session by provider and continuation key */
	findByContinuationKey(
		provider: ProviderDomain,
		continuationKey: string,
	): SessionRecord | undefined;

	// WorkItem-scoped queries
	/** List all sessions associated with a WorkItem */
	listSessionsForWorkItem(workItemId: WorkItemId, query?: WorkItemSessionQuery): SessionRecord[];
	/** Get session by (workItemId, roleName, name) - returns undefined if not found or multiple matches */
	getSessionByWorkItemRoleName(
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
		name: string,
	): SessionRecord | undefined;
	/** Get most recent session for a role on a WorkItem */
	getLatestSessionForWorkItemRole(
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
	): SessionRecord | undefined;
	/** Bind an existing session to a WorkItem and role */
	bindSessionToWorkItem(
		sessionId: SessionId,
		workItemId: WorkItemId,
		roleName: WorkItemRoleName,
	): SessionRecord;

	// Mutations
	createSession(opts: CreateSessionOptions): SessionRecord;
	updateSession(sessionId: SessionId, opts: UpdateSessionOptions): SessionRecord;
	updateBackendRef(sessionId: SessionId, backend: SessionBackendRef): SessionRecord;
	/** Update the continuation key after first successful turn */
	updateContinuationKey(
		sessionId: SessionId,
		provider: ProviderDomain,
		continuationKey: string,
	): SessionRecord;
	/** Clear the continuation key (for harness_session_not_found recovery) */
	clearContinuationKey(sessionId: SessionId): SessionRecord;
	/** Update active harness process binding */
	updateActiveHarnessProcess(
		sessionId: SessionId,
		harnessProcessId: HarnessProcessId | null,
	): SessionRecord;
	/** Update active tmux pane binding */
	updateActiveTmuxPane(sessionId: SessionId, tmuxPane: TmuxPaneRef | null): SessionRecord;
	/** Update active Ghostty surface binding */
	updateActiveGhosttySurface(
		sessionId: SessionId,
		ghosttySurfaceId: GhosttySurfaceId | null,
	): SessionRecord;
	/** Clear all active runtime bindings */
	clearActiveBindings(sessionId: SessionId): SessionRecord;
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
	workItemId?: WorkItemId;
	kind?: RunKind;
	roleName?: WorkItemRoleName;
	agentId?: string;
	parentRunId?: RunId;
	workspaceId?: WorkspaceId;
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
 */
export interface IRunHistoryRepository {
	// Lifecycle
	load(): Promise<void>;

	// Query
	getRunDetail(runId: RunId): RunDetail | undefined;
	listRunSummaries(options?: {
		projectId?: ProjectId;
		sessionId?: SessionId;
		parentRunId?: RunId;
		status?: RunStatus;
		limit?: number;
	}): RunSummary[];
	listIndexEntries(options?: {
		projectId?: ProjectId;
		sessionId?: SessionId;
		parentRunId?: RunId;
		status?: RunStatus;
		limit?: number;
	}): RunHistoryIndexEntry[];

	// Mutations
	saveRunDetail(detail: RunDetail): void;
}

// =============================================================================
// Project Roster Repository Types
// =============================================================================

export interface ProjectRosterUpdateResult<T> {
	roster: WorkItemRosterV1;
	created: boolean;
	value: T;
}

/** Callbacks for project roster lifecycle events */
export interface ProjectRosterCallbacks {
	/** Called when a roster is updated (after transaction commits) */
	onRosterChanged?: (projectId: ProjectId, roster: WorkItemRosterV1) => void;
}

export interface IProjectRosterRepository {
	getRoster(projectId: ProjectId): WorkItemRosterV1 | null;
	withRoster<T>(
		projectId: ProjectId,
		options: { createIfMissing?: boolean; now?: number },
		updater: (roster: WorkItemRosterV1, created: boolean) => { roster: WorkItemRosterV1; value: T },
	): ProjectRosterUpdateResult<T> | null;
	/** Set callbacks for roster lifecycle events */
	setCallbacks?(callbacks: ProjectRosterCallbacks): void;
}

// =============================================================================
// Work Item Repository Types
// =============================================================================

export interface CreateWorkItemOptions {
	workItemId?: WorkItemId;
	projectId: ProjectId;
	sourceKind: WorkItemSourceKind;
	sourceRef: WorkItemSourceRef;
	policy: Record<string, unknown>;
	blackboard?: Record<string, unknown>;
	roster?: WorkItem['roster'];
	taskStateCache?: TaskState | null;
	taskEtagCache?: number | null;
	taskUpdatedAtMsCache?: number | null;
	coordinatorRunId?: RunId | null;
	lastActivityAt?: number | null;
	archivedAt?: number | null;
	createdAt?: number;
}

export interface UpdateWorkItemOptions {
	policy?: Record<string, unknown>;
	blackboard?: Record<string, unknown> | null;
	roster?: WorkItem['roster'] | null;
	taskStateCache?: TaskState | null;
	taskEtagCache?: number | null;
	taskUpdatedAtMsCache?: number | null;
	coordinatorRunId?: RunId | null;
	lastActivityAt?: number | null;
	archivedAt?: number | null;
	updatedAt?: number;
}

export interface IWorkItemRepository {
	getWorkItem(workItemId: WorkItemId): WorkItem | null;
	getWorkItemBySource(options: {
		sourceKind: WorkItemSourceKind;
		sourceRef: WorkItemSourceRef;
		projectId?: ProjectId;
	}): WorkItem | null;
	listWorkItems(options?: {
		projectId?: ProjectId;
		sourceKind?: WorkItemSourceKind;
		includeArchived?: boolean;
		limit?: number;
	}): WorkItem[];
	createWorkItem(options: CreateWorkItemOptions): WorkItem;
	updateWorkItem(workItemId: WorkItemId, patch: UpdateWorkItemOptions): WorkItem;
}

export interface UpsertWorkItemRoleBindingOptions {
	workItemId: WorkItemId;
	roleName: WorkItemRoleName;
	enabled: boolean;
	maxParallel?: number;
	roleOverrides?: Record<string, unknown>;
}

export interface IWorkItemRoleBindingsRepository {
	listRoles(workItemId: WorkItemId): WorkItemRoleBinding[];
	upsertRoleBinding(options: UpsertWorkItemRoleBindingOptions): WorkItemRoleBinding;
	removeRoleBinding(workItemId: WorkItemId, roleName: WorkItemRoleName): boolean;
}

export interface CreateWorkItemLockOptions {
	workItemId: WorkItemId;
	resource: WorkItemLockResource;
	mode: WorkItemLockMode;
	holderRunId?: RunId;
	holderSessionId?: SessionId;
	acquiredAt?: number;
	expiresAt: number;
	meta?: Record<string, unknown>;
}

export interface UpdateWorkItemLockOptions {
	holderRunId?: RunId | null;
	holderSessionId?: SessionId | null;
	expiresAt?: number;
	releasedAt?: number | null;
	meta?: Record<string, unknown> | null;
}

export interface IWorkItemLocksRepository {
	getLock(lockId: WorkItemLockId): WorkItemLock | null;
	listLocks(options?: {
		workItemId?: WorkItemId;
		resource?: WorkItemLockResource;
		onlyActive?: boolean;
		holderRunId?: RunId;
		limit?: number;
	}): WorkItemLock[];
	createLock(options: CreateWorkItemLockOptions): WorkItemLock;
	updateLock(lockId: WorkItemLockId, patch: UpdateWorkItemLockOptions): WorkItemLock;
	releaseLock(lockId: WorkItemLockId, releasedAt?: number): WorkItemLock;
	deleteLock(lockId: WorkItemLockId): boolean;
}

export interface CreateWorkItemEventOptions {
	eventId?: WorkItemEventId;
	workItemId: WorkItemId;
	runId?: RunId;
	type: string;
	payload?: Record<string, unknown>;
	createdAt?: number;
}

export interface IWorkItemEventsRepository {
	appendEvent(options: CreateWorkItemEventOptions): WorkItemEvent;
	listEvents(options: {
		workItemId: WorkItemId;
		runId?: RunId;
		limit?: number;
	}): WorkItemEvent[];
}

// =============================================================================
// Run Events Repository Types
// =============================================================================

/**
 * Run event record stored in the database.
 * Captures all run-scoped events for replay and audit.
 */
export interface RunEventRecord {
	eventId: number;
	runId: RunId;
	projectId: ProjectId;
	sessionId?: SessionId;
	seq: number;
	eventType: string;
	payload: RexSessionEvent;
	payloadTruncated?: boolean;
	createdAt: number;
}

/**
 * Options for creating a run event.
 */
export interface CreateRunEventOptions {
	runId: RunId;
	projectId: ProjectId;
	sessionId?: SessionId;
	seq: number;
	eventType: string;
	payload: RexSessionEvent;
}

/**
 * Interface for run events storage.
 *
 * Provides an append-only log of all run-scoped events (tool execution,
 * messages, permissions, etc.) for run reconstruction after EventHub
 * cache expiration.
 */
export interface IRunEventsRepository {
	/** Append an event to the run's event log */
	appendEvent(options: CreateRunEventOptions): RunEventRecord;

	/** List events for a run with optional filtering */
	listEvents(options: {
		runId: RunId;
		types?: string[];
		limit?: number;
		offset?: number;
	}): { events: RunEventRecord[]; total: number };

	/** Count events for a run */
	countEvents(runId: RunId): number;
}

// =============================================================================
// Cron + Heartbeat Repository Types
// =============================================================================

export interface CreateCronJobOptions {
	jobId?: string;
	projectId: ProjectId;
	name: string;
	enabled?: boolean;
	sessionTarget: CronSessionTarget;
	sessionId?: SessionId;
	wakeMode?: CronWakeMode;
	deleteAfterRun?: boolean;
	schedule: CronSchedule;
	payload: CronPayload;
	delivery?: CronDelivery;
	state?: CronJobState;
	createdAt?: number;
	updatedAt?: number;
}

export interface UpdateCronJobOptions {
	name?: string;
	enabled?: boolean;
	sessionTarget?: CronSessionTarget;
	sessionId?: SessionId | null;
	wakeMode?: CronWakeMode;
	deleteAfterRun?: boolean;
	schedule?: CronSchedule;
	payload?: CronPayload;
	delivery?: CronDelivery | null;
	state?: Partial<CronJobState>;
	updatedAt?: number;
}

export interface ICronJobsRepository {
	getJob(jobId: string): CronJob | null;
	listJobs(options?: {
		projectId?: ProjectId;
		enabled?: boolean;
		sessionTarget?: CronSessionTarget;
		limit?: number;
	}): CronJob[];
	createJob(options: CreateCronJobOptions): CronJob;
	updateJob(jobId: string, patch: UpdateCronJobOptions): CronJob;
	deleteJob(jobId: string): boolean;
	listDueJobs(nowMs: number, options?: { projectId?: ProjectId; limit?: number }): CronJob[];
	tryAcquireRunLease(jobId: string, runningAtMs?: number): boolean;
	clearRunLease(jobId: string): boolean;
}

export interface EnqueueSystemEventOptions {
	id?: string;
	projectId: ProjectId;
	sessionId: SessionId;
	kind: SystemEventKind;
	contextKey?: string;
	text: string;
	createdAt?: number;
}

export interface EnqueueSystemEventResult {
	inserted: boolean;
	replaced: boolean;
	deduped: boolean;
	event?: SystemEvent;
}

export interface ISystemEventsRepository {
	enqueueEvent(options: EnqueueSystemEventOptions, queueLimit?: number): EnqueueSystemEventResult;
	listEvents(options: {
		projectId: ProjectId;
		sessionId: SessionId;
		includeClaimed?: boolean;
		limit?: number;
	}): SystemEvent[];
	claimEvents(options: {
		projectId: ProjectId;
		sessionId: SessionId;
		claimId: string;
		limit?: number;
	}): SystemEvent[];
	drainClaim(claimId: string): number;
	releaseClaim(claimId: string): number;
	clearSession(projectId: ProjectId, sessionId: SessionId): number;
	countPending(projectId: ProjectId, sessionId: SessionId): number;
}

export interface IHeartbeatConfigRepository {
	getConfig(projectId: ProjectId): HeartbeatConfig | null;
	listConfigs(options?: { enabled?: boolean; limit?: number }): HeartbeatConfig[];
	upsertConfig(
		projectId: ProjectId,
		patch: {
			enabled?: boolean;
			sessionId?: SessionId | null;
			every?: string | null;
			prompt?: string | null;
			ackMaxChars?: number | null;
			activeHours?: HeartbeatConfig['activeHours'] | null;
			target?: HeartbeatConfig['target'] | null;
			model?: string | null;
			harness?: string | null;
		},
	): HeartbeatConfig;
	deleteConfig(projectId: ProjectId): boolean;
}

// =============================================================================
// Harness Process Repository Types
// =============================================================================

/**
 * Options for creating a harness process record.
 */
export interface CreateHarnessProcessOptions {
	processId?: HarnessProcessId;
	sessionId: SessionId;
	projectId: ProjectId;
	provider: ProviderDomain;
	frontend: HarnessFrontend;
	continuationKey?: string;
	interactionMode: InteractionMode;
	ioMode: IoMode;
	execTarget: ExecTargetRef;
	nativeHandle?: string;
	status?: ProcessStatus;
	startedAt?: number;
	tmuxPane?: TmuxPaneRef;
	ghosttySurfaceId?: GhosttySurfaceId;
}

/**
 * Options for updating a harness process record.
 */
export interface UpdateHarnessProcessOptions {
	continuationKey?: string | null;
	nativeHandle?: string | null;
	status?: ProcessStatus;
	exitedAt?: number | null;
	exitCode?: number | null;
	tmuxPane?: TmuxPaneRef | null;
	ghosttySurfaceId?: GhosttySurfaceId | null;
}

/**
 * Interface for harness process storage.
 *
 * Tracks in-flight harness process executions (CLI or SDK).
 * Process records include provider, frontend, interaction mode, I/O mode,
 * lifecycle status, and optional tmux/ghostty bindings.
 */
export interface IHarnessProcessRepository {
	// Query
	/** Get a process by its ID */
	getProcess(processId: HarnessProcessId): HarnessProcess | undefined;
	/** List processes for a session (ordered by startedAt DESC) */
	listProcessesForSession(
		sessionId: SessionId,
		options?: { status?: ProcessStatus; limit?: number },
	): HarnessProcess[];
	/** List processes for a project (ordered by startedAt DESC) */
	listProcessesForProject(
		projectId: ProjectId,
		options?: { status?: ProcessStatus; limit?: number },
	): HarnessProcess[];
	/** Find process by Ghostty surface ID */
	findByGhosttySurface(ghosttySurfaceId: GhosttySurfaceId): HarnessProcess | undefined;

	// Mutations
	/** Create a new harness process record */
	createProcess(options: CreateHarnessProcessOptions): HarnessProcess;
	/** Update a harness process record */
	updateProcess(processId: HarnessProcessId, patch: UpdateHarnessProcessOptions): HarnessProcess;
	/** Mark a process as exited */
	updateProcessExited(
		processId: HarnessProcessId,
		exitCode?: number,
		exitedAt?: number,
	): HarnessProcess;
	/** Update process status only */
	updateProcessStatus(processId: HarnessProcessId, status: ProcessStatus): HarnessProcess;
}

export interface CreateRunOutputOptions {
	outputId?: RunOutputId;
	runId: RunId;
	kind: string;
	storageRootKind: string;
	relativePath: string;
	sizeBytes?: number;
	contentHash?: string;
	createdAt?: number;
}

export interface UpdateRunOutputOptions {
	sizeBytes?: number;
	contentHash?: string;
}

export interface RunOutputRecord extends RunOutput {
	resolvedPath?: string;
}

export interface IRunOutputsRepository {
	getOutput(outputId: RunOutputId): RunOutputRecord | null;
	listOutputs(options?: { runId?: RunId; kind?: string; limit?: number }): RunOutput[];
	createOutput(options: CreateRunOutputOptions): RunOutputRecord;
	updateOutput(outputId: RunOutputId, patch: UpdateRunOutputOptions): RunOutputRecord;
	deleteOutput(outputId: RunOutputId): boolean;
	deleteOutputsForRun(runId: RunId): number;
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
	/** Get session output by session ID and kind (e.g., 'session_log') */
	getOutputByKind(sessionId: SessionId, kind: string): SessionOutputRecord | null;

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

// =============================================================================
// ISpecsRepository Interface
// =============================================================================

import type { SpecDocument, SpecManifest, SpecSection } from '@lherron/shared';
import type {
	AgentRow,
	ClaimRow,
	CreateClaimParams,
	CreateDeliveryParams,
	CreateMessageParams,
	DeliveryRow,
	DeliveryWithMessage,
	InjectParams,
	InjectResult,
	ListDeliveriesOptions,
	ListDirectMessagesOptions,
	ListMessagesOptions,
	MessageRow,
	SessionInboxRow,
} from './agentchat/types.js';

/**
 * Options for creating a new spec.
 */
export interface CreateSpecOptions {
	projectId: ProjectId;
	title: string;
	slug?: string;
	version?: string;
	overview?: string;
	sections?: SpecSection[];
	sessionId?: string;
	createdBy?: string;
}

/**
 * Options for updating an existing spec.
 */
export interface UpdateSpecOptions {
	title?: string;
	version?: string;
	overview?: string;
	sections?: SpecSection[];
	sessionId?: string;
	updatedBy?: string;
}

/**
 * Error thrown when spec revision doesn't match expected value.
 */
export class SpecRevisionConflictError extends Error {
	constructor(
		public readonly currentRev: number,
		public readonly providedRev: number,
	) {
		super(`Spec revision conflict: expected ${providedRev}, found ${currentRev}`);
		this.name = 'SpecRevisionConflictError';
	}
}

/**
 * Error thrown when a spec with the same slug already exists.
 */
export class SpecSlugConflictError extends Error {
	constructor(
		public readonly projectId: ProjectId,
		public readonly slug: string,
	) {
		super(`Spec with slug '${slug}' already exists in project '${projectId}'`);
		this.name = 'SpecSlugConflictError';
	}
}

/**
 * Interface for spec document storage.
 *
 * Specs are structured documents containing sections with items.
 * Supports optimistic concurrency control via revision numbers.
 */
export interface ISpecsRepository {
	// Query
	getSpec(projectId: ProjectId, slug: string): SpecDocument | null;
	listSpecs(projectId: ProjectId): SpecManifest[];

	// Mutations
	createSpec(options: CreateSpecOptions): SpecDocument;
	updateSpec(
		projectId: ProjectId,
		slug: string,
		expectedRev: number,
		patch: UpdateSpecOptions,
	): SpecDocument;
	deleteSpec(projectId: ProjectId, slug: string): boolean;
}

// =============================================================================
// Ralph Repositories (Agentic Spec Loop)
// =============================================================================

/**
 * Error thrown when ralph config revision doesn't match expected value.
 */
export class RalphConfigRevisionConflictError extends Error {
	constructor(
		public readonly projectId: ProjectId,
		public readonly currentRev: number,
		public readonly providedRev: number,
	) {
		super(
			`Ralph config revision conflict for '${projectId}': expected ${providedRev}, found ${currentRev}`,
		);
		this.name = 'RalphConfigRevisionConflictError';
	}
}

export type RalphMode = 'auto' | 'plan' | 'build';
export type RalphRunStatus =
	| 'queued'
	| 'running'
	| 'pausing'
	| 'paused'
	| 'cancelling'
	| 'cancelled'
	| 'completed'
	| 'failed';

export type RalphStepKind = 'plan' | 'build';
export type RalphIterationStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface RalphProjectConfigRecord {
	projectId: ProjectId;
	rev: number;
	config: Record<string, unknown>;
	createdAt: number;
	updatedAt: number;
}

export interface RalphRunRecord {
	rootRunId: string;
	projectId: ProjectId;
	specSlug: string;
	specRev: number;
	mode: RalphMode;
	status: RalphRunStatus;
	requestedBy?: string;
	configSnapshot: Record<string, unknown>;
	state: Record<string, unknown>;
	createdAt: number;
	updatedAt: number;
	completedAt?: number;
}

export interface RalphIterationRecord {
	iterationId: string;
	rootRunId: string;
	iterationIndex: number;
	stepKind: RalphStepKind;
	runId: RunId;
	sessionId?: SessionId;
	roleName?: WorkItemRoleName;
	agentId?: string;
	status: RalphIterationStatus;
	report?: Record<string, unknown>;
	error?: Record<string, unknown>;
	createdAt: number;
	updatedAt: number;
	completedAt?: number;
}

export interface IRalphConfigRepository {
	getConfig(projectId: ProjectId): RalphProjectConfigRecord | null;
	/**
	 * Upsert config.
	 * - If record exists: requires expectedRev to match.
	 * - If record missing: creates with rev=0 (expectedRev ignored).
	 */
	upsertConfig(options: {
		projectId: ProjectId;
		expectedRev?: number;
		config: Record<string, unknown>;
		now?: number;
	}): RalphProjectConfigRecord;
	resetToDefault(options: {
		projectId: ProjectId;
		defaultConfig: Record<string, unknown>;
		now?: number;
	}): RalphProjectConfigRecord;
}

export interface IRalphRunsRepository {
	createRun(options: {
		rootRunId: string;
		projectId: ProjectId;
		specSlug: string;
		specRev: number;
		mode: RalphMode;
		status: RalphRunStatus;
		requestedBy?: string;
		configSnapshot: Record<string, unknown>;
		state: Record<string, unknown>;
		now?: number;
	}): RalphRunRecord;
	getRun(rootRunId: string): RalphRunRecord | null;
	listRuns(options: {
		projectId: ProjectId;
		status?: RalphRunStatus;
		limit?: number;
		offset?: number;
	}): RalphRunRecord[];
	findActiveRunForProject(projectId: ProjectId): RalphRunRecord | null;
	listRunnableRuns(options: { limit?: number }): RalphRunRecord[];
	updateRun(
		rootRunId: string,
		patch: {
			status?: RalphRunStatus;
			state?: Record<string, unknown>;
			updatedAt?: number;
			completedAt?: number | null;
		},
	): RalphRunRecord;
}

export interface IRalphIterationsRepository {
	insertIteration(options: {
		iterationId: string;
		rootRunId: string;
		iterationIndex: number;
		stepKind: RalphStepKind;
		runId: RunId;
		sessionId?: SessionId;
		roleName?: WorkItemRoleName;
		agentId?: string;
		status: RalphIterationStatus;
		now?: number;
	}): RalphIterationRecord;
	getIterationByRunId(runId: RunId): RalphIterationRecord | null;
	listIterations(options: {
		rootRunId: string;
		limit?: number;
		offset?: number;
	}): RalphIterationRecord[];
	updateIteration(
		iterationId: string,
		patch: {
			status?: RalphIterationStatus;
			report?: Record<string, unknown> | null;
			error?: Record<string, unknown> | null;
			updatedAt?: number;
			completedAt?: number | null;
		},
	): RalphIterationRecord;
}

// =============================================================================
// IAgentchatRepository Interface
// =============================================================================

/**
 * Options for upserting an agent.
 */
export interface UpsertAgentOptions {
	id: string;
	channel: string;
	transport: string;
	target: string;
	active?: boolean;
	guardPrefix?: string;
	enterPolicy?: string;
	metadata?: Record<string, unknown>;
}

/**
 * Interface for agentchat storage.
 *
 * The agentchat system enables roster members to communicate via
 * broadcast/DM messages, with optional human participation.
 *
 * See specs/agentchat-cp-integration.md for full specification.
 */
export interface IAgentchatRepository {
	// =========================================================================
	// Agents
	// =========================================================================

	/**
	 * Upsert an agent row.
	 * Creates if not exists, updates if exists.
	 */
	upsertAgent(options: UpsertAgentOptions): AgentRow;

	/**
	 * Get an agent by ID.
	 */
	getAgent(agentId: string): AgentRow | undefined;

	/**
	 * List all agents in a channel.
	 */
	getAgentsByChannel(channel: string): AgentRow[];

	/**
	 * Set agent active status.
	 */
	setAgentActive(channel: string, agentId: string, active: boolean): void;

	// =========================================================================
	// Messages
	// =========================================================================

	/**
	 * Create a new message.
	 * Returns the created message with auto-generated ID.
	 */
	createMessage(params: CreateMessageParams): MessageRow;

	/**
	 * Get a message by ID.
	 */
	getMessage(messageId: number): MessageRow | undefined;

	/**
	 * List messages in a channel.
	 */
	getMessages(channel: string, options?: ListMessagesOptions): MessageRow[];

	/**
	 * List direct messages for an agent (both sent and received).
	 */
	getDirectMessages(agentId: string, options?: ListDirectMessagesOptions): MessageRow[];

	// =========================================================================
	// Deliveries
	// =========================================================================

	/**
	 * Create a delivery record for a message recipient.
	 */
	createDelivery(params: CreateDeliveryParams): DeliveryRow;

	/**
	 * Get pending deliveries (with joined message data).
	 * Optionally filter by recipient agent.
	 */
	getPendingDeliveries(options?: ListDeliveriesOptions): DeliveryWithMessage[];

	/**
	 * Update delivery status using composite key.
	 */
	updateDeliveryStatus(
		messageId: number,
		channel: string,
		toAgent: string,
		status: string,
		error?: string,
	): void;

	/**
	 * Mark a delivery as successfully delivered using composite key.
	 */
	markDelivered(messageId: number, channel: string, toAgent: string): void;

	// =========================================================================
	// Claims
	// =========================================================================

	/**
	 * Create or update a claim on a path.
	 * Returns the created/updated claim.
	 */
	createClaim(params: CreateClaimParams): ClaimRow;

	/**
	 * Get a claim by channel and path.
	 */
	getClaim(channel: string, path: string): ClaimRow | undefined;

	/**
	 * List all claims in a channel.
	 */
	getClaims(channel: string): ClaimRow[];

	/**
	 * Delete a claim.
	 * Returns true if the claim existed and was deleted.
	 */
	deleteClaim(channel: string, path: string): boolean;

	// =========================================================================
	// Session Inbox
	// =========================================================================

	/**
	 * Inject a message into a session inbox.
	 * Uses dedupeKey for idempotent injection.
	 * Returns { created: true } if new entry created, { created: false } if deduped.
	 */
	injectToInbox(params: InjectParams): InjectResult;

	/**
	 * Get unconsumed inbox entries for a session.
	 * Returns entries ordered by creation time (oldest first).
	 */
	getUnconsumedInbox(sessionId: string): SessionInboxRow[];

	/**
	 * Mark inbox entries as consumed.
	 */
	markInboxConsumed(inboxIds: number[]): void;

	/**
	 * Reset failed deliveries for a channel back to pending status.
	 * This allows the delivery loop to retry them.
	 * Returns the number of deliveries reset.
	 */
	resetFailedDeliveries(channel: string): number;
}
