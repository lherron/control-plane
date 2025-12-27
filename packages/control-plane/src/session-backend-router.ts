import type {
	AttachmentRef,
	SpaceConfig,
	SpaceId,
	RunId,
	SessionBackend,
	SessionBackendKind,
	SessionId,
	SessionRecord,
	SessionStatus,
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
		private readonly getSpace: (spaceId: SpaceId) => SpaceConfig | undefined,
		private readonly factories: Map<SessionBackendKind, SessionBackendFactory>,
		private readonly defaultKind: SessionBackendKind = 'agent-sdk',
	) {}

	async ensureStarted(space: SpaceConfig, session?: SessionRecord): Promise<void> {
		const backend = this.getBackendForSpace(space);
		return backend.ensureStarted(space, session);
	}

	async restart(spaceId: SpaceId, reason?: string, sessionId?: SessionId): Promise<void> {
		const space = this.getSpace(spaceId);
		if (!space) throw new Error(`Unknown spaceId: ${spaceId}`);
		const backend = this.getBackendForSpace(space);
		return backend.restart(spaceId, reason, sessionId);
	}

	async status(spaceId: SpaceId, sessionId?: SessionId): Promise<SessionStatus> {
		const space = this.getSpace(spaceId);
		if (!space) {
			return { spaceId, healthy: false, backendKind: this.defaultKind };
		}
		const backend = this.getBackendForSpace(space);
		return backend.status(spaceId, sessionId);
	}

	async sendUserPrompt(
		spaceId: SpaceId,
		text: string,
		opts?: { attachments?: AttachmentRef[]; runId?: RunId; sessionId?: SessionId },
	): Promise<void> {
		const space = this.getSpace(spaceId);
		if (!space) throw new Error(`Unknown spaceId: ${spaceId}`);
		const backend = this.getBackendForSpace(space);
		return backend.sendUserPrompt(spaceId, text, opts);
	}

	/**
	 * Determine the backend kind for a space using the following precedence:
	 * 1. If sessionBackend exists, use its kind
	 * 2. If tmuxSession is set (legacy config), use 'pi' backend
	 * 3. Else use the default kind
	 */
	private resolveBackendKind(space: SpaceConfig): SessionBackendKind {
		if (space.sessionBackend) {
			return space.sessionBackend.kind;
		}
		// Legacy: spaces with tmuxSession configured should use pi backend
		if (space.tmuxSession) {
			return 'pi';
		}
		return this.defaultKind;
	}

	/**
	 * Get or create the backend instance for a space.
	 */
	private getBackendForSpace(space: SpaceConfig): SessionBackend {
		const kind = this.resolveBackendKind(space);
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
	 * Get the backend instance for a space.
	 */
	getBackendForSpaceId(spaceId: SpaceId): SessionBackend {
		const space = this.getSpace(spaceId);
		if (!space) throw new Error(`Unknown spaceId: ${spaceId}`);
		return this.getBackendForSpace(space);
	}
}
