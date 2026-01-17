/**
 * WorkItemRepositoryDb: SQLite-backed implementation of work item storage.
 *
 * Work items bind WRKQ tasks to control-plane coordination state.
 */

import { randomUUID } from 'node:crypto';
import type {
	ProjectId,
	RunId,
	TaskState,
	WorkItem,
	WorkItemId,
	WorkItemSourceKind,
	WorkItemSourceRef,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type {
	CreateWorkItemOptions,
	IWorkItemRepository,
	UpdateWorkItemOptions,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface WorkItemRow {
	work_item_id: string;
	project_id: string;
	source_kind: string;
	source_ref_json: string;
	task_state_cache: string | null;
	task_etag_cache: number | null;
	task_updated_at_ms_cache: number | null;
	policy_json: string;
	blackboard_json: string | null;
	roster_json: string | null;
	coordinator_run_id: string | null;
	created_at: number;
	updated_at: number;
	last_activity_at: number | null;
	archived_at: number | null;
}

// =============================================================================
// Helper Functions
// =============================================================================

function normalizeSourceRef(sourceRef: WorkItemSourceRef): WorkItemSourceRef {
	return {
		dbPath: sourceRef.dbPath,
		taskUuid: sourceRef.taskUuid,
		taskId: sourceRef.taskId,
		path: sourceRef.path,
	};
}

function sourceRefToJson(sourceRef: WorkItemSourceRef): string {
	return JSON.stringify(normalizeSourceRef(sourceRef));
}

function rowToWorkItem(row: WorkItemRow): WorkItem {
	return {
		workItemId: row.work_item_id as WorkItemId,
		projectId: row.project_id as ProjectId,
		sourceKind: row.source_kind as WorkItemSourceKind,
		sourceRef: JSON.parse(row.source_ref_json) as WorkItemSourceRef,
		taskStateCache: row.task_state_cache ? (row.task_state_cache as TaskState) : undefined,
		taskEtagCache: row.task_etag_cache ?? undefined,
		taskUpdatedAtMsCache: row.task_updated_at_ms_cache ?? undefined,
		policy: JSON.parse(row.policy_json) as Record<string, unknown>,
		blackboard: row.blackboard_json
			? (JSON.parse(row.blackboard_json) as Record<string, unknown>)
			: undefined,
		roster: row.roster_json
			? (JSON.parse(row.roster_json) as WorkItem['roster'])
			: undefined,
		coordinatorRunId: row.coordinator_run_id ? (row.coordinator_run_id as RunId) : undefined,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		lastActivityAt: row.last_activity_at ?? undefined,
		archivedAt: row.archived_at ?? undefined,
	};
}

// =============================================================================
// WorkItemRepositoryDb Class
// =============================================================================

export class WorkItemRepositoryDb implements IWorkItemRepository {
	constructor(private readonly db: SqliteDatabase) {}

	getWorkItem(workItemId: WorkItemId): WorkItem | null {
		const row = this.db
			.prepare('SELECT * FROM work_items WHERE work_item_id = ?')
			.get(workItemId) as WorkItemRow | undefined;
		return row ? rowToWorkItem(row) : null;
	}

	getWorkItemBySource(options: {
		sourceKind: WorkItemSourceKind;
		sourceRef: WorkItemSourceRef;
		projectId?: ProjectId;
	}): WorkItem | null {
		const sourceRefJson = sourceRefToJson(options.sourceRef);
		const conditions = ['source_kind = ?', 'source_ref_json = ?'];
		const params: (string | number)[] = [options.sourceKind, sourceRefJson];

		if (options.projectId) {
			conditions.push('project_id = ?');
			params.push(options.projectId);
		}

		const row = this.db
			.prepare(`SELECT * FROM work_items WHERE ${conditions.join(' AND ')}`)
			.get(...params) as WorkItemRow | undefined;

		return row ? rowToWorkItem(row) : null;
	}

	listWorkItems(options?: {
		projectId?: ProjectId;
		sourceKind?: WorkItemSourceKind;
		includeArchived?: boolean;
		limit?: number;
	}): WorkItem[] {
		const conditions: string[] = [];
		const params: (string | number)[] = [];

		if (options?.projectId) {
			conditions.push('project_id = ?');
			params.push(options.projectId);
		}
		if (options?.sourceKind) {
			conditions.push('source_kind = ?');
			params.push(options.sourceKind);
		}
		if (!options?.includeArchived) {
			conditions.push('archived_at IS NULL');
		}

		let sql = 'SELECT * FROM work_items';
		if (conditions.length > 0) {
			sql += ` WHERE ${conditions.join(' AND ')}`;
		}
		sql += ' ORDER BY updated_at DESC';

		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as WorkItemRow[];
		return rows.map(rowToWorkItem);
	}

	createWorkItem(options: CreateWorkItemOptions): WorkItem {
		const now = options.createdAt ?? Date.now();
		const workItemId = options.workItemId ?? randomUUID();
		const sourceRefJson = sourceRefToJson(options.sourceRef);

		this.db
			.prepare(
				`
			INSERT INTO work_items (
				work_item_id, project_id, source_kind, source_ref_json,
				task_state_cache, task_etag_cache, task_updated_at_ms_cache,
				policy_json, blackboard_json, roster_json, coordinator_run_id,
				created_at, updated_at, last_activity_at, archived_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				workItemId,
				options.projectId,
				options.sourceKind,
				sourceRefJson,
				options.taskStateCache ?? null,
				options.taskEtagCache ?? null,
				options.taskUpdatedAtMsCache ?? null,
				JSON.stringify(options.policy),
				options.blackboard ? JSON.stringify(options.blackboard) : null,
				options.roster ? JSON.stringify(options.roster) : null,
				options.coordinatorRunId ?? null,
				now,
				now,
				options.lastActivityAt ?? null,
				options.archivedAt ?? null,
			);

		log.info('work_item.created', {
			message: 'Work item created',
			trace: { projectId: options.projectId },
			data: { workItemId },
		});

		const created = this.getWorkItem(workItemId);
		if (!created) {
			throw new Error('Failed to retrieve created work item');
		}
		return created;
	}

	updateWorkItem(workItemId: WorkItemId, patch: UpdateWorkItemOptions): WorkItem {
		const updates: string[] = [];
		const params: (string | number | null)[] = [];

		if (patch.policy !== undefined) {
			updates.push('policy_json = ?');
			params.push(JSON.stringify(patch.policy));
		}
		if (patch.blackboard !== undefined) {
			updates.push('blackboard_json = ?');
			params.push(patch.blackboard ? JSON.stringify(patch.blackboard) : null);
		}
		if (patch.roster !== undefined) {
			updates.push('roster_json = ?');
			params.push(patch.roster ? JSON.stringify(patch.roster) : null);
		}
		if (patch.taskStateCache !== undefined) {
			updates.push('task_state_cache = ?');
			params.push(patch.taskStateCache ?? null);
		}
		if (patch.taskEtagCache !== undefined) {
			updates.push('task_etag_cache = ?');
			params.push(patch.taskEtagCache ?? null);
		}
		if (patch.taskUpdatedAtMsCache !== undefined) {
			updates.push('task_updated_at_ms_cache = ?');
			params.push(patch.taskUpdatedAtMsCache ?? null);
		}
		if (patch.coordinatorRunId !== undefined) {
			updates.push('coordinator_run_id = ?');
			params.push(patch.coordinatorRunId ?? null);
		}
		if (patch.lastActivityAt !== undefined) {
			updates.push('last_activity_at = ?');
			params.push(patch.lastActivityAt ?? null);
		}
		if (patch.archivedAt !== undefined) {
			updates.push('archived_at = ?');
			params.push(patch.archivedAt ?? null);
		}

		const updatedAt = patch.updatedAt ?? Date.now();
		updates.push('updated_at = ?');
		params.push(updatedAt);

		params.push(workItemId);

		this.db
			.prepare(`UPDATE work_items SET ${updates.join(', ')} WHERE work_item_id = ?`)
			.run(...params);

		log.info('work_item.updated', {
			message: 'Work item updated',
			data: { workItemId },
		});

		const updated = this.getWorkItem(workItemId);
		if (!updated) {
			throw new Error(`Work item not found: ${workItemId}`);
		}
		return updated;
	}
}
