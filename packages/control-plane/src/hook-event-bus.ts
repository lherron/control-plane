import type { HookPermissionResponse, SpaceId, RunId, SessionId } from '@lherron/shared';
import type { Ledger } from './ledger.js';
import type { PermissionManager } from './permission-manager.js';
import type { SpaceRegistry } from './registry.js';
import type { RunManager } from './run-manager.js';
import type { SessionObserver } from './session-observer.js';
import type { SessionRepository } from './session-repository.js';

/**
 * Unified hook event bus for external HTTP hooks and in-process backends.
 *
 * This abstraction allows:
 * - HTTP hooks: hooks-router adapts HTTP → HookEventBus
 * - in-process backends: emit directly → HookEventBus
 */
export class HookEventBus {
	constructor(
		private readonly deps: {
			registry: SpaceRegistry;
			runs: RunManager;
			perms: PermissionManager;
			sessions: SessionObserver;
			ledger: Ledger;
			sessionRepo?: SessionRepository;
		},
	) {}

	/**
	 * Resolve spaceId from hook payload using various identifiers.
	 * Returns undefined if space cannot be determined.
	 */
	resolveSpaceId(hook: Record<string, unknown>): SpaceId | undefined {
		return (
			(typeof hook.spaceId === 'string' && this.deps.registry.getSpace(hook.spaceId)
				? (hook.spaceId as SpaceId)
				: undefined) ||
			(typeof hook.cwd === 'string' && this.deps.registry.resolveSpaceIdForPath(hook.cwd)) ||
			(typeof hook.transcript_path === 'string' &&
				this.deps.registry.resolveSpaceIdForPath(hook.transcript_path)) ||
			(typeof hook.session_id === 'string' &&
				this.deps.sessions.resolveBySessionId(hook.session_id)) ||
			undefined
		);
	}

	/**
	 * Resolve CP sessionId from hook payload's session_id.
	 * Handles multiple cases:
	 * 1. Direct CP sessionId (e.g., from pi-session which uses CP canonical IDs)
	 * 2. Backend session ID that needs mapping via SessionRepository
	 */
	resolveSessionId(hook: Record<string, unknown>): SessionId | undefined {
		if (!this.deps.sessionRepo) return undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
		if (!hookSessionId) return undefined;

		// First, check if this IS a CP sessionId directly (pi-session uses CP IDs)
		const directSession = this.deps.sessionRepo.getSession(hookSessionId);
		if (directSession) {
			return directSession.sessionId;
		}

		// Otherwise, try to look up by backend session ID mapping
		const mappedSession = this.deps.sessionRepo.findByBackendSessionId(hookSessionId);
		return mappedSession?.sessionId;
	}

	/**
	 * Resolve or create a CP session for an incoming hook.
	 * If the hook has a session_id that isn't mapped, create a new CP session and bind it.
	 */
	resolveOrBindSessionId(spaceId: SpaceId, hook: Record<string, unknown>): SessionId | undefined {
		const resolved = this.resolveSessionId(hook);
		if (resolved) return resolved;

		if (!this.deps.sessionRepo) return undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
		if (!hookSessionId) return undefined;

		const space = this.deps.registry.getSpace(spaceId);
		if (!space) return undefined;

		const backendKind = space.sessionBackend?.kind ?? this.getDefaultBackendKind();
		const session = this.deps.sessionRepo.createSession({
			spaceId,
			backendKind,
			name: `Claude Code ${hookSessionId.slice(-6)}`,
			backend: { sessionId: hookSessionId },
			source: { kind: 'claude-code', interactive: true },
		});
		return session.sessionId;
	}

	private getDefaultBackendKind(): 'mock' | 'agent-sdk' | 'playback' | 'pi' {
		return process.env.REX_SESSION_BACKEND === 'mock'
			? 'mock'
			: process.env.REX_SESSION_BACKEND === 'agent-sdk'
				? 'agent-sdk'
				: process.env.REX_SESSION_BACKEND === 'playback'
					? 'playback'
					: process.env.REX_SESSION_BACKEND === 'pi'
						? 'pi'
						: 'agent-sdk';
	}

	/**
	 * Emit a non-blocking hook event (progress, completion).
	 * Used for PreToolUse, PostToolUse, Notification, Stop, etc.
	 *
	 * @param spaceId - The space this hook belongs to
	 * @param hook - The hook payload from Claude Code
	 * @param sessionId - Optional CP sessionId for session-scoped routing
	 */
	emitHook(spaceId: SpaceId, hook: Record<string, unknown>, sessionId?: SessionId): void {
		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
		const prompt = typeof hook.prompt === 'string' ? hook.prompt : undefined;

		// Resolve sessionId from hook if not provided
		const resolvedSessionId = sessionId ?? this.resolveSessionId(hook);
		const hasUnresolvedSession = Boolean(hookSessionId && !resolvedSessionId);

		let run = !hasUnresolvedSession
			? resolvedSessionId
				? this.deps.runs.getActiveRunForSession(spaceId, resolvedSessionId)
				: this.deps.runs.getActiveRun(spaceId)
			: undefined;

		if (hookName === 'UserPromptSubmit' && resolvedSessionId && prompt) {
			run = this.deps.runs.startHookRun(spaceId, resolvedSessionId, prompt) ?? run;
		}
		const runId = hasUnresolvedSession ? undefined : run?.runId;

		// Log to ledger
		this.deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			spaceId,
			runId,
			hook: hookName,
			toolUseId,
		});

		// Update session observer tracking
		this.deps.sessions.observe(spaceId, hook);

		// If the hook has a session_id that we can't resolve, don't attach to any run.
		if (hasUnresolvedSession) return;

		// Notify run manager for UI updates (with session-scoped routing)
		this.deps.runs.onHookEvent(spaceId, hook, resolvedSessionId);
	}

	/**
	 * Request a permission decision (blocking).
	 * Used for PreToolUse permission checks.
	 *
	 * @param spaceId - The space requesting permission
	 * @param hook - The hook payload with tool details
	 * @param sessionId - Optional CP sessionId for session-scoped routing
	 * @returns Permission decision (allow/deny)
	 */
	async requestPermission(
		spaceId: SpaceId,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	): Promise<HookPermissionResponse> {
		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;

		// Resolve sessionId from hook if not provided
		const resolvedSessionId = sessionId ?? this.resolveSessionId(hook);
		const hasUnresolvedSession = Boolean(hookSessionId && !resolvedSessionId);

		const run = !hasUnresolvedSession
			? resolvedSessionId
				? this.deps.runs.getActiveRunForSession(spaceId, resolvedSessionId)
				: this.deps.runs.getActiveRun(spaceId)
			: undefined;
		const runId = hasUnresolvedSession ? undefined : run?.runId;

		// Log to ledger
		this.deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			spaceId,
			runId,
			hook: hookName,
			toolUseId,
		});

		// Update session observer tracking
		this.deps.sessions.observe(spaceId, hook);

		// If the hook has a session_id that we can't resolve, allow pass-through.
		if (hasUnresolvedSession) {
			return { decision: 'allow' };
		}

		if (resolvedSessionId && this.deps.sessionRepo) {
			const session = this.deps.sessionRepo.getSession(resolvedSessionId);
			if (session?.source?.kind === 'claude-code' && session.source.interactive) {
				return { decision: 'allow' };
			}
		}

		// Delegate to permission manager with session context
		return this.deps.perms.requestDecision(spaceId, hook, resolvedSessionId);
	}

	/**
	 * Check if a tool is auto-allowed by the space's permission policy.
	 * Useful for agent-sdk to skip full permission flow for allowed tools.
	 */
	isToolAutoAllowed(spaceId: SpaceId, toolName: string): boolean {
		const policy = this.deps.registry.getSpace(spaceId)?.permissionPolicy;
		const allowList = policy?.alwaysAllowTools;
		if (!allowList) return true;
		return allowList.includes('*') || allowList.includes(toolName);
	}

	/**
	 * Get the active run for a space (for correlation).
	 * @deprecated Use getActiveRunIdForSession for session-scoped lookup
	 */
	getActiveRunId(spaceId: SpaceId): RunId | undefined {
		return this.deps.runs.getActiveRun(spaceId)?.runId;
	}

	/**
	 * Get the active run for a specific session (for correlation).
	 * Falls back to space-level lookup if sessionId is not provided.
	 */
	getActiveRunIdForSession(spaceId: SpaceId, sessionId?: SessionId): RunId | undefined {
		const run = sessionId
			? this.deps.runs.getActiveRunForSession(spaceId, sessionId)
			: this.deps.runs.getActiveRun(spaceId);
		return run?.runId;
	}
}
