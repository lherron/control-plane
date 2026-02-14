import type {
	AttachmentRef,
	ProjectConfig,
	ProjectId,
	RunId,
	RunKind,
	SessionBackend,
	SessionBackendKind,
	SessionId,
	SessionRecord,
	SessionStatus,
	WorkItemId,
	WorkItemRoleName,
} from '@lherron/shared';

export type SessionBackendFactory = () => SessionBackend;

/**
 * Routes SessionBackend calls per-space based on `space.sessionBackend.kind`.
 *
 * This enables mixed fleets where some spaces use different backends,
 * without running multiple control-plane processes.
 */
export class SessionBackendRouter implements SessionBackend {
	private readonly backends = new Map<SessionBackendKind, SessionBackend>();

	constructor(
		private readonly getProject: (projectId: ProjectId) => ProjectConfig | undefined,
		private readonly factories: Map<SessionBackendKind, SessionBackendFactory>,
		private readonly defaultKind: SessionBackendKind = 'asp',
		private readonly getSession?: (sessionId: SessionId) => SessionRecord | undefined,
	) {}

	async ensureStarted(space: ProjectConfig, session?: SessionRecord): Promise<void> {
		const backend = this.getBackendForSpace(space, session);
		return backend.ensureStarted(space, session);
	}

	async restart(projectId: ProjectId, reason?: string, sessionId?: SessionId): Promise<void> {
		const space = this.getProject(projectId);
		if (!space) throw new Error(`Unknown projectId: ${projectId}`);
		const backend = this.getBackendForSpace(space, undefined, sessionId);
		return backend.restart(projectId, reason, sessionId);
	}

	async status(projectId: ProjectId, sessionId?: SessionId): Promise<SessionStatus> {
		const space = this.getProject(projectId);
		if (!space) {
			return { projectId, healthy: false, backendKind: this.defaultKind };
		}
		const backend = this.getBackendForSpace(space, undefined, sessionId);
		return backend.status(projectId, sessionId);
	}

	async sendUserPrompt(
		projectId: ProjectId,
		text: string,
		opts?: {
			attachments?: AttachmentRef[];
			env?: Record<string, string>;
			runId?: RunId;
			sessionId?: SessionId;
			workItemId?: WorkItemId;
			kind?: RunKind;
			role?: WorkItemRoleName;
			model?: string;
			backendKind?: SessionBackendKind;
			aspTargetName?: string;
			traceId?: string;
		},
	): Promise<void> {
		const space = this.getProject(projectId);
		if (!space) throw new Error(`Unknown projectId: ${projectId}`);
		const sessionRecord =
			opts?.sessionId && this.getSession ? this.getSession(opts.sessionId) : undefined;
		const desiredKind =
			opts?.backendKind ?? this.resolveBackendKind(space, sessionRecord, opts?.sessionId);
		const backend = this.getOrCreateBackend(desiredKind);
		if (opts?.backendKind) {
			await backend.ensureStarted(space, sessionRecord);
		}
		return backend.sendUserPrompt(projectId, text, opts);
	}

	async supportsInFlightInput(projectId: ProjectId, sessionId?: SessionId): Promise<boolean> {
		const space = this.getProject(projectId);
		if (!space) return false;
		const sessionRecord = sessionId && this.getSession ? this.getSession(sessionId) : undefined;
		const backend = this.getBackendForSpace(space, sessionRecord, sessionId);
		if (!backend.supportsInFlightInput) return false;
		return await backend.supportsInFlightInput(projectId, sessionId);
	}

	async sendInFlightInput(
		projectId: ProjectId,
		text: string,
		opts?: {
			sessionId?: SessionId;
			runId?: RunId;
			deliveryMode?: 'in_flight_queue' | 'interrupt';
			attachments?: AttachmentRef[];
			env?: Record<string, string>;
		},
	): Promise<void> {
		const space = this.getProject(projectId);
		if (!space) throw new Error(`Unknown projectId: ${projectId}`);
		const sessionRecord =
			opts?.sessionId && this.getSession ? this.getSession(opts.sessionId) : undefined;
		const backend = this.getBackendForSpace(space, sessionRecord, opts?.sessionId);
		if (!backend.sendInFlightInput) {
			throw new Error('Session backend does not support in-flight input');
		}
		return backend.sendInFlightInput(projectId, text, opts);
	}

	async interruptInFlight(
		projectId: ProjectId,
		opts?: {
			sessionId?: SessionId;
			runId?: RunId;
			reason?: string;
		},
	): Promise<void> {
		const space = this.getProject(projectId);
		if (!space) throw new Error(`Unknown projectId: ${projectId}`);
		const sessionRecord =
			opts?.sessionId && this.getSession ? this.getSession(opts.sessionId) : undefined;
		const backend = this.getBackendForSpace(space, sessionRecord, opts?.sessionId);
		if (!backend.interruptInFlight) {
			throw new Error('Session backend does not support in-flight interrupt');
		}
		return backend.interruptInFlight(projectId, opts);
	}

	/**
	 * Determine the backend kind for a project.
	 * Returns sessionBackend.kind if set, otherwise the default kind.
	 */
	private resolveBackendKind(
		space: ProjectConfig,
		session?: SessionRecord,
		sessionId?: SessionId,
	): SessionBackendKind {
		const resolvedSession =
			session ??
			(typeof sessionId === 'string' && this.getSession ? this.getSession(sessionId) : undefined);
		if (resolvedSession?.backendKind) {
			return resolvedSession.backendKind;
		}
		if (space.sessionBackend) {
			return space.sessionBackend.kind;
		}
		return this.defaultKind;
	}

	/**
	 * Get or create the backend instance for a space.
	 */
	private getBackendForSpace(
		space: ProjectConfig,
		session?: SessionRecord,
		sessionId?: SessionId,
	): SessionBackend {
		const kind = this.resolveBackendKind(space, session, sessionId);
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
	 * Get the backend instance for a specific kind.
	 */
	getBackendForKind(kind: SessionBackendKind): SessionBackend {
		return this.getOrCreateBackend(kind);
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
	 * Get the backend instance for a space.
	 */
	getBackendForProjectId(projectId: ProjectId): SessionBackend {
		const space = this.getProject(projectId);
		if (!space) throw new Error(`Unknown projectId: ${projectId}`);
		return this.getBackendForSpace(space);
	}
}
