/**
 * ProjectRosterRepositoryDb: SQLite-backed project roster storage.
 *
 * Stores project-scoped roster JSON with transactional updates.
 * Supports lifecycle callbacks for roster changes (used by AgentchatBridge).
 */

import type { Database } from 'bun:sqlite';
import type { ProjectId, WorkItemRosterV1 } from '@lherron/shared';
import { createProjectRoster } from '../../project-roster.js';
import type {
	IProjectRosterRepository,
	ProjectRosterCallbacks,
	ProjectRosterUpdateResult,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

interface ProjectRosterRow {
	project_id: string;
	roster_json: string;
	created_at: number;
	updated_at: number;
}

function rowToRoster(row: ProjectRosterRow): WorkItemRosterV1 {
	return JSON.parse(row.roster_json) as WorkItemRosterV1;
}

export class ProjectRosterRepositoryDb implements IProjectRosterRepository {
	private callbacks: ProjectRosterCallbacks = {};

	constructor(private readonly db: SqliteDatabase) {}

	/**
	 * Set callbacks for roster lifecycle events.
	 * Called after roster changes to enable AgentchatBridge sync.
	 */
	setCallbacks(callbacks: ProjectRosterCallbacks): void {
		this.callbacks = callbacks;
	}

	getRoster(projectId: ProjectId): WorkItemRosterV1 | null {
		const row = this.db
			.prepare('SELECT roster_json FROM project_rosters WHERE project_id = ?')
			.get(projectId) as Pick<ProjectRosterRow, 'roster_json'> | undefined;
		return row ? (JSON.parse(row.roster_json) as WorkItemRosterV1) : null;
	}

	withRoster<T>(
		projectId: ProjectId,
		options: { createIfMissing?: boolean; now?: number },
		updater: (roster: WorkItemRosterV1, created: boolean) => { roster: WorkItemRosterV1; value: T },
	): ProjectRosterUpdateResult<T> | null {
		const now = options.now ?? Date.now();

		this.db.exec('BEGIN IMMEDIATE');
		try {
			const row = this.db
				.prepare(
					'SELECT project_id, roster_json, created_at, updated_at FROM project_rosters WHERE project_id = ?',
				)
				.get(projectId) as ProjectRosterRow | undefined;

			if (!row) {
				if (!options.createIfMissing) {
					this.db.exec('ROLLBACK');
					return null;
				}

				const initial = createProjectRoster(now);
				const { roster, value } = updater(initial, true);
				const createdAt = roster.createdAt ?? now;
				const updatedAt = roster.updatedAt ?? now;

				this.db
					.prepare(
						`
						INSERT INTO project_rosters (project_id, roster_json, created_at, updated_at)
						VALUES (?, ?, ?, ?)
					`,
					)
					.run(projectId, JSON.stringify(roster), createdAt, updatedAt);

				this.db.exec('COMMIT');

				// Invoke callback after successful commit (lifecycle hook for AgentchatBridge)
				this.callbacks.onRosterChanged?.(projectId, roster);

				return { roster, created: true, value };
			}

			const existing = rowToRoster(row);
			const { roster, value } = updater(existing, false);
			const updatedAt = roster.updatedAt ?? now;

			this.db
				.prepare('UPDATE project_rosters SET roster_json = ?, updated_at = ? WHERE project_id = ?')
				.run(JSON.stringify(roster), updatedAt, projectId);

			this.db.exec('COMMIT');

			// Invoke callback after successful commit (lifecycle hook for AgentchatBridge)
			this.callbacks.onRosterChanged?.(projectId, roster);

			return { roster, created: false, value };
		} catch (err) {
			this.db.exec('ROLLBACK');
			throw err;
		}
	}
}
