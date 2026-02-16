/**
 * PreferenceStoreDb: SQLite-backed implementation of user preference storage.
 *
 * This replaces the in-memory PreferenceStore for durability across restarts.
 * Preferences are stored per-project in the preferences table.
 *
 * Key behaviors:
 * - Composite primary key on (project_id, key)
 * - Setting value to null deletes the preference row
 * - Cascade delete when project is removed
 * - No import from legacy files (preferences start empty per spec)
 *
 * Resolves TODO at preference-store.ts:24: "Persist to disk for durability across restarts"
 */

import type { Database } from 'bun:sqlite';
import type { ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type {
	IPreferenceStore,
	PreferenceValue,
	StoredPreference,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface PreferenceRow {
	project_id: string;
	key: string;
	value_json: string;
	updated_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToPreference(row: PreferenceRow): StoredPreference {
	return {
		key: row.key,
		value: JSON.parse(row.value_json) as PreferenceValue,
		updatedAt: row.updated_at,
	};
}

// =============================================================================
// PreferenceStoreDb Class
// =============================================================================

export class PreferenceStoreDb implements IPreferenceStore {
	constructor(private readonly db: SqliteDatabase) {}

	/**
	 * Get a preference for a project.
	 */
	get(projectId: ProjectId, key: string): StoredPreference | null {
		const row = this.db
			.prepare('SELECT * FROM preferences WHERE project_id = ? AND key = ?')
			.get(projectId, key) as PreferenceRow | undefined;

		if (!row) return null;
		return rowToPreference(row);
	}

	/**
	 * List all preferences for a project.
	 */
	list(projectId: ProjectId): StoredPreference[] {
		const rows = this.db
			.prepare('SELECT * FROM preferences WHERE project_id = ? ORDER BY key')
			.all(projectId) as PreferenceRow[];

		return rows.map(rowToPreference);
	}

	/**
	 * Set a preference for a project.
	 * Setting value to null clears/deletes the preference.
	 */
	set(projectId: ProjectId, key: string, value: PreferenceValue): void {
		if (value === null) {
			// null clears the preference
			this.db
				.prepare('DELETE FROM preferences WHERE project_id = ? AND key = ?')
				.run(projectId, key);

			log.info('preference.cleared', {
				message: 'Preference cleared',
				trace: { projectId },
				data: { key },
			});
		} else {
			const now = Date.now();
			const valueJson = JSON.stringify(value);

			// Upsert the preference
			this.db
				.prepare(
					`
				INSERT INTO preferences (project_id, key, value_json, updated_at)
				VALUES (?, ?, ?, ?)
				ON CONFLICT (project_id, key) DO UPDATE SET
					value_json = excluded.value_json,
					updated_at = excluded.updated_at
			`,
				)
				.run(projectId, key, valueJson, now);

			log.info('preference.set', {
				message: 'Preference set',
				trace: { projectId },
				data: { key, value },
			});
		}
	}

	/**
	 * Clear all preferences for a project.
	 */
	clear(projectId: ProjectId): void {
		this.db.prepare('DELETE FROM preferences WHERE project_id = ?').run(projectId);

		log.info('preference.all_cleared', {
			message: 'All preferences cleared for project',
			trace: { projectId },
		});
	}
}
