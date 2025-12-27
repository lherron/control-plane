import type {
  ProjectConfig,
  ProjectCodeRegistry,
  ProjectCodeResult,
  ProjectCode,
  Binding,
  SessionRecord,
  SessionDetail,
  ProjectDetail,
  SessionEvent,
  Run,
  RunDetail,
  ServerStatus,
  DashboardMetrics,
  Gateway,
  ProjectMaterializeResponse,
  ProjectDematerializeResponse,
  CatalogIntegrityResult,
  PromptContext,
  PromptPatch,
  PromptPatchResult,
  PromptPatchRecord,
  CodeInjection,
  InjectionResult,
  CatalogEntry,
  AuditLogEntry,
  PromptHistoryEntry,
  GuardrailsConfig,
} from '@/types/api';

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
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);

  if (authToken) {
    headers.set('x-rex-token', authToken);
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

  return JSON.parse(text) as T;
}

// =============================================================================
// Projects API
// =============================================================================

export async function listProjects(): Promise<ProjectConfig[]> {
  const result = await fetchWithAuth<ProjectConfig[] | { projects: ProjectConfig[] }>('/admin/projects');
  // Handle both array response and wrapped response
  return Array.isArray(result) ? result : (result.projects || []);
}

export async function createProject(project: Omit<ProjectConfig, 'createdAt'>): Promise<ProjectConfig> {
  return fetchWithAuth<ProjectConfig>('/admin/projects', {
    method: 'POST',
    body: JSON.stringify(project),
  });
}

export async function deleteProject(projectId: string): Promise<void> {
  await fetchWithAuth<void>(`/admin/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
}

export async function getProject(projectId: string): Promise<ProjectConfig> {
  return fetchWithAuth<ProjectConfig>(`/admin/projects/${encodeURIComponent(projectId)}`);
}

export async function updateProject(
  projectId: string,
  updates: Partial<Omit<ProjectConfig, 'projectId' | 'createdAt'>>
): Promise<ProjectConfig> {
  return fetchWithAuth<ProjectConfig>(`/admin/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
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
  const lastActivity = sessions.length > 0
    ? sessions.reduce((latest, s) =>
        new Date(s.lastActivityAt) > new Date(latest) ? s.lastActivityAt : latest,
        sessions[0].lastActivityAt
      )
    : undefined;
  const lastActivityNormalized = lastActivity !== undefined
    ? new Date(lastActivity).toISOString()
    : undefined;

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

// =============================================================================
// Project Code API
// =============================================================================

export async function getProjectCode(projectId: string): Promise<ProjectCodeRegistry> {
  return fetchWithAuth<ProjectCodeRegistry>(`/admin/projects/${encodeURIComponent(projectId)}/code`);
}

export async function getProjectCodeItem(projectId: string, codeId: string): Promise<ProjectCode> {
  return fetchWithAuth<ProjectCode>(
    `/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}`
  );
}

export type ProjectCodeCreatePayload = Omit<ProjectCode, 'codeId' | 'contentHash' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'> & {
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
  payload: ProjectCodeCreatePayload
): Promise<ProjectCodeResult> {
  return fetchWithAuth<ProjectCodeResult>(`/admin/projects/${encodeURIComponent(projectId)}/code`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateProjectCode(
  projectId: string,
  codeId: string,
  payload: ProjectCodeUpdatePayload
): Promise<ProjectCodeResult> {
  return fetchWithAuth<ProjectCodeResult>(
    `/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteProjectCode(projectId: string, codeId: string): Promise<ProjectCodeResult> {
  return fetchWithAuth<ProjectCodeResult>(
    `/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}`,
    { method: 'DELETE' }
  );
}

export async function enableProjectCode(projectId: string, codeId: string): Promise<ProjectCodeResult> {
  return fetchWithAuth<ProjectCodeResult>(
    `/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}/enable`,
    { method: 'POST' }
  );
}

export async function disableProjectCode(projectId: string, codeId: string): Promise<ProjectCodeResult> {
  return fetchWithAuth<ProjectCodeResult>(
    `/admin/projects/${encodeURIComponent(projectId)}/code/${encodeURIComponent(codeId)}/disable`,
    { method: 'POST' }
  );
}

// =============================================================================
// Project Materialize + Integrity
// =============================================================================

export async function materializeProject(
  projectId: string,
  options: { outputDir?: string } = {}
): Promise<ProjectMaterializeResponse> {
  return fetchWithAuth<ProjectMaterializeResponse>(
    `/admin/projects/${encodeURIComponent(projectId)}/materialize`,
    {
      method: 'POST',
      body: JSON.stringify(options),
    }
  );
}

export async function dematerializeProject(
  projectId: string,
  options: { inputDir?: string; deleteMissing?: boolean; actor?: string } = {}
): Promise<ProjectDematerializeResponse> {
  return fetchWithAuth<ProjectDematerializeResponse>(
    `/admin/projects/${encodeURIComponent(projectId)}/dematerialize`,
    {
      method: 'POST',
      body: JSON.stringify(options),
    }
  );
}

export async function getProjectIntegrity(projectId: string): Promise<CatalogIntegrityResult> {
  return fetchWithAuth<CatalogIntegrityResult>(
    `/admin/projects/${encodeURIComponent(projectId)}/integrity`
  );
}

// =============================================================================
// Bindings API
// =============================================================================

export async function listBindings(): Promise<Binding[]> {
  const result = await fetchWithAuth<Binding[] | { bindings: Binding[] }>('/admin/bindings');
  return Array.isArray(result) ? result : (result.bindings || []);
}

export async function createBinding(binding: Omit<Binding, 'bindingId' | 'createdAt'>): Promise<Binding> {
  return fetchWithAuth<Binding>('/admin/bindings', {
    method: 'POST',
    body: JSON.stringify(binding),
  });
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
  const result = await fetchWithAuth<SessionRecord[] | { sessions: SessionRecord[] }>('/admin/sessions');
  return Array.isArray(result) ? result : (result.sessions || []);
}

// List sessions with run counts attached
export async function listSessionsWithRunCounts(): Promise<SessionRecord[]> {
  const [sessions, runs] = await Promise.all([
    listSessions(),
    listRuns().catch(() => []),
  ]);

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
  return fetchWithAuth<SessionRecord>(`/admin/sessions/${encodeURIComponent(sessionId)}`);
}

export async function getSessionRuns(sessionId: string): Promise<Run[]> {
  const result = await fetchWithAuth<{ runs: Run[] }>(`/admin/sessions/${encodeURIComponent(sessionId)}/runs`);
  return result.runs || [];
}

export async function getSessionEvents(
  sessionId: string,
  options: { limit?: number; before?: string } = {}
): Promise<SessionEvent[]> {
  const params = new URLSearchParams();
  if (options.limit) params.set('limit', String(options.limit));
  if (options.before) params.set('before', options.before);

  const query = params.toString();
  const endpoint = `/admin/sessions/${encodeURIComponent(sessionId)}/events${query ? `?${query}` : ''}`;
  const result = await fetchWithAuth<{ events: SessionEvent[] }>(endpoint);
  return result.events || [];
}

// Prompt preview (session-pi)
export async function previewSessionPrompt(
  sessionId: string,
  options: { userPrompt?: string } = {}
): Promise<PromptContext> {
  return fetchWithAuth<PromptContext>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/prompt/preview`,
    {
      method: 'POST',
      body: JSON.stringify(options),
    }
  );
}

// Prompt patches
export async function listPromptPatches(sessionId: string): Promise<PromptPatchRecord[]> {
  return fetchWithAuth<PromptPatchRecord[]>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/prompt/patches`
  );
}

export async function applyPromptPatch(
  sessionId: string,
  patch: PromptPatch
): Promise<PromptPatchResult> {
  return fetchWithAuth<PromptPatchResult>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/prompt/patch`,
    {
      method: 'POST',
      body: JSON.stringify(patch),
    }
  );
}

export async function deletePromptPatch(sessionId: string, patchId: string): Promise<void> {
  await fetchWithAuth<void>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/prompt/patches/${encodeURIComponent(patchId)}`,
    { method: 'DELETE' }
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
  return fetchWithAuth<CodeInjection[]>(`/admin/sessions/${encodeURIComponent(sessionId)}/injections`);
}

export async function getInjection(sessionId: string, injectionId: string): Promise<CodeInjection> {
  return fetchWithAuth<CodeInjection>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/injections/${encodeURIComponent(injectionId)}`
  );
}

export async function deleteInjection(sessionId: string, injectionId: string): Promise<void> {
  await fetchWithAuth<void>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/injections/${encodeURIComponent(injectionId)}`,
    { method: 'DELETE' }
  );
}

export async function createInjection(
  sessionId: string,
  payload: InjectionCreatePayload
): Promise<InjectionResult> {
  const endpoint =
    payload.kind === 'skill'
      ? 'skill'
      : payload.kind === 'hook'
        ? 'hook'
        : 'tool';
  return fetchWithAuth<InjectionResult>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/inject/${endpoint}`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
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
  const result = await fetchWithAuth<{ runs: Run[] }>(endpoint);
  return result.runs || [];
}

export async function getRun(runId: string): Promise<RunDetail> {
  return fetchWithAuth<RunDetail>(`/admin/runs/${encodeURIComponent(runId)}`);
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
  return fetchWithAuth<ServerStatus>('/admin/status');
}

// =============================================================================
// Gateways API
// =============================================================================

export async function listGateways(): Promise<Gateway[]> {
  const result = await fetchWithAuth<{ gateways: Gateway[] }>('/admin/gateways');
  return result.gateways || [];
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
// Catalog + Audit (future endpoints)
// =============================================================================

export async function listCatalog(kind: 'skills' | 'hooks' | 'tools'): Promise<CatalogEntry[]> {
  return fetchWithAuth<CatalogEntry[]>(`/admin/catalog/${kind}`);
}

export async function getCatalogEntry(
  kind: 'skills' | 'hooks' | 'tools',
  id: string
): Promise<CatalogEntry> {
  return fetchWithAuth<CatalogEntry>(`/admin/catalog/${kind}/${encodeURIComponent(id)}`);
}

export async function createCatalogEntry(
  kind: 'skills' | 'hooks' | 'tools',
  payload: Partial<CatalogEntry>
): Promise<CatalogEntry> {
  return fetchWithAuth<CatalogEntry>(`/admin/catalog/${kind}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateCatalogEntry(
  kind: 'skills' | 'hooks' | 'tools',
  id: string,
  payload: Partial<CatalogEntry>
): Promise<CatalogEntry> {
  return fetchWithAuth<CatalogEntry>(`/admin/catalog/${kind}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteCatalogEntry(kind: 'skills' | 'hooks' | 'tools', id: string): Promise<void> {
  await fetchWithAuth<void>(`/admin/catalog/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function listAuditLog(options: { projectId?: string } = {}): Promise<AuditLogEntry[]> {
  const params = new URLSearchParams();
  if (options.projectId) params.set('projectId', options.projectId);
  const query = params.toString();
  return fetchWithAuth<AuditLogEntry[]>(`/admin/audit${query ? `?${query}` : ''}`);
}

export async function getPromptHistory(sessionId: string): Promise<PromptHistoryEntry[]> {
  return fetchWithAuth<PromptHistoryEntry[]>(
    `/admin/sessions/${encodeURIComponent(sessionId)}/prompt/history`
  );
}

export async function getGuardrails(projectId: string): Promise<GuardrailsConfig> {
  return fetchWithAuth<GuardrailsConfig>(
    `/admin/projects/${encodeURIComponent(projectId)}/guardrails`
  );
}

export async function updateGuardrails(projectId: string, payload: GuardrailsConfig): Promise<GuardrailsConfig> {
  return fetchWithAuth<GuardrailsConfig>(
    `/admin/projects/${encodeURIComponent(projectId)}/guardrails`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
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
  const [projects, sessions, bindings, status, gateways, runsSummary, recentRuns] = await Promise.all([
    listProjects(),
    listSessions(),
    listBindings(),
    getServerStatus(),
    listGateways().catch(() => []),
    getRunsSummary().catch(() => ({ queued: 0, running: 0, recentCompleted: [], recentFailed: [] })),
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
