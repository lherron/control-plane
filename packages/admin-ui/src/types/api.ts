// Core API types matching the control plane schema

export interface ProjectConfig {
  projectId: string;
  rootDir: string;
  createdAt: string;
  sessionBackend?: SessionBackendConfig;
  permissionPolicy?: PermissionPolicy;
}

export interface SessionBackendConfig {
  kind: 'pi-session' | 'agents-sdk-session';
  model?: string;
  systemPrompt?: string;
}

export type PermissionPolicy = 'allow-all' | 'deny-all' | 'ask';

export interface Binding {
  bindingId: string;
  gatewayId: string;
  conversation: ConversationRef;
  projectId: string;
  createdAt: string;
  sessionId?: string;
}

export interface ConversationRef {
  kind: 'discord' | 'terminal' | 'web';
  workspaceId?: string;
  channelId?: string;
  threadId?: string;
  userId?: string;
}

export interface SessionRecord {
  sessionId: string;
  projectId: string;
  status: SessionStatus;
  createdAt: string;
  lastActivityAt: string;
  name?: string;
  description?: string;
  backendKind: 'pi-session' | 'agents-sdk-session';
  backend?: SessionBackendConfig;
  gatewayMeta?: GatewayMeta;
  runCount?: number;
}

export type SessionStatus = 'active' | 'idle' | 'archived' | 'error';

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
