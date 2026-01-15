import type {
	RunId,
	SessionId,
	WorkItemId,
	WorkItemLock,
	WorkItemLockId,
	WorkItemLockMode,
	WorkItemLockRequest,
	WorkItemLockResource,
} from '@lherron/shared';
import type { IWorkItemLocksRepository } from '../repository-interfaces.js';

export class WorkItemLockConflictError extends Error {
	constructor(
		message: string,
		public readonly resource: WorkItemLockResource,
		public readonly mode: WorkItemLockMode,
		public readonly conflicts: WorkItemLock[],
	) {
		super(message);
		this.name = 'WorkItemLockConflictError';
	}
}

export class WorkItemLockNotFoundError extends Error {
	constructor(lockId: WorkItemLockId) {
		super(`Work item lock not found: ${lockId}`);
		this.name = 'WorkItemLockNotFoundError';
	}
}

export type AcquireWorkItemLockOptions = {
	workItemId: WorkItemId;
	resource: WorkItemLockResource;
	mode: WorkItemLockMode;
	holderRunId?: RunId;
	holderSessionId?: SessionId;
	ttlMs?: number;
	meta?: Record<string, unknown>;
};

export class WorkItemLockManager {
	private readonly defaultTtlMs: number;

	constructor(
		private readonly deps: {
			locks: IWorkItemLocksRepository;
			now?: () => number;
			defaultTtlMs?: number;
		},
	) {
		this.defaultTtlMs = deps.defaultTtlMs ?? 5 * 60_000;
	}

	listActiveLocks(options: {
		workItemId: WorkItemId;
		resource?: WorkItemLockResource;
		holderRunId?: RunId;
	}): WorkItemLock[] {
		return this.collectActiveLocks(options.workItemId, options.resource, options.holderRunId);
	}

	acquireLock(options: AcquireWorkItemLockOptions): WorkItemLock {
		const now = this.now();
		const ttlMs = options.ttlMs ?? this.defaultTtlMs;
		const active = this.collectActiveLocks(options.workItemId, options.resource);

		const existing = active.find(
			(lock) =>
				lock.holderRunId === options.holderRunId &&
				lock.holderSessionId === options.holderSessionId,
		);
		if (existing) {
			if (existing.mode !== options.mode) {
				throw new WorkItemLockConflictError(
					'Work item lock mode mismatch for existing holder',
					options.resource,
					options.mode,
					[existing],
				);
			}
			if (ttlMs > 0) {
				return this.deps.locks.updateLock(existing.lockId, { expiresAt: now + ttlMs });
			}
			return existing;
		}

		if (!this.isCompatible(options.mode, active)) {
			throw new WorkItemLockConflictError(
				'Work item lock conflict',
				options.resource,
				options.mode,
				active,
			);
		}

		return this.deps.locks.createLock({
			workItemId: options.workItemId,
			resource: options.resource,
			mode: options.mode,
			holderRunId: options.holderRunId,
			holderSessionId: options.holderSessionId,
			expiresAt: now + ttlMs,
			meta: options.meta,
		});
	}

	acquireLocks(options: {
		workItemId: WorkItemId;
		requests: WorkItemLockRequest[];
		holderRunId?: RunId;
		holderSessionId?: SessionId;
		ttlMs?: number;
		meta?: Record<string, unknown>;
	}): WorkItemLock[] {
		if (options.requests.length === 0) return [];
		const ordered = [...options.requests].sort((a, b) => a.resource.localeCompare(b.resource));
		const acquired: WorkItemLock[] = [];

		try {
			for (const request of ordered) {
				acquired.push(
					this.acquireLock({
						workItemId: options.workItemId,
						resource: request.resource,
						mode: request.mode,
						holderRunId: options.holderRunId,
						holderSessionId: options.holderSessionId,
						ttlMs: options.ttlMs,
						meta: options.meta,
					}),
				);
			}
		} catch (err) {
			for (const lock of acquired) {
				this.deps.locks.releaseLock(lock.lockId);
			}
			throw err;
		}

		return acquired;
	}

	renewLock(lockId: WorkItemLockId, ttlMs?: number): WorkItemLock {
		const lock = this.deps.locks.getLock(lockId);
		if (!lock) {
			throw new WorkItemLockNotFoundError(lockId);
		}
		if (lock.releasedAt) {
			throw new WorkItemLockConflictError(
				'Work item lock already released',
				lock.resource,
				lock.mode,
				[lock],
			);
		}
		const now = this.now();
		const nextTtl = ttlMs ?? this.defaultTtlMs;
		return this.deps.locks.updateLock(lockId, { expiresAt: now + nextTtl });
	}

	releaseLock(lockId: WorkItemLockId, releasedAt?: number): WorkItemLock {
		return this.deps.locks.releaseLock(lockId, releasedAt ?? this.now());
	}

	releaseLocks(lockIds: WorkItemLockId[], releasedAt?: number): WorkItemLock[] {
		return lockIds.map((lockId) => this.releaseLock(lockId, releasedAt));
	}

	private isCompatible(requested: WorkItemLockMode, active: WorkItemLock[]): boolean {
		if (requested === 'exclusive') {
			return active.length === 0;
		}
		return active.every((lock) => lock.mode === 'shared');
	}

	private collectActiveLocks(
		workItemId: WorkItemId,
		resource?: WorkItemLockResource,
		holderRunId?: RunId,
	): WorkItemLock[] {
		const now = this.now();
		const locks = this.deps.locks.listLocks({ workItemId, resource, holderRunId });
		const active: WorkItemLock[] = [];

		for (const lock of locks) {
			if (lock.expiresAt <= now) {
				this.deps.locks.releaseLock(lock.lockId, now);
				continue;
			}
			active.push(lock);
		}

		return active;
	}

	private now(): number {
		return this.deps.now ? this.deps.now() : Date.now();
	}
}
