/**
 * WorkItemLocksRepositoryDb: SQLite-backed work item lock storage.
 */

import { randomUUID } from 'node:crypto';
import type {
	RunId,
	SessionId,
	WorkItemId,
	WorkItemLock,
	WorkItemLockId,
	WorkItemLockMode,
	WorkItemLockResource,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type {
	CreateWorkItemLockOptions,
	IWorkItemLocksRepository,
	UpdateWorkItemLockOptions,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface WorkItemLockRow {
	lock_id: string;
	work_item_id: string;
	resource: string;
	mode: string;
	holder_run_id: string | null;
	holder_session_id: string | null;
	acquired_at: number;
	expires_at: number;
	released_at: number | null;
	meta_json: string | null;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToLock(row: WorkItemLockRow): WorkItemLock {
	return {
		lockId: row.lock_id as WorkItemLockId,
		workItemId: row.work_item_id as WorkItemId,
		resource: row.resource as WorkItemLockResource,
		mode: row.mode as WorkItemLockMode,
		holderRunId: row.holder_run_id ? (row.holder_run_id as RunId) : undefined,
		holderSessionId: row.holder_session_id ? (row.holder_session_id as SessionId) : undefined,
		acquiredAt: row.acquired_at,
		expiresAt: row.expires_at,
		releasedAt: row.released_at ?? undefined,
		meta: row.meta_json ? (JSON.parse(row.meta_json) as Record<string, unknown>) : undefined,
	};
}

// =============================================================================
// WorkItemLocksRepositoryDb Class
// =============================================================================

export class WorkItemLocksRepositoryDb implements IWorkItemLocksRepository {
	constructor(private readonly db: SqliteDatabase) {}

	getLock(lockId: WorkItemLockId): WorkItemLock | null {
		const row = this.db.prepare('SELECT * FROM work_item_locks WHERE lock_id = ?').get(lockId) as
			| WorkItemLockRow
			| undefined;
		return row ? rowToLock(row) : null;
	}

	listLocks(options?: {
		workItemId?: WorkItemId;
		resource?: WorkItemLockResource;
		onlyActive?: boolean;
		holderRunId?: RunId;
		limit?: number;
	}): WorkItemLock[] {
		const conditions: string[] = [];
		const params: (string | number)[] = [];

		if (options?.workItemId) {
			conditions.push('work_item_id = ?');
			params.push(options.workItemId);
		}
		if (options?.resource) {
			conditions.push('resource = ?');
			params.push(options.resource);
		}
		if (options?.holderRunId) {
			conditions.push('holder_run_id = ?');
			params.push(options.holderRunId);
		}
		if (options?.onlyActive !== false) {
			conditions.push('released_at IS NULL');
		}

		let sql = 'SELECT * FROM work_item_locks';
		if (conditions.length > 0) {
			sql += ` WHERE ${conditions.join(' AND ')}`;
		}
		sql += ' ORDER BY acquired_at DESC';

		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as WorkItemLockRow[];
		return rows.map(rowToLock);
	}

	createLock(options: CreateWorkItemLockOptions): WorkItemLock {
		const lockId = randomUUID() as WorkItemLockId;
		const acquiredAt = options.acquiredAt ?? Date.now();

		this.db
			.prepare(
				`
			INSERT INTO work_item_locks (
				lock_id, work_item_id, resource, mode,
				holder_run_id, holder_session_id,
				acquired_at, expires_at, released_at, meta_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
		`,
			)
			.run(
				lockId,
				options.workItemId,
				options.resource,
				options.mode,
				options.holderRunId ?? null,
				options.holderSessionId ?? null,
				acquiredAt,
				options.expiresAt,
				options.meta ? JSON.stringify(options.meta) : null,
			);

		log.info('work_item_lock.created', {
			message: 'Work item lock created',
			data: { workItemId: options.workItemId, lockId },
		});

		const created = this.getLock(lockId);
		if (!created) {
			throw new Error('Failed to retrieve created work item lock');
		}
		return created;
	}

	updateLock(lockId: WorkItemLockId, patch: UpdateWorkItemLockOptions): WorkItemLock {
		const updates: string[] = [];
		const params: (string | number | null)[] = [];

		if (patch.holderRunId !== undefined) {
			updates.push('holder_run_id = ?');
			params.push(patch.holderRunId ?? null);
		}
		if (patch.holderSessionId !== undefined) {
			updates.push('holder_session_id = ?');
			params.push(patch.holderSessionId ?? null);
		}
		if (patch.expiresAt !== undefined) {
			updates.push('expires_at = ?');
			params.push(patch.expiresAt);
		}
		if (patch.releasedAt !== undefined) {
			updates.push('released_at = ?');
			params.push(patch.releasedAt ?? null);
		}
		if (patch.meta !== undefined) {
			updates.push('meta_json = ?');
			params.push(patch.meta ? JSON.stringify(patch.meta) : null);
		}

		if (updates.length > 0) {
			params.push(lockId);
			this.db
				.prepare(`UPDATE work_item_locks SET ${updates.join(', ')} WHERE lock_id = ?`)
				.run(...params);
		}

		const updated = this.getLock(lockId);
		if (!updated) {
			throw new Error(`Work item lock not found: ${lockId}`);
		}
		return updated;
	}

	releaseLock(lockId: WorkItemLockId, releasedAt?: number): WorkItemLock {
		const updated = this.updateLock(lockId, { releasedAt: releasedAt ?? Date.now() });

		log.info('work_item_lock.released', {
			message: 'Work item lock released',
			data: { lockId },
		});

		return updated;
	}

	deleteLock(lockId: WorkItemLockId): boolean {
		const result = this.db.prepare('DELETE FROM work_item_locks WHERE lock_id = ?').run(lockId);
		if (result.changes > 0) {
			log.info('work_item_lock.deleted', {
				message: 'Work item lock deleted',
				data: { lockId },
			});
			return true;
		}
		return false;
	}
}
