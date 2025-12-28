export type EventId = string;
export type GatewayId = string;
export type ProjectId = string;
export type RunId = string;
export type SessionId = string;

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
	metadata?: Record<string, string>;
	receivedAt: number;
	inputKind?: 'message' | 'command';
	command?: { name: string; args?: string };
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
	runId: RunId;
	ui: UiHandle;
	actionId: string;
	actor?: { userId?: string; display?: string };
	at: number;
	payload?: unknown;
}

export interface ControlPlaneHello {
	serverId: string;
	protocolVersion: 2;
	features: { hooksHttp: boolean; sidecar: boolean };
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
export type SessionBackendKind = 'agent-sdk' | 'mock' | 'playback' | 'pi';

export type SessionBackendConfig =
	| {
			kind: 'agent-sdk';
			model?: 'haiku' | 'sonnet' | 'opus' | 'inherit';
			allowedTools?: string[];
			cwdMode?: 'space_root' | 'rex_state_dir';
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
	  }
	| {
			kind: 'pi';
			/** Model to use (e.g. 'claude-sonnet-4-20250514'). Uses pi's default if not specified. */
			model?: string;
			/** Provider to use (e.g. 'anthropic', 'openai'). Uses pi's default if not specified. */
			provider?: string;
			/** Thinking level for reasoning models ('none' | 'low' | 'medium' | 'high'). */
			thinkingLevel?: 'none' | 'low' | 'medium' | 'high';
			/** Additional tools to enable beyond the defaults. */
			additionalTools?: string[];
			/** Whether to persist pi sessions to disk. Default true. */
			persistSessions?: boolean;
			/** Optional system prompt to append to pi's base prompt. */
			systemPrompt?: string;
			/** Where to load project code from. Default: injected. */
			codeSource?: 'injected' | 'materialized';
			/** Materialized directory for project code (when codeSource=materialized). */
			materializedDir?: string;
			/** Working directory selection when codeSource=materialized. Default: project. */
			materializedCwd?: 'project' | 'materialized';
	  };

/**
 * Legacy project configuration with embedded code.
 *
 * @deprecated For new implementations, use @lherron/agent-spaces SpaceStore
 * with Binding.spaces for composable spaces instead of embedded code.
 *
 * The embedded code model (ProjectConfig.code) will be removed in a future version.
 * New bindings should use `spaces: string[]` to reference spaces from the catalog.
 */
export interface ProjectConfig {
	projectId: ProjectId;
	rootDir: string;
	createdAt: number;
	permissionPolicy?: PermissionPolicy;
	sessionBackend?: SessionBackendConfig;
	/** Legacy: tmux session name for pi backend */
	tmuxSession?: string;
	/**
	 * @deprecated Use @lherron/agent-spaces catalog/spaces instead.
	 * Embedded code will be removed in a future version.
	 */
	code: {
		skills: ProjectSkillCode[];
		hooks: ProjectHookCode[];
		tools: ProjectToolCode[];
	};
}

export interface Binding {
	bindingId: string;
	gatewayId: GatewayId;
	conversation: ConversationRef;
	/**
	 * Legacy: Single project reference.
	 * @deprecated Use `spaces` array for composable spaces.
	 */
	projectId?: ProjectId;
	/**
	 * Legacy field name for projectId.
	 * @deprecated Use `projectId` instead.
	 */
	spaceId?: ProjectId;
	/**
	 * Composable space names. When multiple spaces are specified, they are
	 * merged at runtime with later spaces taking precedence for conflicts.
	 * Example: ["coding", "dnd", "imagegen"]
	 */
	spaces?: string[];
	/**
	 * Working directory for sessions. Required when using `spaces`.
	 * For legacy `projectId` bindings, derived from ProjectConfig.rootDir.
	 */
	rootDir?: string;
	/**
	 * Session backend configuration. Overrides project-level defaults.
	 */
	sessionBackend?: SessionBackendConfig;
	/** Optional sessionId for threaded sessions. When present, binds conversation to specific session. */
	sessionId?: SessionId;
	createdAt: number;
}

/**
 * Helper to get the effective projectId from a Binding.
 * For legacy bindings, returns projectId directly.
 * For spaces bindings, returns the first space in the array.
 */
export function getEffectiveProjectId(binding: Binding): ProjectId | undefined {
	if (binding.projectId) return binding.projectId;
	// Backward compat: check for legacy spaceId field
	if (binding.spaceId) return binding.spaceId;
	if (binding.spaces && binding.spaces.length > 0) return binding.spaces[0];
	return undefined;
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
}

export interface SessionSource {
	kind: 'claude-code';
	interactive: boolean;
}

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
	/** Optional human-readable name */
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
	| 'cancelled';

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

export interface SessionStatus {
	projectId: ProjectId;
	/** Session ID when operating in multi-session mode */
	sessionId?: SessionId;
	healthy: boolean;
	backendKind: SessionBackendKind;
	pid?: number;
	sdkSessionId?: string;
	lastSeenAt?: number;
	claudeSessionId?: string;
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
		opts?: { attachments?: AttachmentRef[]; runId?: RunId; sessionId?: SessionId },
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
