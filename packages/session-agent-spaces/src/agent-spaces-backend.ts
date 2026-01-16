import type {
	AspHarnessId,
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunKind,
	SessionBackend,
	SessionBackendConfig,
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
	/** Default harness to use when not specified in config (e.g., 'agent-sdk', 'pi-sdk'). */
	defaultHarness?: AspHarnessId;
}

export class AgentSpacesBackend implements SessionBackend {
	private readonly agentSdk: AgentSDKBackend;
	private readonly agentSdkSession: AgentSDKSessionBackend;
	private readonly pi: PiSessionBackend;
	private readonly defaultHarness: AspHarnessId;

	constructor(private readonly deps: AgentSpacesBackendDeps) {
		this.defaultHarness = deps.defaultHarness ?? 'agent-sdk';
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
			// Return 'asp' as the backend kind since this is the ASP backend
			return { projectId, healthy: false, backendKind: 'asp' };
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
			traceId?: string;
		},
	): Promise<void> {
		const project = this.deps.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		const session =
			opts?.sessionId && this.deps.getSession ? this.deps.getSession(opts.sessionId) : undefined;
		const backend = this.resolveBackend(project, session, opts?.sessionId);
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
		const harness = this.resolveHarness(project, session);
		if (harness !== 'pi-sdk') {
			throw new Error('prompt preview not supported for backend');
		}
		return this.pi.previewPrompt(projectId, sessionId, userPrompt);
	}

	/**
	 * Resolve the harness to use based on project config.
	 * For ASP backend, the harness determines which internal backend to use.
	 */
	private resolveHarness(project: ProjectConfig, session?: SessionRecord): AspHarnessId {
		// Check project config for harness (when kind is 'asp')
		const config = project.sessionBackend;
		if (config?.kind === 'asp' && config.harness) {
			return config.harness;
		}
		return this.defaultHarness;
	}

	/**
	 * Resolve which internal backend to use based on harness.
	 */
	private resolveBackend(
		project: ProjectConfig,
		session?: SessionRecord,
		sessionId?: SessionId,
	): SessionBackend {
		const harness = this.resolveHarness(project, session);
		// Map harness to internal backend
		if (harness === 'pi-sdk') return this.pi;
		// Default to agent-sdk-session for agent-sdk harness (stateful sessions)
		return this.agentSdkSession;
	}
}
