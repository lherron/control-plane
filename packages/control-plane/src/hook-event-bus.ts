import type { HookPermissionResponse, ProjectId, RunId, SessionId } from '@rex/shared';
import type { Ledger } from './ledger.js';
import type { PermissionManager } from './permission-manager.js';
import type { ProjectRegistry } from './registry.js';
import type { RunManager } from './run-manager.js';
import type { SessionObserver } from './session-observer.js';
import type { SessionRepository } from './session-repository.js';

/**
 * Unified hook event bus for both tmux (HTTP) and agent-sdk (in-process) backends.
 *
 * This abstraction allows:
 * - tmux backend: hooks-router adapts HTTP → HookEventBus
 * - agent-sdk backend: SDK hooks emit directly → HookEventBus
 */
export class HookEventBus {
	constructor(
		private readonly deps: {
			registry: ProjectRegistry;
			runs: RunManager;
			perms: PermissionManager;
			sessions: SessionObserver;
			ledger: Ledger;
			sessionRepo?: SessionRepository;
		},
	) {}

	/**
	 * Resolve projectId from hook payload using various identifiers.
	 * Returns undefined if project cannot be determined.
	 */
	resolveProjectId(hook: Record<string, unknown>): ProjectId | undefined {
		return (
			(typeof hook.cwd === 'string' && this.deps.registry.resolveProjectIdForPath(hook.cwd)) ||
			(typeof hook.transcript_path === 'string' &&
				this.deps.registry.resolveProjectIdForPath(hook.transcript_path)) ||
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
	 * Emit a non-blocking hook event (progress, completion).
	 * Used for PreToolUse, PostToolUse, Notification, Stop, etc.
	 *
	 * @param projectId - The project this hook belongs to
	 * @param hook - The hook payload from Claude Code
	 * @param sessionId - Optional CP sessionId for session-scoped routing
	 */
	emitHook(projectId: ProjectId, hook: Record<string, unknown>, sessionId?: SessionId): void {
		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;

		// Resolve sessionId from hook if not provided
		let resolvedSessionId = sessionId ?? this.resolveSessionId(hook);

		// If we have a hook session_id but couldn't resolve it, try to update the mapping
		// This handles tmux backend where Claude's session_id comes in hooks
		if (!resolvedSessionId && hookSessionId && this.deps.sessionRepo) {
			const run = this.deps.runs.getActiveRun(projectId);
			if (run?.sessionId) {
				// Update the session's backend reference to enable future mapping
				this.deps.sessionRepo.updateBackendRef(run.sessionId, { sessionId: hookSessionId });
				resolvedSessionId = run.sessionId;
			}
		}

		const run = resolvedSessionId
			? this.deps.runs.getActiveRunForSession(projectId, resolvedSessionId)
			: this.deps.runs.getActiveRun(projectId);
		const runId = run?.runId;

		// Log to ledger
		this.deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			projectId,
			runId,
			hook: hookName,
			toolUseId,
		});

		// Update session observer tracking
		this.deps.sessions.observe(projectId, hook);

		// Notify run manager for UI updates (with session-scoped routing)
		this.deps.runs.onHookEvent(projectId, hook, resolvedSessionId);
	}

	/**
	 * Request a permission decision (blocking).
	 * Used for PreToolUse permission checks.
	 *
	 * @param projectId - The project requesting permission
	 * @param hook - The hook payload with tool details
	 * @param sessionId - Optional CP sessionId for session-scoped routing
	 * @returns Permission decision (allow/deny)
	 */
	async requestPermission(
		projectId: ProjectId,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	): Promise<HookPermissionResponse> {
		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;

		// Resolve sessionId from hook if not provided
		let resolvedSessionId = sessionId ?? this.resolveSessionId(hook);

		// If we have a hook session_id but couldn't resolve it, try to update the mapping
		if (!resolvedSessionId && hookSessionId && this.deps.sessionRepo) {
			const run = this.deps.runs.getActiveRun(projectId);
			if (run?.sessionId) {
				this.deps.sessionRepo.updateBackendRef(run.sessionId, { sessionId: hookSessionId });
				resolvedSessionId = run.sessionId;
			}
		}

		const run = resolvedSessionId
			? this.deps.runs.getActiveRunForSession(projectId, resolvedSessionId)
			: this.deps.runs.getActiveRun(projectId);
		const runId = run?.runId;

		// Log to ledger
		this.deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			projectId,
			runId,
			hook: hookName,
			toolUseId,
		});

		// Update session observer tracking
		this.deps.sessions.observe(projectId, hook);

		// Delegate to permission manager with session context
		return this.deps.perms.requestDecision(projectId, hook, resolvedSessionId);
	}

	/**
	 * Check if a tool is auto-allowed by the project's permission policy.
	 * Useful for agent-sdk to skip full permission flow for allowed tools.
	 */
	isToolAutoAllowed(projectId: ProjectId, toolName: string): boolean {
		const policy = this.deps.registry.getProject(projectId)?.permissionPolicy;
		return Boolean(policy?.alwaysAllowTools?.includes(toolName));
	}

	/**
	 * Get the active run for a project (for correlation).
	 * @deprecated Use getActiveRunIdForSession for session-scoped lookup
	 */
	getActiveRunId(projectId: ProjectId): RunId | undefined {
		return this.deps.runs.getActiveRun(projectId)?.runId;
	}

	/**
	 * Get the active run for a specific session (for correlation).
	 * Falls back to project-level lookup if sessionId is not provided.
	 */
	getActiveRunIdForSession(projectId: ProjectId, sessionId?: SessionId): RunId | undefined {
		const run = sessionId
			? this.deps.runs.getActiveRunForSession(projectId, sessionId)
			: this.deps.runs.getActiveRun(projectId);
		return run?.runId;
	}
}
