import type {
	Binding,
	CatalogIntegrityResult,
	CodeInjection,
	DashboardMetrics,
	Gateway,
	HarnessCapabilities,
	InjectionResult,
	ProjectAskRequest,
	ProjectCode,
	ProjectCodeRegistry,
	ProjectCodeResult,
	ProjectConfig,
	ProjectDematerializeResponse,
	ProjectDetail,
	ProjectMaterializeResponse,
	ProjectRosterResponse,
	ProjectRosterRoleUpsertRequest,
	ProjectRosterSessionClearResponse,
	ProjectRosterTurnRequest,
	ProjectRosterTurnResponse,
	ProjectRosterUpsertResponse,
	PromptContext,
	PromptHistoryEntry,
	PromptPatch,
	PromptPatchRecord,
	PromptPatchResult,
	Run,
	RunDetail,
	ServerStatus,
	SessionDetail,
	SessionEvent,
	SessionRecord,
	WrkqTasksResponse,
} from '@/types/api';
import { type ZodType, z } from 'zod';
import {
	BindingListResponseSchema,
	BindingSchema,
	CatalogIntegrityResultSchema,
	CodeInjectionSchema,
	GatewayListResponseSchema,
	HarnessCapabilitiesSchema,
	InjectionResultSchema,
	ProjectCodeRegistrySchema,
	ProjectCodeResultSchema,
	ProjectCodeSchema,
	ProjectConfigSchema,
	ProjectDematerializeResponseSchema,
	ProjectListResponseSchema,
	ProjectMaterializeResponseSchema,
	ProjectRosterResponseSchema,
	ProjectRosterSessionClearResponseSchema,
	ProjectRosterTurnResponseSchema,
	ProjectRosterUpsertResponseSchema,
	PromptContextSchema,
	PromptHistoryEntrySchema,
	PromptPatchRecordSchema,
	PromptPatchResultSchema,
	RunDetailSchema,
	RunListResponseSchema,
	ServerStatusSchema,
	SessionEventSchema,
	SessionListResponseSchema,
	SessionRecordSchema,
	WrkqTasksResponseSchema,
} from './api-schemas';

// API base URL - defaults to same origin in production, configurable for dev
const API_BASE = import.meta.env.VITE_API_BASE || '';

// Token storage (in-memory only for security)
let authToken: string | null = null;

export function setAuthToken(token: string | null) {
	authToken = token;
}

export function getAuthToken(): string | null {
	return authToken;
}

export function clearAuthToken() {
	authToken = null;
}

// Custom error class for API errors
export class ApiError extends Error {
	status: number;
	statusText: string;

	constructor(status: number, statusText: string, message?: string) {
		super(message || `API Error: ${status} ${statusText}`);
		this.name = 'ApiError';
		this.status = status;
		this.statusText = statusText;
	}

	get isUnauthorized(): boolean {
		return this.status === 401;
	}

	get isNotFound(): boolean {
		return this.status === 404;
	}

	get isServerError(): boolean {
		return this.status >= 500;
	}
}

// Fetch wrapper with auth header injection
async function fetchWithAuth<T>(
	endpoint: string,
	options: RequestInit = {},
	schema?: ZodType<T>,
): Promise<T> {
	const headers = new Headers(options.headers);

	if (authToken) {
		headers.set('x-cp-token', authToken);
	}

	headers.set('Content-Type', 'application/json');

	const response = await fetch(`${API_BASE}${endpoint}`, {
		...options,
		headers,
	});

	if (!response.ok) {
		let message: string | undefined;
		try {
			const body = await response.json();
			message = body.error || body.message;
		} catch {
			// Ignore JSON parse errors
		}
		throw new ApiError(response.status, response.statusText, message);
	}

	// Handle empty responses
	const text = await response.text();
	if (!text) {
		return {} as T;
	}

	const parsed = JSON.parse(text) as unknown;
	if (!schema) {
		return parsed as T;
	}

	const result = schema.safeParse(parsed);
	if (!result.success) {
		throw new ApiError(502, 'Bad Response', result.error.message);
	}

	return result.data;
}

// =============================================================================
// Projects API
// =============================================================================

export async function listProjects(): Promise<ProjectConfig[]> {
	const result = await fetchWithAuth<ProjectConfig[] | { projects: ProjectConfig[] }>(
		'/admin/projects',
		{},
		ProjectListResponseSchema,
	);
	// Handle both array response and wrapped response
	return Array.isArray(result) ? result : result.projects || [];
}

export async function createProject(
	project: Omit<ProjectConfig, 'createdAt'>,
): Promise<ProjectConfig> {
	return fetchWithAuth<ProjectConfig>(
		'/admin/projects',
		{
			method: 'POST',
			body: JSON.stringify(project),
		},
		ProjectConfigSchema,
	);
}

export async function deleteProject(projectId: string): Promise<void> {
	await fetchWithAuth<void>(`/admin/projects/${encodeURIComponent(projectId)}`, {
		method: 'DELETE',
	});
}

export async function getProject(projectId: string): Promise<ProjectConfig> {
	return fetchWithAuth<ProjectConfig>(
		`/admin/projects/${encodeURIComponent(projectId)}`,
		{},
		ProjectConfigSchema,
	);
}

export async function getHarnessCapabilities(): Promise<HarnessCapabilities> {
	return fetchWithAuth<HarnessCapabilities>(
		'/admin/harness-capabilities',
		{},
		HarnessCapabilitiesSchema,
	);
}

export async function updateProject(
	projectId: string,
	updates: Partial<Omit<ProjectConfig, 'projectId' | 'createdAt'>>,
): Promise<ProjectConfig> {
	return fetchWithAuth<ProjectConfig>(
		`/admin/projects/${encodeURIComponent(projectId)}`,
		{
			method: 'PATCH',
			body: JSON.stringify(updates),
		},
		ProjectConfigSchema,
	);
}

// Get aggregated project detail (project + sessions + bindings)
export async function getProjectDetail(projectId: string): Promise<ProjectDetail> {
	const [project, allSessions, allBindings, allRuns] = await Promise.all([
		getProject(projectId),
		listSessions(),
		listBindings(),
		listRuns({ projectId }).catch(() => []),
	]);

	// Count runs per session
	const runCountBySession = new Map<string, number>();
	for (const run of allRuns) {
		if (run.sessionId) {
			runCountBySession.set(run.sessionId, (runCountBySession.get(run.sessionId) || 0) + 1);
		}
	}

	const sessions = allSessions
		.filter((s) => s.projectId === projectId)
		.map((s) => ({ ...s, runCount: runCountBySession.get(s.sessionId) || 0 }));
	const bindings = allBindings.filter((b) => b.projectId === projectId);
	const activeSessions = sessions.filter((s) => s.status === 'active').length;
	const lastActivity =
		sessions.length > 0
			? sessions.reduce(
					(latest, s) =>
						new Date(s.lastActivityAt) > new Date(latest) ? s.lastActivityAt : latest,
					sessions[0].lastActivityAt,
				)
			: undefined;
	const lastActivityNormalized =
		lastActivity !== undefined ? new Date(lastActivity).toISOString() : undefined;

	return {
		...project,
		sessions,
		bindings,
		stats: {
			totalSessions: sessions.length,
			activeSessions,
			totalBindings: bindings.length,
			lastActivity: lastActivityNormalized,
		},
	};
}

export async function getProjectRoster(projectId: string): Promise<ProjectRosterResponse> {
	return fetchWithAuth<ProjectRosterResponse>(
		`/admin/projects/${encodeURIComponent(projectId)}/roster`,
		{},
		ProjectRosterResponseSchema,
	);
}

export async function upsertProjectRosterRole(
	projectId: string,
	roleName: string,
	payload: ProjectRosterRoleUpsertRequest,
): Promise<ProjectRosterUpsertResponse> {
	return fetchWithAuth<ProjectRosterUpsertResponse>(
		`/admin/projects/${encodeURIComponent(projectId)}/roster/roles/${encodeURIComponent(roleName)}`,
		{
			method: 'PUT',
			body: JSON.stringify(payload),
		},
		ProjectRosterUpsertResponseSchema,
	);
}

export async function clearProjectRosterRoleSession(
	projectId: string,
	roleName: string,
): Promise<ProjectRosterSessionClearResponse> {
	return fetchWithAuth<ProjectRosterSessionClearResponse>(
		`/admin/projects/${encodeURIComponent(projectId)}/roster/roles/${encodeURIComponent(roleName)}/session`,
		{
			method: 'DELETE',
		},
		ProjectRosterSessionClearResponseSchema,
	);
}

export async function runProjectRosterTurn(
	projectId: string,
	roleName: string,
	payload: ProjectRosterTurnRequest,
): Promise<ProjectRosterTurnResponse> {
	return fetchWithAuth<ProjectRosterTurnResponse>(
		`/admin/projects/${encodeURIComponent(projectId)}/roster/roles/${encodeURIComponent(roleName)}/turn`,
		{
			method: 'POST',
			body: JSON.stringify(payload),
		},
		ProjectRosterTurnResponseSchema,
	);
}

export async function askProject(
	projectId: string,
	payload: ProjectAskRequest,
): Promise<ProjectRosterTurnResponse> {
	return fetchWithAuth<ProjectRosterTurnResponse>(
		`/admin/projects/${encodeURIComponent(projectId)}/ask`,
		{
			method: 'POST',
			body: JSON.stringify(payload),
		},
		ProjectRosterTurnResponseSchema,
	);
}

// =============================================================================
// Project Code API
// =============================================================================

export async function getProjectCode(projectId: string): Promise<ProjectCodeRegistry> {
	return fetchWithAuth<ProjectCodeRegistry>(
		`/admin/projects/${encodeURIComponent(projectId)}/code`,
		{},
		ProjectCodeRegistrySchema,
	);
}

export async function getProjectCodeItem(projectId: string, codeId: string): Promise<ProjectCode> {
	return fetchWithAuth<ProjectCode>(
		`/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}`,
		{},
		ProjectCodeSchema,
	);
}

export type ProjectCodeCreatePayload = Omit<
	ProjectCode,
	'codeId' | 'contentHash' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'
> & {
	actor?: string;
};

export type ProjectCodeUpdatePayload = {
	name?: string;
	description?: string;
	markdown?: string;
	events?: string[];
	typescript?: string;
	schema?: Record<string, unknown>;
	enabled?: boolean;
	priority?: number;
	skillId?: string;
	hookId?: string;
	toolId?: string;
	actor?: string;
};

export async function createProjectCode(
	projectId: string,
	payload: ProjectCodeCreatePayload,
): Promise<ProjectCodeResult> {
	return fetchWithAuth<ProjectCodeResult>(
		`/admin/projects/${encodeURIComponent(projectId)}/code`,
		{
			method: 'POST',
			body: JSON.stringify(payload),
		},
		ProjectCodeResultSchema,
	);
}

export async function updateProjectCode(
	projectId: string,
	codeId: string,
	payload: ProjectCodeUpdatePayload,
): Promise<ProjectCodeResult> {
	return fetchWithAuth<ProjectCodeResult>(
		`/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}`,
		{
			method: 'PUT',
			body: JSON.stringify(payload),
		},
		ProjectCodeResultSchema,
	);
}

export async function deleteProjectCode(
	projectId: string,
	codeId: string,
): Promise<ProjectCodeResult> {
	return fetchWithAuth<ProjectCodeResult>(
		`/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}`,
		{ method: 'DELETE' },
		ProjectCodeResultSchema,
	);
}

export async function enableProjectCode(
	projectId: string,
	codeId: string,
): Promise<ProjectCodeResult> {
	return fetchWithAuth<ProjectCodeResult>(
		`/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}/enable`,
		{ method: 'POST' },
		ProjectCodeResultSchema,
	);
}

export async function disableProjectCode(
	projectId: string,
	codeId: string,
): Promise<ProjectCodeResult> {
	return fetchWithAuth<ProjectCodeResult>(
		`/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}/disable`,
		{ method: 'POST' },
		ProjectCodeResultSchema,
	);
}

// =============================================================================
// Project Materialize + Integrity
// =============================================================================

export async function materializeProject(
	projectId: string,
	options: { outputDir?: string } = {},
): Promise<ProjectMaterializeResponse> {
	return fetchWithAuth<ProjectMaterializeResponse>(
		`/admin/projects/${encodeURIComponent(projectId)}/materialize`,
		{
			method: 'POST',
			body: JSON.stringify(options),
		},
		ProjectMaterializeResponseSchema,
	);
}

export async function dematerializeProject(
	projectId: string,
	options: { inputDir?: string; deleteMissing?: boolean; actor?: string } = {},
): Promise<ProjectDematerializeResponse> {
	return fetchWithAuth<ProjectDematerializeResponse>(
		`/admin/projects/${encodeURIComponent(projectId)}/dematerialize`,
		{
			method: 'POST',
			body: JSON.stringify(options),
		},
		ProjectDematerializeResponseSchema,
	);
}

export async function getProjectIntegrity(projectId: string): Promise<CatalogIntegrityResult> {
	return fetchWithAuth<CatalogIntegrityResult>(
		`/admin/projects/${encodeURIComponent(projectId)}/integrity`,
		{},
		CatalogIntegrityResultSchema,
	);
}

// =============================================================================
// Bindings API
// =============================================================================

export async function listBindings(): Promise<Binding[]> {
	const result = await fetchWithAuth<Binding[] | { bindings: Binding[] }>(
		'/admin/bindings',
		{},
		BindingListResponseSchema,
	);
	return Array.isArray(result) ? result : result.bindings || [];
}

export async function createBinding(
	binding: Omit<Binding, 'bindingId' | 'createdAt'>,
): Promise<Binding> {
	return fetchWithAuth<Binding>(
		'/admin/bindings',
		{
			method: 'POST',
			body: JSON.stringify({ binding }),
		},
		BindingSchema,
	);
}

export async function deleteBinding(bindingId: string): Promise<void> {
	await fetchWithAuth<void>(`/admin/bindings/${encodeURIComponent(bindingId)}`, {
		method: 'DELETE',
	});
}

// =============================================================================
// Sessions API
// =============================================================================

export async function listSessions(): Promise<SessionRecord[]> {
	const result = await fetchWithAuth<SessionRecord[] | { sessions: SessionRecord[] }>(
		'/admin/sessions',
		{},
		SessionListResponseSchema,
	);
	return Array.isArray(result) ? result : result.sessions || [];
}

// List sessions with run counts attached
export async function listSessionsWithRunCounts(): Promise<SessionRecord[]> {
	const [sessions, runs] = await Promise.all([listSessions(), listRuns().catch(() => [])]);

	// Count runs per session
	const runCountBySession = new Map<string, number>();
	for (const run of runs) {
		if (run.sessionId) {
			runCountBySession.set(run.sessionId, (runCountBySession.get(run.sessionId) || 0) + 1);
		}
	}

	return sessions.map((s) => ({ ...s, runCount: runCountBySession.get(s.sessionId) || 0 }));
}

export async function getSession(sessionId: string): Promise<SessionRecord> {
	return fetchWithAuth<SessionRecord>(
		`/admin/sessions/${encodeURIComponent(sessionId)}`,
		{},
		SessionRecordSchema,
	);
}

export async function getSessionRuns(sessionId: string): Promise<Run[]> {
	const result = await fetchWithAuth<{ runs: Run[] }>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/runs`,
		{},
		RunListResponseSchema,
	);
	return result.runs || [];
}

export async function getSessionEvents(
	sessionId: string,
	options: { limit?: number; before?: string } = {},
): Promise<SessionEvent[]> {
	const params = new URLSearchParams();
	if (options.limit) params.set('limit', String(options.limit));
	if (options.before) params.set('before', options.before);

	const query = params.toString();
	const endpoint = `/admin/sessions/${encodeURIComponent(sessionId)}/events${query ? `?${query}` : ''}`;
	const result = await fetchWithAuth<{ events: SessionEvent[] }>(
		endpoint,
		{},
		z.object({ events: z.array(SessionEventSchema) }).passthrough(),
	);
	return result.events || [];
}

// Prompt preview (pi harness)
export async function previewSessionPrompt(
	sessionId: string,
	options: { userPrompt?: string } = {},
): Promise<PromptContext> {
	return fetchWithAuth<PromptContext>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/prompt/preview`,
		{
			method: 'POST',
			body: JSON.stringify(options),
		},
		PromptContextSchema,
	);
}

// Prompt patches
export async function listPromptPatches(sessionId: string): Promise<PromptPatchRecord[]> {
	return fetchWithAuth<PromptPatchRecord[]>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/prompt/patches`,
		{},
		z.array(PromptPatchRecordSchema),
	);
}

export async function applyPromptPatch(
	sessionId: string,
	patch: PromptPatch,
): Promise<PromptPatchResult> {
	return fetchWithAuth<PromptPatchResult>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/prompt/patch`,
		{
			method: 'POST',
			body: JSON.stringify(patch),
		},
		PromptPatchResultSchema,
	);
}

export async function deletePromptPatch(sessionId: string, patchId: string): Promise<void> {
	await fetchWithAuth<void>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/prompt/patches/${encodeURIComponent(patchId)}`,
		{ method: 'DELETE' },
	);
}

// Injections
export type InjectionCreatePayload =
	| {
			kind: 'skill';
			name: string;
			description: string;
			markdown: string;
			scope: 'run' | 'session';
			ttl?: number;
			reason: string;
			actor: string;
	  }
	| {
			kind: 'hook';
			name: string;
			events: string[];
			typescript: string;
			scope: 'run' | 'session';
			ttl?: number;
			reason: string;
			actor: string;
	  }
	| {
			kind: 'tool';
			name: string;
			description: string;
			schema: Record<string, unknown>;
			typescript: string;
			scope: 'run' | 'session';
			ttl?: number;
			reason: string;
			actor: string;
	  };

export async function listInjections(sessionId: string): Promise<CodeInjection[]> {
	return fetchWithAuth<CodeInjection[]>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/injections`,
		{},
		z.array(CodeInjectionSchema),
	);
}

export async function getInjection(sessionId: string, injectionId: string): Promise<CodeInjection> {
	return fetchWithAuth<CodeInjection>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/injections/${encodeURIComponent(injectionId)}`,
		{},
		CodeInjectionSchema,
	);
}

export async function deleteInjection(sessionId: string, injectionId: string): Promise<void> {
	await fetchWithAuth<void>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/injections/${encodeURIComponent(injectionId)}`,
		{ method: 'DELETE' },
	);
}

export async function createInjection(
	sessionId: string,
	payload: InjectionCreatePayload,
): Promise<InjectionResult> {
	const endpoint = payload.kind === 'skill' ? 'skill' : payload.kind === 'hook' ? 'hook' : 'tool';
	return fetchWithAuth<InjectionResult>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/inject/${endpoint}`,
		{
			method: 'POST',
			body: JSON.stringify(payload),
		},
		InjectionResultSchema,
	);
}

// Get aggregated session detail (session + runs)
export async function getSessionDetail(sessionId: string): Promise<SessionDetail> {
	const [session, runs] = await Promise.all([
		getSession(sessionId),
		getSessionRuns(sessionId).catch(() => [] as Run[]), // Graceful fallback if runs endpoint not available
	]);

	return {
		...session,
		runs,
		eventCount: 0, // Will be populated when events API is available
	};
}

// SSE endpoint URL for session events (used with EventSource)
export function getSessionEventsStreamUrl(sessionId: string): string {
	const base = API_BASE || window.location.origin;
	return `${base}/admin/sessions/${encodeURIComponent(sessionId)}/events/stream`;
}

// =============================================================================
// Runs API
// =============================================================================

export interface ListRunsOptions {
	status?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
	projectId?: string;
	sessionId?: string;
	limit?: number;
}

export async function listRuns(options: ListRunsOptions = {}): Promise<Run[]> {
	const params = new URLSearchParams();
	if (options.status) params.set('status', options.status);
	if (options.projectId) params.set('projectId', options.projectId);
	if (options.sessionId) params.set('sessionId', options.sessionId);
	if (options.limit) params.set('limit', String(options.limit));

	const query = params.toString();
	const endpoint = `/admin/runs${query ? `?${query}` : ''}`;
	const result = await fetchWithAuth<{ runs: Run[] }>(endpoint, {}, RunListResponseSchema);
	return result.runs || [];
}

export async function getRun(runId: string): Promise<RunDetail> {
	return fetchWithAuth<RunDetail>(`/admin/runs/${encodeURIComponent(runId)}`, {}, RunDetailSchema);
}

export async function getRunDetail(runId: string): Promise<RunDetail> {
	return getRun(runId);
}

export async function cancelRun(runId: string): Promise<void> {
	await fetchWithAuth<void>(`/admin/runs/${encodeURIComponent(runId)}/cancel`, {
		method: 'POST',
	});
}

// Get runs summary for dashboard
export async function getRunsSummary(): Promise<{
	queued: number;
	running: number;
	recentCompleted: Run[];
	recentFailed: Run[];
}> {
	// Fetch runs in different states in parallel
	const [queuedRuns, runningRuns, completedRuns, failedRuns] = await Promise.all([
		listRuns({ status: 'queued' }).catch(() => []),
		listRuns({ status: 'running' }).catch(() => []),
		listRuns({ status: 'completed', limit: 5 }).catch(() => []),
		listRuns({ status: 'failed', limit: 5 }).catch(() => []),
	]);

	return {
		queued: queuedRuns.length,
		running: runningRuns.length,
		recentCompleted: completedRuns,
		recentFailed: failedRuns,
	};
}

// =============================================================================
// Server Status API
// =============================================================================

export async function getServerStatus(): Promise<ServerStatus> {
	return fetchWithAuth<ServerStatus>('/admin/status', {}, ServerStatusSchema);
}

// =============================================================================
// Gateways API
// =============================================================================

export async function listGateways(): Promise<Gateway[]> {
	const result = await fetchWithAuth<{ gateways: Gateway[] }>(
		'/admin/gateways',
		{},
		GatewayListResponseSchema,
	);
	return result.gateways || [];
}

// =============================================================================
// WRKQ API
// =============================================================================

export interface ListWrkqTasksOptions {
	filter?:
		| 'active'
		| 'all'
		| 'idea'
		| 'open'
		| 'in_progress'
		| 'blocked'
		| 'completed'
		| 'archived'
		| 'deleted';
	sort?: 'priority' | 'due' | 'updated_at';
	direction?: 'asc' | 'desc';
	limit?: number;
	source?: 'live' | 'index';
}

export async function listWrkqTasks(
	options: ListWrkqTasksOptions = {},
): Promise<WrkqTasksResponse> {
	const params = new URLSearchParams();
	if (options.filter) params.set('filter', options.filter);
	if (options.sort) params.set('sort', options.sort);
	if (options.direction) params.set('direction', options.direction);
	if (options.limit) params.set('limit', String(options.limit));
	if (options.source) params.set('source', options.source);

	const query = params.toString();
	const endpoint = `/admin/wrkq/tasks${query ? `?${query}` : ''}`;
	return fetchWithAuth<WrkqTasksResponse>(endpoint, {}, WrkqTasksResponseSchema);
}

// =============================================================================
// Send Message API
// =============================================================================

export interface SendMessageRequest {
	gatewayId: string;
	channelId?: string;
	threadId?: string;
	content: string;
}

export async function sendMessage(request: SendMessageRequest): Promise<void> {
	await fetchWithAuth<void>('/admin/send', {
		method: 'POST',
		body: JSON.stringify(request),
	});
}

// =============================================================================
// Prompt History
// =============================================================================

export async function getPromptHistory(sessionId: string): Promise<PromptHistoryEntry[]> {
	return fetchWithAuth<PromptHistoryEntry[]>(
		`/admin/sessions/${encodeURIComponent(sessionId)}/prompt/history`,
		{},
		z.array(PromptHistoryEntrySchema),
	);
}

// =============================================================================
// Aggregated Dashboard Data
// =============================================================================

export interface DashboardData {
	projects: ProjectConfig[];
	sessions: SessionRecord[];
	bindings: Binding[];
	recentRuns: Run[];
	status: ServerStatus;
	metrics: DashboardMetrics;
}

export async function getDashboardData(): Promise<DashboardData> {
	// Fetch all data in parallel
	const [projects, sessions, bindings, status, gateways, runsSummary, recentRuns] =
		await Promise.all([
			listProjects(),
			listSessions(),
			listBindings(),
			getServerStatus(),
			listGateways().catch(() => []),
			getRunsSummary().catch(() => ({
				queued: 0,
				running: 0,
				recentCompleted: [],
				recentFailed: [],
			})),
			listRuns({ limit: 10 }).catch(() => []),
		]);

	// Compute metrics
	const activeSessions = sessions.filter((s) => s.status === 'active').length;
	const onlineGateways = gateways.filter((g) => g.status === 'online').length;

	const metrics: DashboardMetrics = {
		totalProjects: projects.length,
		activeSessions,
		queuedRuns: runsSummary.queued,
		runningRuns: runsSummary.running,
		onlineGateways,
		totalBindings: bindings.length,
	};

	return {
		projects,
		sessions,
		bindings,
		recentRuns,
		status,
		metrics,
	};
}

// =============================================================================
// Health Check (test connection)
// =============================================================================

export async function testConnection(): Promise<boolean> {
	try {
		await getServerStatus();
		return true;
	} catch {
		return false;
	}
}
