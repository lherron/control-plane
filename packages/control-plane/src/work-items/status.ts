import type { Run, RunStatus, WorkItemLock, WorkItemStatus } from '@lherron/shared';

export const IN_FLIGHT_RUN_STATUSES = new Set<RunStatus>([
	'queued',
	'injecting',
	'launched',
	'running',
	'awaiting_permission',
]);

const RUN_KIND_PRIORITY = ['implement', 'triage', 'review', 'test', 'fix', 'coord'];
const DEFAULT_STALL_MS = 5 * 60_000;

function pickPrimaryKind(activeKinds: string[]): string | undefined {
	for (const kind of RUN_KIND_PRIORITY) {
		if (activeKinds.includes(kind)) return kind;
	}
	return activeKinds[0];
}

function hasLockConflict(locks: WorkItemLock[]): boolean {
	if (locks.length <= 1) return false;
	const byResource = new Map<string, WorkItemLock[]>();
	for (const lock of locks) {
		const list = byResource.get(lock.resource) ?? [];
		list.push(lock);
		byResource.set(lock.resource, list);
	}
	for (const locksForResource of byResource.values()) {
		if (locksForResource.length <= 1) continue;
		const hasExclusive = locksForResource.some((lock) => lock.mode === 'exclusive');
		if (hasExclusive) return true;
	}
	return false;
}

export function deriveWorkItemStatus(options: {
	workItemId: string;
	runs: Run[];
	locks: WorkItemLock[];
	now?: number;
	stallMs?: number;
}): WorkItemStatus {
	const activeRuns = options.runs.filter(
		(run) => run.workItemId === options.workItemId && IN_FLIGHT_RUN_STATUSES.has(run.status),
	);
	const activeKinds = [...new Set(activeRuns.map((run) => run.kind).filter(Boolean))] as string[];
	const primary = pickPrimaryKind(activeKinds);
	const secondary = primary ? activeKinds.filter((kind) => kind !== primary) : activeKinds;
	const now = options.now ?? Date.now();
	const stallMs = options.stallMs ?? DEFAULT_STALL_MS;
	const needsAttention = activeRuns.some((run) => run.status === 'awaiting_permission');
	const stalled = activeRuns.some(
		(run) => run.lastHeartbeatAt !== undefined && now - run.lastHeartbeatAt > stallMs,
	);

	return {
		phase: {
			primary,
			secondary: secondary.length > 0 ? secondary : undefined,
			activeKinds,
		},
		alerts: {
			needsAttention,
			stalled,
			lockConflict: hasLockConflict(options.locks),
		},
	};
}
