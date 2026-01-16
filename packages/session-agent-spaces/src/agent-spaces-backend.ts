import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunKind,
	SessionBackend,
	SessionBackendKind,
	SessionId,
	SessionRecord,
	SessionStatus,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';
import {
	AgentSDKBackend,
	type AgentSDKBackendOptions,
	AgentSDKSessionBackend,
	type AgentSDKSessionBackendOptions,
	type HookEventBusAdapter,
} from './agent-sdk/index.js';
import {
	type EmitRexEvent,
	type PiHookEventBusAdapter,
	PiSessionBackend,
	type PiSessionBackendOptions,
} from './pi/pi-backend.js';

type SessionHookEventBus = HookEventBusAdapter & PiHookEventBusAdapter;

export interface AgentSpacesBackendDeps {
	getProject: (projectId: ProjectId) => ProjectConfig | undefined;
	agentSdkHookEventBus: SessionHookEventBus;
	piHookEventBus: SessionHookEventBus;
	emitRexEvent: EmitRexEvent;
	agentSdkOptions?: AgentSDKBackendOptions;
	agentSdkSessionOptions?: AgentSDKSessionBackendOptions;
	piOptions?: PiSessionBackendOptions;
	onSdkSessionId?: (sessionId: SessionId, sdkSessionId: string) => void;
	getSession?: (sessionId: SessionId) => SessionRecord | undefined;
	defaultKind?: SessionBackendKind;
	/** Force a backend kind for this instance (useful when used by router). */
	forcedKind?: SessionBackendKind;
}

export class AgentSpacesBackend implements SessionBackend {
	private readonly agentSdk: AgentSDKBackend;
	private readonly agentSdkSession: AgentSDKSessionBackend;
	private readonly pi: PiSessionBackend;
	private readonly defaultKind: SessionBackendKind;
	private readonly forcedKind?: SessionBackendKind;

	constructor(private readonly deps: AgentSpacesBackendDeps) {
		this.defaultKind = deps.defaultKind ?? 'agent-sdk';
		this.forcedKind = deps.forcedKind;
		this.agentSdk = new AgentSDKBackend(
			deps.getProject,
			deps.agentSdkHookEventBus,
			deps.agentSdkOptions ?? {},
		);
		this.agentSdkSession = new AgentSDKSessionBackend(
			deps.getProject,
			deps.agentSdkHookEventBus,
			deps.agentSdkSessionOptions ?? deps.agentSdkOptions ?? {},
			deps.onSdkSessionId,
			deps.getSession,
		);
		this.pi = new PiSessionBackend(
			deps.getProject,
			deps.piHookEventBus,
			deps.emitRexEvent,
			deps.piOptions ?? {},
			deps.getSession,
		);
	}

	async ensureStarted(project: ProjectConfig, session?: SessionRecord): Promise<void> {
		const backend = this.resolveBackend(project, session);
		return backend.ensureStarted(project, session);
	}

	async restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void> {
		const project = this.deps.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		const session = sessionId && this.deps.getSession ? this.deps.getSession(sessionId) : undefined;
		const backend = this.resolveBackend(project, session, sessionId);
		return backend.restart(projectId, reason, sessionId);
	}

	async status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus> {
		const project = this.deps.getProject(projectId);
		if (!project) {
			return { projectId, healthy: false, backendKind: this.forcedKind ?? this.defaultKind };
		}
		const session = sessionId && this.deps.getSession ? this.deps.getSession(sessionId) : undefined;
		const backend = this.resolveBackend(project, session, sessionId);
		return backend.status(projectId, sessionId);
	}

	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: {
			attachments?: AttachmentRef[];
			runId?: string;
			sessionId?: SessionId;
			workItemId?: WorkItemId;
			kind?: RunKind;
			role?: WorkItemRoleName;
			model?: string;
			backendKind?: SessionBackendKind;
			traceId?: string;
		},
	): Promise<void> {
		const project = this.deps.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		const session =
			opts?.sessionId && this.deps.getSession ? this.deps.getSession(opts.sessionId) : undefined;
		const backend = this.resolveBackend(project, session, opts?.sessionId, opts?.backendKind);
		return backend.sendUserPrompt(projectId, text, opts);
	}

	async previewPrompt(
		projectId: ProjectId,
		sessionId?: SessionId,
		userPrompt?: string,
	): Promise<import('@lherron/shared').PromptContext> {
		const project = this.deps.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		const session = sessionId && this.deps.getSession ? this.deps.getSession(sessionId) : undefined;
		const backendKind = this.resolveBackendKind(project, session, sessionId);
		if (backendKind !== 'pi') {
			throw new Error('prompt preview not supported for backend');
		}
		return this.pi.previewPrompt(projectId, sessionId, userPrompt);
	}

	private resolveBackendKind(
		project: ProjectConfig,
		session?: SessionRecord,
		sessionId?: SessionId,
		overrideKind?: SessionBackendKind,
	): SessionBackendKind {
		if (this.forcedKind) return this.forcedKind;
		if (overrideKind) return overrideKind;
		const resolvedSession =
			session ??
			(typeof sessionId === 'string' && this.deps.getSession
				? this.deps.getSession(sessionId)
				: undefined);
		if (resolvedSession?.backendKind) return resolvedSession.backendKind;
		if (project.sessionBackend) return project.sessionBackend.kind;
		return this.defaultKind;
	}

	private resolveBackend(
		project: ProjectConfig,
		session?: SessionRecord,
		sessionId?: SessionId,
		overrideKind?: SessionBackendKind,
	): SessionBackend {
		const kind = this.resolveBackendKind(project, session, sessionId, overrideKind);
		if (kind === 'pi') return this.pi;
		if (kind === 'agent-sdk-session') return this.agentSdkSession;
		return this.agentSdk;
	}
}
