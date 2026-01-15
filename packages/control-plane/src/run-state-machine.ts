import type { RunStatus } from '@lherron/shared';

export type RunStatusTransition = {
	allowed: boolean;
	changed: boolean;
	reason?: string;
};

const TERMINAL_STATUSES = new Set<RunStatus>(['completed', 'failed', 'cancelled']);

const ALLOWED_TRANSITIONS: Record<RunStatus, Set<RunStatus>> = {
	queued: new Set(['injecting', 'running', 'cancelled']),
	launched: new Set(['running', 'cancelled']),
	injecting: new Set(['running', 'failed', 'cancelled']),
	running: new Set(['awaiting_permission', 'completed', 'failed', 'cancelled']),
	awaiting_permission: new Set(['running', 'completed', 'failed', 'cancelled']),
	completed: new Set(),
	failed: new Set(),
	cancelled: new Set(),
};

export function transitionRunStatus(from: RunStatus, to: RunStatus): RunStatusTransition {
	if (from === to) return { allowed: true, changed: false };
	if (TERMINAL_STATUSES.has(from)) {
		return {
			allowed: false,
			changed: false,
			reason: 'terminal_status_is_absorbing',
		};
	}

	const allowed = ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
	if (!allowed) {
		return { allowed: false, changed: false, reason: 'invalid_transition' };
	}

	return { allowed: true, changed: true };
}
