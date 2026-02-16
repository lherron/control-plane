/**
 * WorkItemRoleBindingsRepositoryDb: SQLite-backed role bindings for work items.
 */

import type { Database } from 'bun:sqlite';
import type { WorkItemId, WorkItemRoleBinding, WorkItemRoleName } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type {
	IWorkItemRoleBindingsRepository,
	UpsertWorkItemRoleBindingOptions,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface WorkItemRoleRow {
	work_item_id: string;
	role_name: string;
	enabled: number;
	max_parallel: number | null;
	role_overrides_json: string | null;
	created_at: number;
	updated_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToRoleBinding(row: WorkItemRoleRow): WorkItemRoleBinding {
	return {
		workItemId: row.work_item_id as WorkItemId,
		roleName: row.role_name as WorkItemRoleName,
		enabled: row.enabled === 1,
		maxParallel: row.max_parallel ?? undefined,
		roleOverrides: row.role_overrides_json
			? (JSON.parse(row.role_overrides_json) as Record<string, unknown>)
			: undefined,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

// =============================================================================
// WorkItemRoleBindingsRepositoryDb Class
// =============================================================================

export class WorkItemRoleBindingsRepositoryDb implements IWorkItemRoleBindingsRepository {
	constructor(private readonly db: SqliteDatabase) {}

	listRoles(workItemId: WorkItemId): WorkItemRoleBinding[] {
		const rows = this.db
			.prepare('SELECT * FROM work_item_roles WHERE work_item_id = ? ORDER BY role_name')
			.all(workItemId) as WorkItemRoleRow[];
		return rows.map(rowToRoleBinding);
	}

	upsertRoleBinding(options: UpsertWorkItemRoleBindingOptions): WorkItemRoleBinding {
		const now = Date.now();
		const overridesJson = options.roleOverrides ? JSON.stringify(options.roleOverrides) : null;

		this.db
			.prepare(
				`
			INSERT INTO work_item_roles (
				work_item_id, role_name, enabled, max_parallel, role_overrides_json,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (work_item_id, role_name) DO UPDATE SET
				enabled = excluded.enabled,
				max_parallel = excluded.max_parallel,
				role_overrides_json = excluded.role_overrides_json,
				updated_at = excluded.updated_at
		`,
			)
			.run(
				options.workItemId,
				options.roleName,
				options.enabled ? 1 : 0,
				options.maxParallel ?? null,
				overridesJson,
				now,
				now,
			);

		log.info('work_item_role.upserted', {
			message: 'Work item role binding upserted',
			data: { workItemId: options.workItemId, roleName: options.roleName },
		});

		const row = this.db
			.prepare('SELECT * FROM work_item_roles WHERE work_item_id = ? AND role_name = ?')
			.get(options.workItemId, options.roleName) as WorkItemRoleRow | undefined;

		if (!row) {
			throw new Error('Failed to retrieve work item role binding');
		}
		return rowToRoleBinding(row);
	}

	removeRoleBinding(workItemId: WorkItemId, roleName: WorkItemRoleName): boolean {
		const result = this.db
			.prepare('DELETE FROM work_item_roles WHERE work_item_id = ? AND role_name = ?')
			.run(workItemId, roleName);

		if (result.changes > 0) {
			log.info('work_item_role.removed', {
				message: 'Work item role binding removed',
				data: { workItemId, roleName },
			});
			return true;
		}

		return false;
	}
}
