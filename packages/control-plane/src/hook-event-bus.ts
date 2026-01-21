import type {
	HookPermissionResponse,
	ProjectId,
	RunId,
	SessionBackendKind,
	SessionId,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { Ledger } from './ledger.js';
import type { PermissionManager } from './permission-manager.js';
import type { IProjectRepository } from './repository-interfaces.js';
import type { ISessionRepository } from './repository-interfaces.js';
import type { RunManager } from './run-manager.js';
import type { SessionLogManager } from './session-log-manager.js';
import type { SessionObserver } from './session-observer.js';

const log = createLogger({ component: 'control-plane' });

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
			registry: IProjectRepository;
			runs: RunManager;
			perms: PermissionManager;
			sessions: SessionObserver;
			ledger: Ledger;
			sessionRepo?: ISessionRepository;
			sessionLogManager?: SessionLogManager;
		},
	) {}

	isHookAllowed(projectId: ProjectId, hook: Record<string, unknown>): boolean {
		const space = this.deps.registry.getProject(projectId);
		const backendKind = space?.sessionBackend?.kind;
		// Allow hooks for playback (recordings) and mock (testing)
		if (backendKind === 'playback' || backendKind === 'mock') return true;
		const cpRunId = typeof hook.cp_run_id === 'string' ? hook.cp_run_id : undefined;
		const cpTerminalId = typeof hook.cp_terminal_id === 'string' ? hook.cp_terminal_id : undefined;
		return Boolean(cpRunId || cpTerminalId);
	}

	/**
	 * Resolve projectId from hook payload using various identifiers.
	 * Returns undefined if space cannot be determined.
	 */
	resolveProjectId(hook: Record<string, unknown>): ProjectId | undefined {
		return (
			(typeof hook.projectId === 'string' && this.deps.registry.getProject(hook.projectId)
				? (hook.projectId as ProjectId)
				: undefined) ||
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
	 * 1. cp_run_id present: resolve session from the Run directly
	 * 2. Direct CP sessionId (e.g., from pi-session which uses CP canonical IDs)
	 * 3. Backend session ID that needs mapping via SessionRepository
	 */
	resolveSessionId(hook: Record<string, unknown>): SessionId | undefined {
		// First, check if cp_run_id is present (terminal-launched sessions)
		const cpRunId = typeof hook.cp_run_id === 'string' ? hook.cp_run_id : undefined;
		if (cpRunId) {
			const run = this.deps.runs.getRun(cpRunId);
			if (run?.sessionId) {
				return run.sessionId;
			}
		}

		if (!this.deps.sessionRepo) return undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
		if (!hookSessionId) return undefined;

		// Check if this IS a CP sessionId directly (pi-session uses CP IDs)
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
	resolveOrBindSessionId(
		projectId: ProjectId,
		hook: Record<string, unknown>,
	): SessionId | undefined {
		const resolved = this.resolveSessionId(hook);
		if (resolved) return resolved;

		if (!this.deps.sessionRepo) return undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
		if (!hookSessionId) return undefined;

		const space = this.deps.registry.getProject(projectId);
		if (!space) return undefined;

		const backendKind = space.sessionBackend?.kind ?? this.getDefaultBackendKind();
		const session = this.deps.sessionRepo.createSession({
			projectId,
			backendKind,
			name: `Claude Code ${hookSessionId.slice(-6)}`,
			backend: { sessionId: hookSessionId },
			source: { kind: 'claude-code', interactive: true },
		});
		return session.sessionId;
	}

	private getDefaultBackendKind(): SessionBackendKind {
		const env = process.env.CP_SESSION_BACKEND;
		if (env === 'mock') return 'mock';
		if (env === 'playback') return 'playback';
		// Legacy values ('agent-sdk', 'agent-sdk-session', 'pi') and default all map to 'asp'
		return 'asp';
	}

	/**
	 * Emit a non-blocking hook event (progress, completion).
	 * Used for PreToolUse, PostToolUse, Notification, Stop, etc.
	 *
	 * @param projectId - The space this hook belongs to
	 * @param hook - The hook payload from Claude Code
	 * @param sessionId - Optional CP sessionId for session-scoped routing
	 */
	emitHook(projectId: ProjectId, hook: Record<string, unknown>, sessionId?: SessionId): void {
		if (!this.isHookAllowed(projectId, hook)) {
			const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
			log.warn('hook.event.disallowed', {
				message: 'Hook ignored (non-terminal/non-playback)',
				trace: { projectId, sessionId },
				data: { hookName },
			});
			return;
		}

		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
		const prompt = typeof hook.prompt === 'string' ? hook.prompt : undefined;
		const cpRunId = typeof hook.cp_run_id === 'string' ? hook.cp_run_id : undefined;
		const cpTerminalId = typeof hook.cp_terminal_id === 'string' ? hook.cp_terminal_id : undefined;

		// Resolve sessionId from hook if not provided
		const resolvedSessionId = sessionId ?? this.resolveSessionId(hook);
		const hasUnresolvedSession = Boolean(hookSessionId && !resolvedSessionId);

		// If cp_run_id is present, use that run directly (terminal-launched sessions)
		let run = cpRunId ? this.deps.runs.getRun(cpRunId) : undefined;

		// Otherwise, find active run by session when available
		if (!run && !hasUnresolvedSession && resolvedSessionId) {
			run = this.deps.runs.getActiveRunForSession(projectId, resolvedSessionId);
		}

		if (hookName === 'UserPromptSubmit' && resolvedSessionId && prompt) {
			run = this.deps.runs.startHookRun(projectId, resolvedSessionId, prompt) ?? run;
		}
		const runId = hasUnresolvedSession ? undefined : run?.runId;

		// Log to ledger
		this.deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			projectId,
			runId,
			hook: hookName,
			toolUseId,
			cpRunId,
			cpTerminalId,
		});

		// Log to session log if available
		if (resolvedSessionId && this.deps.sessionLogManager) {
			this.deps.sessionLogManager.appendEvent(resolvedSessionId, `hook.${hookName}`, runId, {
				toolUseId,
				toolName: typeof hook.tool_name === 'string' ? hook.tool_name : undefined,
			});
		}

		// Update session observer tracking
		this.deps.sessions.observe(projectId, hook);

		// If the hook has a session_id that we can't resolve, don't attach to any run.
		if (hasUnresolvedSession) return;

		// Notify run manager for UI updates (with session-scoped routing)
		this.deps.runs.onHookEvent(projectId, hook, resolvedSessionId);
	}

	/**
	 * Request a permission decision (blocking).
	 * Used for PreToolUse permission checks.
	 *
	 * @param projectId - The space requesting permission
	 * @param hook - The hook payload with tool details
	 * @param sessionId - Optional CP sessionId for session-scoped routing
	 * @returns Permission decision (allow/deny)
	 */
	async requestPermission(
		projectId: ProjectId,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	): Promise<HookPermissionResponse> {
		if (!this.isHookAllowed(projectId, hook)) {
			const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
			log.warn('hook.permission.disallowed', {
				message: 'Permission passthrough (non-terminal/non-playback)',
				trace: { projectId, sessionId },
				data: { hookName },
			});
			return { decision: 'allow' };
		}

		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const hookSessionId = typeof hook.session_id === 'string' ? hook.session_id : undefined;
		const cpRunId = typeof hook.cp_run_id === 'string' ? hook.cp_run_id : undefined;
		const cpTerminalId = typeof hook.cp_terminal_id === 'string' ? hook.cp_terminal_id : undefined;

		// Resolve sessionId from hook if not provided
		const resolvedSessionId = sessionId ?? this.resolveSessionId(hook);
		const hasUnresolvedSession = Boolean(hookSessionId && !resolvedSessionId);

		// If cp_run_id is present, use that run directly (terminal-launched sessions)
		let run = cpRunId ? this.deps.runs.getRun(cpRunId) : undefined;

		// Otherwise, find active run by session when available,
		// or fall back to the project's active run if no session was resolved.
		if (!run && !hasUnresolvedSession) {
			run = resolvedSessionId
				? this.deps.runs.getActiveRunForSession(projectId, resolvedSessionId)
				: this.deps.runs.getActiveRun(projectId);
		}
		const runId = hasUnresolvedSession ? undefined : run?.runId;
		const effectiveSessionId = resolvedSessionId ?? run?.sessionId;

		// Log to ledger
		this.deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			projectId,
			runId,
			hook: hookName,
			toolUseId,
			cpRunId,
			cpTerminalId,
		});

		const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : undefined;

		// Log permission request to session log if available
		if (effectiveSessionId && this.deps.sessionLogManager) {
			this.deps.sessionLogManager.appendEvent(effectiveSessionId, 'permission.request', runId, {
				toolUseId,
				toolName,
			});
		}

		// Update session observer tracking
		this.deps.sessions.observe(projectId, hook);

		// If the hook has a session_id that we can't resolve, allow pass-through.
		if (hasUnresolvedSession) {
			return { decision: 'allow' };
		}

		if (resolvedSessionId && this.deps.sessionRepo) {
			const session = this.deps.sessionRepo.getSession(resolvedSessionId);
			if (session?.source?.kind === 'batch') {
				this.logPermissionDecision(resolvedSessionId, runId, toolUseId, toolName, 'allow', 'batch');
				return { decision: 'allow' };
			}
			if (session?.source?.kind === 'claude-code' && session.source.interactive) {
				this.logPermissionDecision(
					resolvedSessionId,
					runId,
					toolUseId,
					toolName,
					'allow',
					'interactive',
				);
				return { decision: 'allow' };
			}
		}

		// Delegate to permission manager with session context
		const decision = await this.deps.perms.requestDecision(projectId, hook, effectiveSessionId);

		// Log decision to session log
		if (effectiveSessionId && this.deps.sessionLogManager) {
			this.logPermissionDecision(
				effectiveSessionId,
				runId,
				toolUseId,
				toolName,
				decision.decision,
				'user',
			);
		}

		return decision;
	}

	private logPermissionDecision(
		sessionId: SessionId,
		runId: RunId | undefined,
		toolUseId: string | undefined,
		toolName: string | undefined,
		decision: string,
		source: string,
	): void {
		if (!this.deps.sessionLogManager) return;
		this.deps.sessionLogManager.appendEvent(sessionId, 'permission.decision', runId, {
			toolUseId,
			toolName,
			decision,
			source,
		});
	}

	/**
	 * Check if a tool is auto-allowed by the space's permission policy.
	 * Useful for agent-sdk to skip full permission flow for allowed tools.
	 */
	isToolAutoAllowed(projectId: ProjectId, toolName: string): boolean {
		const policy = this.deps.registry.getProject(projectId)?.permissionPolicy;
		const allowList = policy?.alwaysAllowTools;
		if (!allowList) return true;
		return allowList.includes('*') || allowList.includes(toolName);
	}

	/**
	 * Get the active run for a space (for correlation).
	 * @deprecated Use getActiveRunIdForSession for session-scoped lookup
	 */
	getActiveRunId(projectId: ProjectId): RunId | undefined {
		return this.deps.runs.getActiveRun(projectId)?.runId;
	}

	/**
	 * Get the active run for a specific session (for correlation).
	 */
	getActiveRunIdForSession(projectId: ProjectId, sessionId?: SessionId): RunId | undefined {
		if (!sessionId) return undefined;
		return this.deps.runs.getActiveRunForSession(projectId, sessionId)?.runId;
	}
}
