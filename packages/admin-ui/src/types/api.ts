// Core API types matching the control plane schema

export interface ProjectConfig {
	projectId: string;
	rootDir: string;
	createdAt: string | number;
	sessionBackend?: SessionBackendConfig;
	permissionPolicy?: PermissionPolicy;
	/**
	 * Composable space names. When multiple spaces are specified, they are
	 * merged at runtime with later spaces taking precedence for conflicts.
	 */
	agentSpaces?: string[];
	aspTarget?: {
		targetName: string;
	};
	code?: ProjectCodeRegistry;
}

export type SessionBackendKind = 'asp' | 'mock' | 'playback';

export type SessionBackendConfig =
	| {
			kind: 'asp';
			harness: string;
			model?: string;
	  }
	| {
			kind: 'mock';
	  }
	| {
			kind: 'playback';
			recordingId: string;
			speed?: number;
			maxDelayMs?: number;
			loop?: boolean;
	  };

export interface PermissionPolicy {
	alwaysAllowTools?: string[];
}

/**
 * Binding links a gateway conversation to a project.
 *
 * Bindings are simple routing rules - they just point to a projectId.
 * All session configuration (agentSpaces, rootDir, sessionBackend) lives on the Project.
 */
export interface Binding {
	bindingId: string;
	gatewayId: string;
	conversation: ConversationRef;
	/** Project this binding routes to. Required. */
	projectId: string;
	/** Session backend configuration. Overrides project-level defaults. */
	sessionBackend?: SessionBackendConfig;
	/** Optional sessionId for threaded sessions. */
	sessionId?: string;
	createdAt: string | number;
}

export interface ConversationRef {
	kind: 'discord' | 'terminal' | 'web';
	workspaceId?: string;
	channelId?: string;
	threadId?: string;
	userId?: string;
}

/** Provider domain - which LLM provider owns the continuation key */
export type ProviderDomain = 'anthropic' | 'openai' | 'unknown';

/** Harness continuation reference stored on CP session */
export interface HarnessContinuationRef {
	provider: ProviderDomain;
	continuationKey?: string;
}

/** Active runtime bindings for a session */
export interface SessionRuntimeBinding {
	harnessProcessId?: string;
	tmuxPane?: {
		execTarget: { kind: 'local' } | { kind: 'remote'; host: string; user?: string };
		paneId: string;
	};
	ghosttySurfaceId?: string;
}

export interface SessionRecord {
	sessionId: string;
	projectId: string;
	status: SessionStatus;
	createdAt: string | number;
	lastActivityAt: string | number;
	name?: string;
	description?: string;
	backendKind: SessionBackendKind;
	backend?: SessionBackendRef;
	gatewayMeta?: GatewayMeta;
	runCount?: number;
	/** Harness continuation reference - provider domain and optional continuation key */
	harness: HarnessContinuationRef;
	/** Active runtime bindings */
	active?: SessionRuntimeBinding;
	/** Timestamp of last runtime binding update */
	runtimeUpdatedAt?: number;
}

export type SessionStatus = 'active' | 'idle' | 'archived' | 'error';

export interface SessionBackendRef {
	sessionId?: string;
	sessionPath?: string;
	config?: Record<string, unknown>;
}

export interface HarnessCapabilities {
	harnesses: Array<{
		id: string;
		models: string[];
	}>;
}

export interface GatewayMeta {
	gatewayId: string;
	gatewayKind: 'discord' | 'terminal';
	channelName?: string;
	threadName?: string;
}

export interface Run {
	runId: string;
	projectId: string;
	sessionId?: string;
	status: RunStatus;
	createdAt: string | number;
	completedAt?: string | number;
	inputPreview?: string;
	ui: RunUI;
	progress?: RunProgress;
	toolHistory?: ToolCall[];
}

export type RunStatus =
	| 'queued'
	| 'injecting'
	| 'running'
	| 'awaiting_permission'
	| 'completed'
	| 'failed'
	| 'cancelled';

export interface RunUI {
	title?: string;
	summary?: string;
}

export interface RunProgress {
	current: number;
	total: number;
	message?: string;
}

export interface ToolCall {
	toolUseId?: string;
	toolName: string;
	summary: string;
	input?: string;
	output?: string;
	status?: 'running' | 'completed' | 'failed';
	startedAt?: string | number;
	completedAt?: string | number;
	approved?: boolean;
	approvalSource?: string;
	truncated?: {
		input?: boolean;
		output?: boolean;
	};
}

export interface Gateway {
	gatewayId: string;
	kind: 'discord' | 'terminal';
	capabilities: string[];
	lastSeen: string;
	status: 'online' | 'offline' | 'degraded';
}

export interface ServerStatus {
	serverTime: string;
	uptime?: number;
	stateDir: string;
	version?: string;
}

// Dashboard aggregates
export interface DashboardMetrics {
	totalProjects: number;
	activeSessions: number;
	queuedRuns: number;
	runningRuns: number;
	onlineGateways: number;
	totalBindings: number;
}

export interface ActivityItem {
	id: string;
	type: 'run_started' | 'run_completed' | 'run_failed' | 'session_created' | 'binding_created';
	timestamp: string;
	projectId: string;
	description: string;
	metadata?: Record<string, unknown>;
}

// Session Events for SSE stream
export type SessionEventType =
	| 'message'
	| 'tool_use'
	| 'tool_result'
	| 'thinking'
	| 'error'
	| 'status_change'
	| 'run_start'
	| 'run_end';

export interface SessionEvent {
	eventId: string;
	sessionId: string;
	type: SessionEventType;
	timestamp: string | number;
	data: SessionEventData;
}

export type SessionEventData =
	| { type: 'message'; role: 'user' | 'assistant'; content: string }
	| { type: 'tool_use'; toolName: string; input: Record<string, unknown> }
	| { type: 'tool_result'; toolName: string; output: unknown; isError?: boolean }
	| { type: 'thinking'; content: string }
	| { type: 'error'; message: string; code?: string }
	| { type: 'status_change'; from: SessionStatus; to: SessionStatus }
	| { type: 'run_start'; runId: string; title?: string }
	| { type: 'run_end'; runId: string; status: RunStatus };

// Extended session detail with runs
export interface SessionDetail extends SessionRecord {
	runs: Run[];
	eventCount: number;
}

export interface RunDetail {
	runId: string;
	projectId: string;
	sessionId?: string;
	status: RunStatus;
	createdAt: string | number;
	completedAt?: string | number;
	input: {
		content: string;
		truncated?: boolean;
		attachments?: Array<{ kind: 'url' | 'file'; filename?: string }>;
	};
	progress?: {
		toolUseId?: string;
		lastMessage?: string;
	};
	toolHistory?: ToolCall[];
	response?: {
		content: string;
		truncated?: boolean;
	};
	error?: {
		code: string;
		message: string;
	};
}

// Extended project detail with related data
export interface ProjectDetail extends ProjectConfig {
	sessions: SessionRecord[];
	bindings: Binding[];
	stats: {
		totalSessions: number;
		activeSessions: number;
		totalBindings: number;
		lastActivity?: string;
	};
}

// =============================================================================
// Project Roster + Ask
// =============================================================================

export type RosterMemberModel = 'haiku' | 'sonnet' | 'opus' | 'opus-4-5';

export type RosterMemberBackendKind = 'asp' | 'mock' | 'playback';

export type RosterMemberState = 'active' | 'paused' | 'retired';

export type RosterMemberActor =
	| { kind: 'system'; name: string }
	| { kind: 'agent'; memberId: string }
	| { kind: 'human'; actorSlug?: string; userId?: string };

export interface ProjectRosterMemberSession {
	activeSessionId: string | null;
	priorSessionIds?: string[];
}

export interface ProjectRosterMember {
	memberId: string;
	roleName: string;
	persona: string;
	agentTarget: string;
	model?: RosterMemberModel;
	backendKind?: RosterMemberBackendKind;
	session: ProjectRosterMemberSession;
	state: RosterMemberState;
	createdAt: number;
	createdBy: RosterMemberActor;
	updatedAt?: number;
	updatedBy?: RosterMemberActor;
}

export interface ProjectRoster {
	v: 1;
	rev: number;
	coordinatorMemberId: null;
	members: ProjectRosterMember[];
	createdAt: number;
	updatedAt: number;
}

export interface ProjectRosterView {
	members: Array<{
		memberId: string;
		roleName: string;
		persona: string;
		agentTarget: string;
		state: RosterMemberState;
		session: {
			activeSessionId: string | null;
			sessionStatus: string;
			lastActivityAt?: number;
		};
		run: {
			activeRunId?: string;
			activeRunStatus?: string;
			lastCompletedRunId?: string;
			lastOutcome?: string;
			awaitingPermission: boolean;
		};
	}>;
}

export interface ProjectRosterResponse {
	roster: ProjectRoster | null;
	view: ProjectRosterView;
}

export interface ProjectRosterUpsertResponse {
	created: boolean;
	roster: ProjectRoster;
	member: ProjectRosterMember;
}

export interface ProjectRosterSessionClearResponse {
	roleName: string;
	memberId: string;
	cleared: boolean;
	previousSessionId: string | null;
	roster: ProjectRoster;
}

export type ProjectRosterSessionPolicy = 'new' | 'resume-or-new';

export interface ProjectRosterRoleUpsertRequest {
	persona?: string;
	agentTarget?: string;
	model?: RosterMemberModel;
	backendKind?: RosterMemberBackendKind;
	state?: RosterMemberState;
}

export interface ProjectRosterRoleEnsureRequest {
	persona?: string;
	agentTarget?: string;
	model?: RosterMemberModel;
	backendKind?: RosterMemberBackendKind;
}

export interface ProjectRosterRunAttachment {
	kind: 'url' | 'file';
	url?: string;
	filename?: string;
	contentType?: string;
	sizeBytes?: number;
	sha256?: string;
}

export interface ProjectRosterTurnRequest {
	kind?: string;
	prompt: string;
	parentRunId?: string;
	workspaceId?: string;
	session?: {
		policy?: ProjectRosterSessionPolicy;
	};
	metadata?: Record<string, string>;
	attachments?: ProjectRosterRunAttachment[];
	env?: Record<string, string>;
}

export interface ProjectAskRequest {
	prompt: string;
	roleName?: string;
	kind?: string;
	session?: {
		policy?: ProjectRosterSessionPolicy;
	};
	ensureRole?: ProjectRosterRoleEnsureRequest;
	attachments?: ProjectRosterRunAttachment[];
	metadata?: Record<string, string>;
	env?: Record<string, string>;
}

export interface ProjectRosterTurnResponse {
	runId: string;
	sessionId: string;
	status: RunStatus;
	projectId: string;
	roleName: string;
	memberId: string;
	kind: string;
	workspaceId: string;
}

// =============================================================================
// Project Code + Catalog Types
// =============================================================================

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

export interface ProjectCodeRegistry {
	skills: ProjectSkillCode[];
	hooks: ProjectHookCode[];
	tools: ProjectToolCode[];
}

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
	projectLocal?: boolean;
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

export type MaterializedManifestEntry =
	| MaterializedSkillEntry
	| MaterializedHookEntry
	| MaterializedToolEntry;

export interface ProjectMaterializedManifest {
	version: 1;
	projectId: string;
	generatedAt: number;
	entries: MaterializedManifestEntry[];
	systemPromptHash?: string;
}

export interface ProjectMaterializeResponse {
	manifest: ProjectMaterializedManifest;
}

export interface ProjectDematerializeResponse {
	projectId: string;
	manifestPath: string;
	created: string[];
	updated: string[];
	deleted: string[];
	unchanged: string[];
	systemPromptUpdated: boolean;
}

export interface IntegrityIssue {
	code: string;
	message: string;
}

export interface CatalogIntegrityResult {
	projectId: string;
	issues: IntegrityIssue[];
}

// =============================================================================
// Prompt Preview, Injections, and Patches
// =============================================================================

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface PromptContext {
	sessionId: string;
	runId: string;
	projectId: string;
	cwd: string;
	basePrompt: string;
	contextFiles: Array<{
		path: string;
		content: string;
		source: 'global' | 'ancestor' | 'space';
	}>;
	skills: Array<{
		name: string;
		description: string;
		path: string;
		source: string;
	}>;
	tools: Array<{
		name: string;
		description: string;
		schema: Record<string, unknown>;
		source: 'builtin' | 'custom' | 'mcp';
		path?: string;
		mcpServer?: string;
	}>;
	hooks: Array<{
		path: string;
		events: string[];
	}>;
	projectCode: {
		skills: Array<{
			codeId: string;
			name: string;
			description: string;
			contentHash: string;
			filePath: string;
			enabled: boolean;
		}>;
		hooks: Array<{
			codeId: string;
			name: string;
			events: string[];
			contentHash: string;
			enabled: boolean;
		}>;
		tools: Array<{
			codeId: string;
			name: string;
			description: string;
			schema: Record<string, unknown>;
			contentHash: string;
			enabled: boolean;
		}>;
	};
	injections: {
		skills: Array<{
			injectionId: string;
			name: string;
			description: string;
			contentHash: string;
			filePath: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
		hooks: Array<{
			injectionId: string;
			name: string;
			events: string[];
			contentHash: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
		tools: Array<{
			injectionId: string;
			name: string;
			description: string;
			schema: Record<string, unknown>;
			contentHash: string;
			scope: 'run' | 'session';
			expiresAt?: number;
			actor: string;
		}>;
	};
	staticOverrides: {
		systemPrompt?: string;
		appendPrompt?: string;
		mode: 'replace' | 'append';
	};
	userPrompt?: string;
	settings: RuntimeSettings;
	model: {
		provider: string;
		id: string;
		thinkingLevel: ThinkingLevel;
		contextWindow: number;
	};
	composedPrompt: string;
	requestMessages: Array<{
		role: 'system' | 'user';
		content: string;
	}>;
	timestamp: number;
	tokenEstimate: number;
}

export interface RuntimeSettings {
	queueMode: 'all' | 'one-at-a-time';
	compaction: {
		enabled: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
	};
	retry: {
		enabled: boolean;
		maxRetries: number;
		baseDelayMs: number;
	};
	hookTimeout: number;
	skills: {
		enabled: boolean;
		include?: string[];
		exclude?: string[];
		customDirs?: string[];
	};
}

export interface PromptPatch {
	type: 'append' | 'prepend' | 'replace' | 'section-replace' | 'regex';
	target?: 'basePrompt' | 'contextFiles' | 'skills' | 'composedPrompt' | 'userPrompt';
	content?: string;
	pattern?: string;
	replacement?: string;
	section?: string;
	scope: 'run' | 'session';
	ttl?: number;
	reason: string;
	actor: string;
	userPrompt?: string;
}

export interface PromptPatchResult {
	success: boolean;
	target: NonNullable<PromptPatch['target']>;
	promptBefore: string;
	promptAfter: string;
	tokenDelta: number;
	patchId: string;
}

export interface PromptPatchRecord extends PromptPatch {
	patchId: string;
	createdAt?: number;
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

// =============================================================================
// Catalog + Audit (future endpoints)
// =============================================================================

export interface CatalogEntryBase {
	id: string;
	name: string;
	contentHash: string;
	createdAt: number;
	updatedAt: number;
	usageCount?: number;
}

export interface CatalogSkill extends CatalogEntryBase {
	kind: 'skill';
	description: string;
}

export interface CatalogHook extends CatalogEntryBase {
	kind: 'hook';
	events: string[];
}

export interface CatalogTool extends CatalogEntryBase {
	kind: 'tool';
	description: string;
	schema: Record<string, unknown>;
}

export type CatalogEntry = CatalogSkill | CatalogHook | CatalogTool;

export interface AuditLogEntry {
	id: string;
	timestamp: number;
	actor?: string;
	projectId?: string;
	kind: string;
	message?: string;
	data?: Record<string, unknown>;
}

export interface PromptHistoryEntry {
	runId: string;
	createdAt: number;
	composedPrompt: string;
	userPrompt?: string;
	tokenEstimate?: number;
}

export interface GuardrailsConfig {
	maxTokens?: number;
	maxToolCalls?: number;
	maxCostUsd?: number;
	maxRunDurationMs?: number;
	blockedOutputPatterns?: string[];
}

// =============================================================================
// WRKQ
// =============================================================================

export type WrkqTaskState =
	| 'idea'
	| 'draft'
	| 'open'
	| 'in_progress'
	| 'completed'
	| 'archived'
	| 'blocked'
	| 'cancelled'
	| 'deleted';

export type WrkqTaskKind = 'task' | 'subtask' | 'spike' | 'bug' | 'chore';

export interface WrkqTaskProjectRef {
	uuid: string;
	id: string;
	slug: string;
	title: string;
	path: string;
}

export interface WrkqTaskAssignee {
	uuid: string;
	slug: string;
	role: 'human' | 'agent' | 'system';
}

export interface WrkqTaskListItem {
	uuid: string;
	id: string;
	slug: string;
	title: string;
	state: WrkqTaskState;
	priority: number;
	kind: WrkqTaskKind;
	parent_task_uuid: string | null;
	assignee: WrkqTaskAssignee | null;
	due_at: string | null;
	labels: string[];
	meta: Record<string, unknown>;
	updated_at: string;
	etag: number;
	requested_by_project_id: string | null;
	assigned_project_id: string | null;
	acknowledged_at: string | null;
	resolution: string | null;
	cp_project_id?: string | null;
	cp_run_id?: string | null;
	cp_session_id?: string | null;
	sdk_session_id?: string | null;
	run_status?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out' | null;
	project?: WrkqTaskProjectRef;
	projectId?: string;
	projectName?: string;
	global_task_id?: string;
}

export interface WrkqTasksResponse {
	tasks: WrkqTaskListItem[];
	projectCount?: number;
	totalOpenTasks?: number;
}
