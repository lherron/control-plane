import type { TaskState } from './schemas/wrkq.js';

export type EventId = string;
export type GatewayId = string;
export type ProjectId = string;
export type RunId = string;
export type SessionId = string;
export type WorkItemId = string;
export type WorkItemLockId = string;
export type WorkItemEventId = string;
export type RunOutputId = string;
export type WorkItemRoleName = string;
export type RunKind = string;
export type WorkspaceId = string;

export type WorkItemSourceKind = 'wrkq';
export type WorkItemLockResource = 'wrkq_task_write' | 'repo_write' | 'repo_read' | 'integration';
export type WorkItemLockMode = 'exclusive' | 'shared';

// ============================================================================
// CP Session Runtime Model Types (Phase CP-1a)
// See: specs/agent_spaces_cp_session_model_reference.md
// ============================================================================

/** Provider domain - which LLM provider owns the continuation key */
export type ProviderDomain = 'anthropic' | 'openai' | 'unknown';

/** Opaque continuation key from harness (late-bound after first turn) */
export type HarnessContinuationKey = string;

/** Unique identifier for a harness process instance */
export type HarnessProcessId = string;

/** Ghostty surface UUID (from $GHOSTTY_SURFACE_UUID env) */
export type GhosttySurfaceId = string;

/** Harness frontend variant */
export type HarnessFrontend = 'agent-sdk' | 'claude-code' | 'codex-cli' | 'pi-sdk';

/** Interaction mode for harness execution */
export type InteractionMode = 'interactive' | 'headless' | 'nonInteractive';

/** I/O mode for harness execution */
export type IoMode = 'pty' | 'pipes' | 'inherit';

/** Process lifecycle status */
export type ProcessStatus = 'starting' | 'running' | 'exited' | 'unknown';

/** Execution target - local or remote */
export type ExecTargetRef = { kind: 'local' } | { kind: 'remote'; host: string; user?: string };

/** Tmux pane reference for reattachment */
export interface TmuxPaneRef {
	/** Execution target (local or remote) */
	execTarget: ExecTargetRef;
	/** Tmux pane identifier (e.g., "session:window.pane") */
	paneId: string;
}

/** Harness continuation reference stored on CP session */
export interface HarnessContinuationRef {
	/** Provider domain for this harness */
	provider: ProviderDomain;
	/** Opaque continuation key (absent until first successful turn) */
	continuationKey?: HarnessContinuationKey;
}

/** Active runtime bindings for a session (0..1 each) */
export interface SessionRuntimeBinding {
	/** Currently active harness process ID */
	harnessProcessId?: HarnessProcessId;
	/** Tmux pane for PTY reattachment */
	tmuxPane?: TmuxPaneRef;
	/** Ghostty surface binding (1:1 with session when bound) */
	ghosttySurfaceId?: GhosttySurfaceId;
}

/** In-flight harness process runtime record */
export interface HarnessProcess {
	/** Unique process identifier */
	processId: HarnessProcessId;
	/** Session this process belongs to */
	sessionId: SessionId;
	/** Project this process belongs to */
	projectId: ProjectId;
	/** Provider domain */
	provider: ProviderDomain;
	/** Harness frontend variant */
	frontend: HarnessFrontend;
	/** Continuation key (may be absent initially) */
	continuationKey?: HarnessContinuationKey;
	/** Interaction mode */
	interactionMode: InteractionMode;
	/** I/O mode */
	ioMode: IoMode;
	/** Execution target */
	execTarget: ExecTargetRef;
	/** Native handle (PID for local, opaque for remote) */
	nativeHandle?: string;
	/** Process lifecycle status */
	status: ProcessStatus;
	/** When process was started */
	startedAt: number;
	/** When process exited (if exited) */
	exitedAt?: number;
	/** Exit code (if exited) */
	exitCode?: number;
	/** Tmux pane binding (only if ioMode is 'pty') */
	tmuxPane?: TmuxPaneRef;
	/** Ghostty surface binding (only if ioMode is 'pty' and interactive) */
	ghosttySurfaceId?: GhosttySurfaceId;
	/** Record creation timestamp */
	createdAt: number;
	/** Record update timestamp */
	updatedAt: number;
}

/** Specification for invoking a harness process */
export interface ProcessInvocationSpec {
	/** Provider domain */
	provider: ProviderDomain;
	/** Harness frontend to use */
	frontend: HarnessFrontend;
	/** Command-line arguments */
	argv: string[];
	/** Working directory */
	cwd: string;
	/** Environment variables */
	env: Record<string, string>;
	/** Interaction mode */
	interactionMode: InteractionMode;
	/** I/O mode */
	ioMode: IoMode;
	/** Optional continuation key for resumption */
	continuationKey?: HarnessContinuationKey;
}

export interface Envelope<T extends object = object> {
	v: 1;
	id: EventId;
	ts: number;
	type: string;
	trace?: {
		gatewayId?: GatewayId;
		projectId?: ProjectId;
		runId?: RunId;
		sessionId?: string;
	};
	payload: T;
}

export interface GatewayCapabilities {
	supportsEdits: boolean;
	supportsButtons: boolean;
	supportsReactions: boolean;
	maxMessageChars: number;
}

export interface ConversationRef {
	kind: 'discord' | 'slack' | 'terminal' | 'macos';
	workspaceId?: string;
	channelId?: string;
	threadId?: string;
	userId?: string;
}

export interface AttachmentRef {
	kind: 'url' | 'file';
	url?: string;
	filename?: string;
	contentType?: string;
	sizeBytes?: number;
	sha256?: string;
}

export type UiHandle =
	| { gatewayId: GatewayId; kind: 'message'; id: string; channelId?: string; threadId?: string }
	| { gatewayId: GatewayId; kind: 'thread'; id: string; channelId: string }
	| { gatewayId: GatewayId; kind: 'stream'; id: string };

export interface NormalizedInput {
	gatewayId: GatewayId;
	conversation: ConversationRef;
	projectId: ProjectId;
	ui: UiHandle;
	content: string;
	attachments?: AttachmentRef[];
	env?: Record<string, string>;
	metadata?: Record<string, string>;
	receivedAt: number;
	inputKind?: 'message' | 'command';
	command?: { name: string; args?: string };
}

export interface Persona {
	id: string;
	displayName: string;
	avatarUrl?: string;
}

/**
 * RenderFrame is used for UI state representation in gateways.
 * This is a gateway-side type derived from session events.
 */
export interface RenderFrame {
	runId: RunId;
	projectId: ProjectId;
	phase: 'queued' | 'progress' | 'permission' | 'final' | 'error';
	title?: string;
	blocks: RenderBlock[];
	actions?: RenderAction[];
	statusLine?: string;
	updatedAt: number;
	persona?: Persona;
}

/**
 * RenderBlock represents a UI block in a RenderFrame.
 */
export type RenderBlock =
	| { t: 'markdown'; md: string }
	| { t: 'code'; lang?: string; code: string }
	| { t: 'image'; data: string; mimeType: string; alt?: string }
	| { t: 'media_ref'; url: string; mimeType?: string; filename?: string; alt?: string }
	| { t: 'kv'; items: Array<{ k: string; v: string }> }
	| {
			t: 'progress_list';
			items: Array<{ id: string; text: string; state: 'running' | 'done' | 'fail' }>;
	  }
	| {
			t: 'tool';
			toolName: string;
			summary: string;
			output?: string;
			/** Image attachments from tool result (base64 encoded) */
			images?: Array<{ data: string; mimeType: string }>;
			approved?: boolean;
			approvalSource?: string;
	  };

/**
 * RenderAction represents an interactive action button in a RenderFrame.
 */
export type RenderAction = {
	id: string;
	kind: 'approve' | 'deny' | 'always_allow';
	label: string;
	style?: 'primary' | 'danger';
};

export interface GatewayHello {
	gatewayId: GatewayId;
	kind: 'discord' | 'slack' | 'terminal' | 'macos';
	capabilities: GatewayCapabilities;
	authToken?: string;
}

export interface GatewayAction {
	gatewayId: GatewayId;
	projectId: ProjectId;
	runId?: RunId;
	ui: UiHandle;
	actionId: string;
	actor?: { userId?: string; display?: string };
	at: number;
	payload?: unknown;
}

export interface ControlPlaneHello {
	serverId: string;
	protocolVersion: 2;
	features: { hooksHttp: boolean };
}

export interface ControlPlaneSend {
	gatewayId: GatewayId;
	channelId: string;
	threadId?: string;
	content: string;
}

export interface ControlPlaneDelete {
	ui: UiHandle;
}

export interface ControlPlaneToast {
	ui?: UiHandle;
	projectId?: ProjectId;
	level: 'info' | 'warn' | 'error';
	message: string;
}

export interface ControlPlaneError {
	code: string;
	message: string;
	detail?: unknown;
}

export interface PermissionPolicy {
	/** Tool names to auto-allow. Use "*" to allow all tools by default. */
	alwaysAllowTools?: string[];
}

export interface ProjectCodeCommon {
	codeId: string;
	name: string;
	contentHash: string;
	enabled: boolean;
	priority: number;
	createdAt: number;
	createdBy: string;
	updatedAt: number;
	updatedBy: string;
}

export interface ProjectSkillFrontmatter {
	license?: string;
	compatibility?: string;
	metadata?: Record<string, string>;
	allowedTools?: string[];
}

export interface ProjectSkillResource {
	path: string;
	contentHash: string;
	sizeBytes: number;
	mimeType?: string;
	lastUpdatedAt: number;
}

export interface ProjectSkillCode extends ProjectCodeCommon {
	kind: 'skill';
	description: string;
	markdown: string;
	skillId?: string;
	frontmatter?: ProjectSkillFrontmatter;
	resources?: ProjectSkillResource[];
}

export interface ProjectHookCode extends ProjectCodeCommon {
	kind: 'hook';
	events: string[];
	typescript: string;
	hookId?: string;
}

export interface ProjectToolCode extends ProjectCodeCommon {
	kind: 'tool';
	description: string;
	schema: Record<string, unknown>;
	typescript: string;
	toolId?: string;
}

export type ProjectCode = ProjectSkillCode | ProjectHookCode | ProjectToolCode;

export interface ProjectCodeResult {
	success: boolean;
	codeId: string;
	contentHash: string;
	compiled: boolean;
	materialized?: string;
	error?: string;
}

export type MaterializedCodeKind = 'skill' | 'hook' | 'tool';

export interface MaterializedManifestEntryBase {
	codeId: string;
	kind: MaterializedCodeKind;
	name: string;
	path: string;
	contentHash: string;
	enabled: boolean;
	priority: number;
	lastMaterializedAt: number;
	origin?: 'catalog' | 'inline';
	catalogId?: string;
	spaceLocal?: boolean;
}

export interface MaterializedSkillEntry extends MaterializedManifestEntryBase {
	kind: 'skill';
	description?: string;
}

export interface MaterializedHookEntry extends MaterializedManifestEntryBase {
	kind: 'hook';
	events?: string[];
}

export interface MaterializedToolEntry extends MaterializedManifestEntryBase {
	kind: 'tool';
	description?: string;
	schema?: Record<string, unknown>;
}

export interface HookCatalogMeta {
	hookId: string;
	name: string;
	events: string[];
	contentHash: string;
	createdAt: number;
	updatedAt: number;
}

export interface ToolCatalogMeta {
	toolId: string;
	name: string;
	description: string;
	schema: Record<string, unknown>;
	contentHash: string;
	createdAt: number;
	updatedAt: number;
}

export type MaterializedManifestEntry =
	| MaterializedSkillEntry
	| MaterializedHookEntry
	| MaterializedToolEntry;

export interface ProjectMaterializedManifest {
	version: 1;
	projectId: ProjectId;
	generatedAt: number;
	entries: MaterializedManifestEntry[];
	systemPromptHash?: string;
}

export interface CodeInjectionCommon {
	injectionId: string;
	name: string;
	contentHash: string;
	scope: 'run' | 'session';
	ttl?: number;
	expiresAt?: number;
	reason: string;
	actor: string;
	injectedAt: number;
}

export interface SkillInjection extends CodeInjectionCommon {
	kind: 'skill';
	description: string;
	markdown: string;
}

export interface HookInjection extends CodeInjectionCommon {
	kind: 'hook';
	events: string[];
	typescript: string;
}

export interface ToolInjection extends CodeInjectionCommon {
	kind: 'tool';
	description: string;
	schema: Record<string, unknown>;
	typescript: string;
}

export type CodeInjection = SkillInjection | HookInjection | ToolInjection;

export interface InjectionResult {
	success: boolean;
	injectionId: string;
	contentHash: string;
	compiled: boolean;
	materialized?: string;
	error?: string;
	expiresAt?: number;
}

// Session backend configuration types
// ASP handles all real agent backends (agent-sdk, pi, etc.) - CP just routes to ASP
export type SessionBackendKind = 'asp' | 'mock' | 'playback';

/**
 * Harness identifiers for ASP backend. These map to ASP's internal harness implementations.
 * Common values: 'agent-sdk', 'pi-sdk'
 */
export type AspHarnessId = string;

export type SessionBackendConfig =
	| {
			kind: 'asp';
			/** Harness to use (e.g., 'agent-sdk', 'pi-sdk'). Required for ASP. */
			harness: AspHarnessId;
			/** Model identifier (e.g., 'opus', 'sonnet', 'haiku'). */
			model?: string;
			/** ASP target name from asp-targets.toml (e.g., 'dev', 'production'). */
			aspTarget: string;
	  }
	| { kind: 'mock' }
	| {
			kind: 'playback';
			recordingId: string;
			/** Playback speed multiplier (e.g. 4 = 4x faster than real time). */
			speed?: number;
			/** Max delay between events after scaling (compress long idle gaps). */
			maxDelayMs?: number;
			loop?: boolean;
	  };

/**
 * Project configuration.
 *
 * Projects own:
 * - rootDir: working directory for sessions
 * - sessionBackend: default backend configuration (includes aspTarget)
 * - persona: single project persona
 */
export interface ProjectConfig {
	projectId: ProjectId;
	rootDir: string;
	createdAt: number;
	permissionPolicy?: PermissionPolicy;
	sessionBackend?: SessionBackendConfig;
	/** Single persona for the project. */
	persona?: Persona;
	/** Whether this workspace is enabled for wrkq operations (default: true) */
	wrkqEnabled?: boolean;
	/** Display name for wrkq UI (defaults to projectId if not set) */
	wrkqDisplayName?: string;
}

/**
 * Binding links a gateway conversation to a project.
 *
 * Bindings are simple routing rules - they just point to a projectId.
 * All session configuration (rootDir, sessionBackend) lives on the Project.
 */
export interface Binding {
	bindingId: string;
	gatewayId: GatewayId;
	conversation: ConversationRef;
	/** Project this binding routes to. Required. */
	projectId: ProjectId;
	/**
	 * Session backend configuration. Overrides project-level defaults.
	 * Useful for per-channel backend overrides.
	 */
	sessionBackend?: SessionBackendConfig;
	/** Optional sessionId for threaded sessions. When present, binds conversation to specific session. */
	sessionId?: SessionId;
	/** Controls rendering verbosity. When false, only the final assistant response text is shown.
	 *  Default (undefined/true): show tool calls, streaming progress, status lines. */
	verbose?: boolean;
	/** Optional agentchat target agent ID for Discord mirroring. */
	agentId?: string;
	createdAt: number;
}

export interface BindingUpsert {
	binding: Binding;
}

export interface BindingsSnapshot {
	bindings: Binding[];
}

// ============================================================================
// Session Types (Threaded Sessions)
// ============================================================================

/** Session status values */
export type SessionRecordStatus = 'active' | 'archived';

/** Reference to backend-specific session information */
export interface SessionBackendRef {
	/** Backend's own session ID (e.g., Claude --resume ID, SDK session ID) */
	sessionId?: string;
	/** Path to session state file (e.g., pi JSONL path) */
	sessionPath?: string;
	/** Backend-specific configuration for this session */
	config?: Record<string, unknown>;
}

export type SessionSource =
	| {
			kind: 'claude-code';
			interactive: boolean;
	  }
	| {
			kind: 'batch';
			interactive?: false;
			batchKind?: 'system' | 'cron_run';
			cronJobId?: string;
			runAtMs?: number;
	  };

/** Gateway-specific metadata for a session */
export interface SessionGatewayMeta {
	discord?: {
		channelId?: string;
		threadId?: string;
	};
}

/** Canonical session record owned by Control Plane */
export interface SessionRecord {
	/** CP-canonical session UUID */
	sessionId: SessionId;
	/** Project this session belongs to */
	projectId: ProjectId;
	/** Session status */
	status: SessionRecordStatus;
	/** Creation timestamp */
	createdAt: number;
	/** Last activity timestamp */
	lastActivityAt: number;
	/** Optional human-readable name (e.g., "Auth module", "Database layer") */
	name?: string;
	/** Optional description */
	description?: string;
	/** Backend kind for this session */
	backendKind: SessionBackendKind;
	/** Backend-specific reference info (session IDs, paths) */
	backend?: SessionBackendRef;
	/** Source metadata for the session */
	source?: SessionSource;
	/** Gateway-specific metadata */
	gatewayMeta?: SessionGatewayMeta;
	/** WorkItem this session is associated with (for multi-agent coordination) */
	workItemId?: WorkItemId;
	/** Role this session is bound to (e.g., 'implementer', 'reviewer') */
	roleName?: WorkItemRoleName;
	/**
	 * Harness continuation reference - provider domain and optional continuation key.
	 * The continuation key is late-bound (absent until first successful turn).
	 */
	harness: HarnessContinuationRef;
	/**
	 * Active runtime bindings for this session.
	 * Each binding type is 0..1 within a session.
	 */
	active?: SessionRuntimeBinding;
	/**
	 * Timestamp of last runtime binding update.
	 * Updated when active bindings change.
	 */
	runtimeUpdatedAt?: number;
}

/** Sessions index schema for persistence */
export interface SessionsIndex {
	v: 1;
	sessions: SessionRecord[];
}

export type RunStatus =
	| 'queued'
	| 'injecting'
	| 'running'
	| 'awaiting_permission'
	| 'completed'
	| 'failed'
	| 'cancelled'
	| 'launched';

export type RunCompletionAuthority = 'hook' | 'session_event';

export interface ToolHistoryEntry {
	toolUseId?: string;
	toolName: string;
	summary: string;
	input?: string;
	output?: string;
	status?: 'running' | 'completed' | 'failed';
	startedAt?: number;
	completedAt?: number;
	approved?: boolean;
	approvalSource?: string;
	truncated?: {
		input?: boolean;
		output?: boolean;
	};
}

export interface Run {
	runId: RunId;
	projectId: ProjectId;
	/** Session this run belongs to (for threaded sessions) */
	sessionId?: SessionId;
	/** Which event source is allowed to terminally complete this run */
	completionAuthority?: RunCompletionAuthority;
	workItemId?: WorkItemId;
	kind?: RunKind;
	roleName?: WorkItemRoleName;
	agentId?: string;
	parentRunId?: RunId;
	workspaceId?: WorkspaceId;
	requiredLocks?: WorkItemLockRequest[];
	lastHeartbeatAt?: number;
	createdAt: number;
	completedAt?: number;
	input: NormalizedInput;
	ui: UiHandle;
	status: RunStatus;
	lastHookAt?: number;
	progress?: {
		toolUseId?: string;
		lastMessage?: string;
	};
	toolHistory?: ToolHistoryEntry[];
	finalOutput?: string;
	finalOutputTruncated?: boolean;
	error?: {
		code: string;
		message: string;
	};
}

export interface RunDetail {
	runId: RunId;
	projectId: ProjectId;
	sessionId?: SessionId;
	/** Optional link to the harness process that executed this run */
	harnessProcessId?: HarnessProcessId;
	workItemId?: WorkItemId;
	kind?: RunKind;
	roleName?: WorkItemRoleName;
	agentId?: string;
	parentRunId?: RunId;
	workspaceId?: WorkspaceId;
	requiredLocks?: WorkItemLockRequest[];
	lastHeartbeatAt?: number;
	status: RunStatus;
	createdAt: number;
	completedAt?: number;
	input: {
		content: string;
		truncated?: boolean;
		attachments?: Array<{ kind: 'url' | 'file'; filename?: string }>;
	};
	progress?: {
		toolUseId?: string;
		lastMessage?: string;
	};
	toolHistory?: ToolHistoryEntry[];
	response?: {
		content: string;
		truncated?: boolean;
	};
	error?: {
		code: string;
		message: string;
	};
}

// ============================================================================
// Cron + Heartbeat Types
// ============================================================================

export type CronWakeMode = 'now' | 'next-heartbeat';
export type CronSessionTarget = 'main' | 'isolated';

export type CronSchedule =
	| { kind: 'every'; every: string; anchorMs?: number }
	| { kind: 'cron'; expr: string; timezone?: string; staggerMs?: number }
	| { kind: 'at'; at: string };

export type CronPayload =
	| { kind: 'systemEvent'; text: string }
	| {
			kind: 'agentTurn';
			message: string;
			model?: string;
			harness?: string;
			timeoutSeconds?: number;
	  };

export type DeliveryTarget =
	| { kind: 'none' }
	| { kind: 'last' }
	| { kind: 'binding'; bindingId: string }
	| { kind: 'conversation'; gatewayId: GatewayId; conversation: ConversationRef };

export type CronDelivery =
	| { mode: 'none' }
	| { mode: 'announce'; target: DeliveryTarget; bestEffort?: boolean }
	| { mode: 'webhook'; to: string; token?: string; bestEffort?: boolean };

export type CronJobState = {
	nextRunAtMs?: number;
	runningAtMs?: number;
	lastRunAtMs?: number;
	lastDurationMs?: number;
	lastStatus?: 'ok' | 'error' | 'skipped';
	lastError?: string;
	lastSummary?: string;
	scheduleErrorCount?: number;
	scheduleError?: string;
	consecutiveErrors?: number;
	lastRunSessionId?: SessionId;
	lastRunId?: RunId;
};

export type CronJob = {
	jobId: string;
	projectId: ProjectId;
	name: string;
	enabled: boolean;
	createdAt: number;
	updatedAt: number;
	sessionTarget: CronSessionTarget;
	sessionId?: SessionId;
	wakeMode: CronWakeMode;
	deleteAfterRun?: boolean;
	schedule: CronSchedule;
	payload: CronPayload;
	delivery?: CronDelivery;
	state: CronJobState;
};

export type SystemEventKind = 'cron' | 'exec' | 'manual' | 'heartbeat-noise';

export type SystemEvent = {
	id: string;
	projectId: ProjectId;
	sessionId: SessionId;
	kind: SystemEventKind;
	contextKey?: string;
	text: string;
	createdAt: number;
	claimedBy?: string;
	claimedAt?: number;
};

export type HeartbeatActiveHours = {
	timezone: string;
	start: string;
	end: string;
};

export type HeartbeatConfig = {
	projectId: ProjectId;
	enabled: boolean;
	sessionId?: SessionId;
	every?: string;
	prompt?: string;
	ackMaxChars?: number;
	activeHours?: HeartbeatActiveHours;
	target?: DeliveryTarget;
	model?: string;
	harness?: string;
};

export interface WorkItemSourceRef {
	dbPath: string;
	taskUuid: string;
	taskId?: string;
	path?: string;
}

export type WorkItemPolicy = Record<string, unknown>;
export type WorkItemBlackboard = Record<string, unknown>;

export interface WorkItemLockRequest {
	resource: WorkItemLockResource;
	mode: WorkItemLockMode;
}

export interface WorkItem {
	workItemId: WorkItemId;
	projectId: ProjectId;
	sourceKind: WorkItemSourceKind;
	sourceRef: WorkItemSourceRef;
	taskStateCache?: TaskState;
	taskEtagCache?: number;
	taskUpdatedAtMsCache?: number;
	policy: WorkItemPolicy;
	blackboard?: WorkItemBlackboard;
	roster?: WorkItemRosterV1;
	coordinatorRunId?: RunId;
	createdAt: number;
	updatedAt: number;
	lastActivityAt?: number;
	archivedAt?: number;
}

export type ActorRef =
	| { kind: 'system'; name: string }
	| { kind: 'agent'; memberId: string }
	| { kind: 'human'; actorSlug?: string; userId?: string };

export type RosterMemberState = 'active' | 'paused' | 'retired';

export interface WorkItemRosterMemberSession {
	activeSessionId: SessionId | null;
	priorSessionIds?: SessionId[];
}

export interface WorkItemRosterMember {
	memberId: string;
	roleName: WorkItemRoleName;
	persona: string;
	agentTarget: string;
	model?: string;
	backendKind?: SessionBackendKind;
	harness?: string;
	session: WorkItemRosterMemberSession;
	state: RosterMemberState;
	createdAt: number;
	createdBy: ActorRef;
	updatedAt?: number;
	updatedBy?: ActorRef;
}

export interface WorkItemRosterV1 {
	v: 1;
	rev: number;
	coordinatorMemberId: string | null;
	members: WorkItemRosterMember[];
	createdAt: number;
	updatedAt: number;
}

export interface WorkItemRoleBinding {
	workItemId: WorkItemId;
	roleName: WorkItemRoleName;
	enabled: boolean;
	maxParallel?: number;
	roleOverrides?: Record<string, unknown>;
	createdAt: number;
	updatedAt: number;
}

export interface RoleAgentConfig {
	/** ASP target name from asp-targets.toml */
	aspTarget?: string;
	/** Model override (independent of aspTarget) */
	model?: string;
	/** Session backend override */
	backendKind?: SessionBackendKind;
}

export interface RoleDefinition {
	roleName: WorkItemRoleName;
	description?: string;
	allowedRunKinds: RunKind[];
	lockRequirements?: WorkItemLockRequest[];
	capabilities?: {
		repoAccess?: 'none' | 'read' | 'write';
		wrkqMutations?: 'none' | 'comment_only' | 'labels' | 'state_transitions' | 'full';
		canSpawnRoles?: boolean;
	};
	allowedWrkqTransitions?: Array<{ from: TaskState; to: TaskState }>;
	maxParallelPerWorkItem?: number;
	agentConfig?: RoleAgentConfig;
}

export interface WorkItemLock {
	lockId: WorkItemLockId;
	workItemId: WorkItemId;
	resource: WorkItemLockResource;
	mode: WorkItemLockMode;
	holderRunId?: RunId;
	holderSessionId?: SessionId;
	acquiredAt: number;
	expiresAt: number;
	releasedAt?: number;
	meta?: Record<string, unknown>;
}

export interface WorkItemEvent {
	eventId: WorkItemEventId;
	workItemId: WorkItemId;
	runId?: RunId;
	type: string;
	payload?: Record<string, unknown>;
	createdAt: number;
}

export interface RunOutput {
	outputId: RunOutputId;
	runId: RunId;
	kind: string;
	storageRootKind: string;
	relativePath: string;
	sizeBytes?: number;
	contentHash?: string;
	createdAt: number;
}

export interface WorkItemStatus {
	phase: {
		primary?: string;
		secondary?: string[];
		activeKinds: string[];
	};
	alerts: {
		needsAttention: boolean;
		stalled: boolean;
		lockConflict: boolean;
	};
}

export interface SessionStatus {
	projectId: ProjectId;
	/** Session ID when operating in multi-session mode */
	sessionId?: SessionId;
	healthy: boolean;
	backendKind: SessionBackendKind;
	pid?: number;
	lastSeenAt?: number;
	/** Harness runtime summary */
	harness?: {
		/** Provider domain */
		provider: ProviderDomain;
		/** Whether a continuation key is present (not the key itself) */
		continuationKeyPresent: boolean;
	};
	/** Active runtime bindings */
	active?: SessionRuntimeBinding;
}

export interface SessionBackend {
	/**
	 * Ensure the backend is started for a project.
	 * When session is provided, prepares backend for that specific session.
	 */
	ensureStarted(project: ProjectConfig, session?: SessionRecord): Promise<void>;
	/**
	 * Restart the backend. When sessionId is provided, restarts only that session.
	 */
	restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void>;
	/**
	 * Get session status. When sessionId is provided, returns status for that session.
	 */
	status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus>;
	/**
	 * Send user prompt to the backend.
	 * When sessionId is provided, routes to that specific session.
	 */
	sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: {
			attachments?: AttachmentRef[];
			env?: Record<string, string>;
			runId?: RunId;
			sessionId?: SessionId;
			/** Work item context for multi-agent coordination */
			workItemId?: WorkItemId;
			/** Run kind (e.g., triage, implement, review) */
			kind?: RunKind;
			/** Role executing this run (e.g., triager, implementer) */
			role?: WorkItemRoleName;
			/** Model override resolved at send time */
			model?: string;
			/** Backend override resolved at send time */
			backendKind?: SessionBackendKind;
			/** ASP target override for this turn */
			aspTargetName?: string;
			/** Harness override for this turn (e.g., 'codex', 'agent-sdk') */
			harness?: string;
			/** Trace ID for distributed tracing */
			traceId?: string;
		},
	): Promise<void>;
	/**
	 * Whether this backend supports in-flight user input for an active run.
	 */
	supportsInFlightInput?(projectId: ProjectId, sessionId?: SessionId): Promise<boolean> | boolean;
	/**
	 * Send user input to an already-active run in the same session.
	 */
	sendInFlightInput?(
		projectId: ProjectId,
		text: string,
		opts?: {
			sessionId?: SessionId;
			runId?: RunId;
			deliveryMode?: 'in_flight_queue' | 'interrupt';
			attachments?: AttachmentRef[];
			env?: Record<string, string>;
		},
	): Promise<void>;
	/**
	 * Interrupt the currently active in-flight turn in a session.
	 */
	interruptInFlight?(
		projectId: ProjectId,
		opts?: {
			sessionId?: SessionId;
			runId?: RunId;
			reason?: string;
		},
	): Promise<void>;
}

export interface HookIngressMeta {
	hookRunId: string;
	pid: number;
	ts: number;
	host?: string;
}

export interface HookIngressBody {
	hook: unknown;
	meta: HookIngressMeta;
}

export type HookPermissionDecision = 'allow' | 'deny';

export interface HookPermissionResponse {
	decision: HookPermissionDecision;
	updatedInput?: unknown;
	message?: string;
	interrupt?: boolean;
}

export interface OobRequest {
	id: string;
	projectId: ProjectId;
	runId?: RunId;
	source: { kind: 'gateway' | 'hook' | 'cp'; ref?: string };
	kind: 'expand' | 'restart_session' | 'status' | 'summarize' | string;
	payload?: unknown;
	replyTo?: UiHandle;
	createdAt: number;
}

export interface OobOutcome {
	id: string;
	ok: boolean;
	message?: string;
	transformedPrompt?: string;
	sideEffects?: SideEffect[];
}

export type SideEffect =
	| { t: 'session.restart'; projectId: ProjectId; reason?: string }
	| { t: 'run.cancel'; projectId: ProjectId; runId: RunId; reason?: string };

export type LedgerEvent =
	| {
			t: number;
			k: 'gateway.input';
			projectId: ProjectId;
			runId: RunId;
			gatewayId: GatewayId;
			ui: string;
	  }
	| { t: number; k: 'run.state'; projectId: ProjectId; runId: RunId; from: string; to: string }
	| {
			t: number;
			k: 'hook.event';
			projectId: ProjectId;
			runId?: RunId;
			hook: string;
			toolUseId?: string;
			cpRunId?: string;
			cpTerminalId?: string;
	  }
	| { t: number; k: 'perm.request'; projectId: ProjectId; runId: RunId; toolUseId?: string }
	| {
			t: number;
			k: 'perm.decision';
			projectId: ProjectId;
			runId: RunId;
			decision: 'allow' | 'deny';
	  }
	| { t: number; k: 'oob'; projectId: ProjectId; id: string; kind: string; ok: boolean }
	| {
			t: number;
			k: 'session';
			projectId: ProjectId;
			op: 'start' | 'restart' | 'status';
			ok: boolean;
			reason?: string;
	  }
	| {
			t: number;
			k: 'project.code';
			projectId: ProjectId;
			action: 'create' | 'update' | 'delete' | 'enable' | 'disable';
			codeId: string;
	  };
