import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunId,
	SessionBackend,
	SessionBackendKind,
	SessionId,
	SessionRecord,
	SessionStatus,
} from '@lherron/shared';

export type SessionBackendFactory = () => SessionBackend;

/**
 * Routes SessionBackend calls per-project based on `project.sessionBackend.kind`.
 *
 * This enables mixed fleets where some projects use different backends,
 * without running multiple control-plane processes.
 */
export class SessionBackendRouter implements SessionBackend {
	private readonly backends = new Map<SessionBackendKind, SessionBackend>();

	constructor(
		private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
		private readonly factories: Map<SessionBackendKind, SessionBackendFactory>,
		private readonly defaultKind: SessionBackendKind = 'agent-sdk',
	) {}

	async ensureStarted(project: ProjectConfig, session?: SessionRecord): Promise<void> {
		const backend = this.getBackendForProject(project);
		return backend.ensureStarted(project, session);
	}

	async restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void> {
		const project = this.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		const backend = this.getBackendForProject(project);
		return backend.restart(projectId, reason, sessionId);
	}

	async status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus> {
		const project = this.getProject(projectId);
		if (!project) {
			return { projectId, healthy: false, backendKind: this.defaultKind };
		}
		const backend = this.getBackendForProject(project);
		return backend.status(projectId, sessionId);
	}

	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: { attachments?: AttachmentRef[]; runId?: RunId; sessionId?: SessionId },
	): Promise<void> {
		const project = this.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		const backend = this.getBackendForProject(project);
		return backend.sendUserPrompt(projectId, text, opts);
	}

	/**
	 * Determine the backend kind for a project using the following precedence:
	 * 1. If sessionBackend exists, use its kind
	 * 2. If tmuxSession is set (legacy config), use 'pi' backend
	 * 3. Else use the default kind
	 */
	private resolveBackendKind(project: ProjectConfig): SessionBackendKind {
		if (project.sessionBackend) {
			return project.sessionBackend.kind;
		}
		// Legacy: projects with tmuxSession configured should use pi backend
		if (project.tmuxSession) {
			return 'pi';
		}
		return this.defaultKind;
	}

	/**
	 * Get or create the backend instance for a project.
	 */
	private getBackendForProject(project: ProjectConfig): SessionBackend {
		const kind = this.resolveBackendKind(project);
		return this.getOrCreateBackend(kind);
	}

	/**
	 * Get or lazily create a backend instance by kind.
	 */
	private getOrCreateBackend(kind: SessionBackendKind): SessionBackend {
		let backend = this.backends.get(kind);
		if (backend) return backend;

		const factory = this.factories.get(kind);
		if (!factory) {
			throw new Error(`No factory registered for session backend kind: ${kind}`);
		}

		backend = factory();
		this.backends.set(kind, backend);
		return backend;
	}

	/**
	 * Get all registered backend kinds.
	 */
	getRegisteredKinds(): SessionBackendKind[] {
		return [...this.factories.keys()];
	}

	/**
	 * Check if a backend kind is supported.
	 */
	isKindSupported(kind: SessionBackendKind): boolean {
		return this.factories.has(kind);
	}

	/**
	 * Get the backend instance for a project.
	 */
	getBackendForProjectId(projectId: ProjectId): SessionBackend {
		const project = this.getProject(projectId);
		if (!project) throw new Error(`Unknown projectId: ${projectId}`);
		return this.getBackendForProject(project);
	}
}
