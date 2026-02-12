import type {
	ActivityItem,
	Binding,
	DashboardMetrics,
	Gateway,
	ProjectConfig,
	Run,
	ServerStatus,
	SessionRecord,
} from '@/types/api';

// Mock spaces
export const mockProjects: ProjectConfig[] = [
	{
		projectId: 'rex-core',
		rootDir: '/spaces/rex-core',
		createdAt: '2024-12-20T10:00:00Z',
		sessionBackend: {
			kind: 'asp',
			harness: 'agent-sdk',
			model: 'sonnet',
			aspTarget: 'dev',
		},
		permissionPolicy: { alwaysAllowTools: [] },
	},
	{
		projectId: 'analytics-service',
		rootDir: '/spaces/analytics',
		createdAt: '2024-12-19T15:30:00Z',
		sessionBackend: {
			kind: 'asp',
			harness: 'agent-sdk',
			model: 'haiku',
			aspTarget: 'dev',
		},
		permissionPolicy: { alwaysAllowTools: ['*'] },
	},
	{
		projectId: 'frontend-app',
		rootDir: '/spaces/frontend',
		createdAt: '2024-12-18T09:15:00Z',
		sessionBackend: {
			kind: 'asp',
			harness: 'pi-sdk',
			model: 'sonnet',
			aspTarget: 'dev',
		},
		permissionPolicy: { alwaysAllowTools: [] },
	},
	{
		projectId: 'data-pipeline',
		rootDir: '/spaces/data-pipeline',
		createdAt: '2024-12-17T14:00:00Z',
		sessionBackend: { kind: 'asp', harness: 'agent-sdk', aspTarget: 'dev' },
		permissionPolicy: { alwaysAllowTools: [] },
	},
];

// Mock sessions
export const mockSessions: SessionRecord[] = [
	{
		sessionId: 'sess-001',
		projectId: 'rex-core',
		status: 'active',
		createdAt: '2024-12-22T08:00:00Z',
		lastActivityAt: '2024-12-22T11:45:00Z',
		name: 'Feature Development',
		backendKind: 'asp',
		harness: { provider: 'anthropic', continuationKey: 'hs-001' },
		gatewayMeta: {
			gatewayId: 'discord-main',
			gatewayKind: 'discord',
			channelName: '#dev-chat',
			threadName: 'Rex Feature Thread',
		},
	},
	{
		sessionId: 'sess-002',
		projectId: 'analytics-service',
		status: 'active',
		createdAt: '2024-12-22T09:30:00Z',
		lastActivityAt: '2024-12-22T11:30:00Z',
		name: 'Bug Investigation',
		backendKind: 'asp',
		harness: { provider: 'anthropic', continuationKey: 'hs-002' },
		gatewayMeta: {
			gatewayId: 'terminal-dev',
			gatewayKind: 'terminal',
		},
	},
	{
		sessionId: 'sess-003',
		projectId: 'frontend-app',
		status: 'idle',
		createdAt: '2024-12-21T16:00:00Z',
		lastActivityAt: '2024-12-21T18:30:00Z',
		name: 'Component Refactor',
		backendKind: 'asp',
		harness: { provider: 'unknown' },
	},
	{
		sessionId: 'sess-004',
		projectId: 'rex-core',
		status: 'error',
		createdAt: '2024-12-21T10:00:00Z',
		lastActivityAt: '2024-12-21T10:45:00Z',
		name: 'Failed Migration',
		description: 'Session crashed during database migration',
		backendKind: 'asp',
		harness: { provider: 'anthropic' },
	},
	{
		sessionId: 'sess-005',
		projectId: 'data-pipeline',
		status: 'archived',
		createdAt: '2024-12-20T08:00:00Z',
		lastActivityAt: '2024-12-20T12:00:00Z',
		name: 'ETL Script Review',
		backendKind: 'asp',
		harness: { provider: 'anthropic' },
	},
];

// Mock runs
export const mockRuns: Run[] = [
	{
		runId: 'run-001',
		projectId: 'rex-core',
		sessionId: 'sess-001',
		status: 'running',
		createdAt: '2024-12-22T11:40:00Z',
		ui: {
			title: 'Implementing gateway reconnection',
			summary: 'Adding retry logic for dropped connections',
		},
		progress: { current: 3, total: 5, message: 'Testing reconnection flow' },
	},
	{
		runId: 'run-002',
		projectId: 'analytics-service',
		sessionId: 'sess-002',
		status: 'queued',
		createdAt: '2024-12-22T11:42:00Z',
		ui: { title: 'Investigate memory leak', summary: 'Profiling heap allocations' },
	},
	{
		runId: 'run-003',
		projectId: 'rex-core',
		sessionId: 'sess-001',
		status: 'completed',
		createdAt: '2024-12-22T10:30:00Z',
		completedAt: '2024-12-22T11:15:00Z',
		ui: { title: 'Add session persistence', summary: 'Implemented session state recovery' },
	},
	{
		runId: 'run-004',
		projectId: 'frontend-app',
		sessionId: 'sess-003',
		status: 'failed',
		createdAt: '2024-12-21T17:00:00Z',
		completedAt: '2024-12-21T17:30:00Z',
		ui: { title: 'Component migration', summary: 'Failed due to type errors' },
	},
];

// Mock bindings
export const mockBindings: Binding[] = [
	{
		bindingId: 'bind-001',
		gatewayId: 'discord-main',
		conversation: { kind: 'discord', channelId: '123456789', threadId: '987654321' },
		projectId: 'rex-core',
		createdAt: '2024-12-20T10:30:00Z',
		sessionId: 'sess-001',
	},
	{
		bindingId: 'bind-002',
		gatewayId: 'terminal-dev',
		conversation: { kind: 'terminal', userId: 'dev-user-1' },
		projectId: 'analytics-service',
		createdAt: '2024-12-21T09:00:00Z',
		sessionId: 'sess-002',
	},
	{
		bindingId: 'bind-003',
		gatewayId: 'discord-main',
		conversation: { kind: 'discord', channelId: '111222333' },
		projectId: 'frontend-app',
		createdAt: '2024-12-19T14:00:00Z',
	},
	{
		bindingId: 'bind-004',
		gatewayId: 'discord-secondary',
		conversation: { kind: 'discord', channelId: '444555666', workspaceId: 'workspace-2' },
		projectId: 'data-pipeline',
		createdAt: '2024-12-18T11:00:00Z',
	},
];

// Mock gateways
export const mockGateways: Gateway[] = [
	{
		gatewayId: 'discord-main',
		kind: 'discord',
		capabilities: ['send', 'receive', 'threads', 'reactions'],
		lastSeen: '2024-12-22T11:45:00Z',
		status: 'online',
	},
	{
		gatewayId: 'discord-secondary',
		kind: 'discord',
		capabilities: ['send', 'receive'],
		lastSeen: '2024-12-22T11:40:00Z',
		status: 'online',
	},
	{
		gatewayId: 'terminal-dev',
		kind: 'terminal',
		capabilities: ['send', 'receive', 'streaming'],
		lastSeen: '2024-12-22T11:44:00Z',
		status: 'online',
	},
	{
		gatewayId: 'terminal-ci',
		kind: 'terminal',
		capabilities: ['send', 'receive'],
		lastSeen: '2024-12-22T08:00:00Z',
		status: 'offline',
	},
];

// Mock dashboard metrics
export const mockDashboardMetrics: DashboardMetrics = {
	totalProjects: 4,
	activeSessions: 2,
	queuedRuns: 1,
	runningRuns: 1,
	onlineGateways: 3,
	totalBindings: 4,
};

// Mock activity feed
export const mockActivity: ActivityItem[] = [
	{
		id: 'act-001',
		type: 'run_started',
		timestamp: '2024-12-22T11:40:00Z',
		projectId: 'rex-core',
		description: 'Run started: Implementing gateway reconnection',
	},
	{
		id: 'act-002',
		type: 'run_completed',
		timestamp: '2024-12-22T11:15:00Z',
		projectId: 'rex-core',
		description: 'Run completed: Add session persistence',
	},
	{
		id: 'act-003',
		type: 'session_created',
		timestamp: '2024-12-22T09:30:00Z',
		projectId: 'analytics-service',
		description: 'New session: Bug Investigation',
	},
	{
		id: 'act-004',
		type: 'run_failed',
		timestamp: '2024-12-21T17:30:00Z',
		projectId: 'frontend-app',
		description: 'Run failed: Component migration',
	},
	{
		id: 'act-005',
		type: 'binding_created',
		timestamp: '2024-12-21T09:00:00Z',
		projectId: 'analytics-service',
		description: 'Binding created for terminal-dev gateway',
	},
];

// Mock server status
export const mockServerStatus: ServerStatus = {
	serverTime: new Date().toISOString(),
	uptime: 86400 * 3 + 3600 * 5 + 1234, // 3 days, 5 hours, 20 minutes
	stateDir: '/var/lib/rex/state',
	version: 'v0.8.2-beta.1',
};
