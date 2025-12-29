import type { ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

/**
 * User preference value (stored as JSON-serializable data).
 */
export type PreferenceValue = string | number | boolean | null;

/**
 * Stored preference with metadata.
 */
export interface StoredPreference {
	key: string;
	value: PreferenceValue;
	updatedAt: number;
}

/**
 * In-memory preference store for user preferences.
 * Preferences are stored per-project.
 *
 * TODO: Persist to disk for durability across restarts.
 */
export class PreferenceStore {
	// Map: projectId -> Map<key, StoredPreference>
	private readonly prefs = new Map<ProjectId, Map<string, StoredPreference>>();

	/**
	 * Get a preference for a project.
	 */
	get(projectId: ProjectId, key: string): StoredPreference | null {
		const projectPrefs = this.prefs.get(projectId);
		if (!projectPrefs) return null;
		return projectPrefs.get(key) ?? null;
	}

	/**
	 * Set a preference for a project.
	 */
	set(projectId: ProjectId, key: string, value: PreferenceValue): void {
		let projectPrefs = this.prefs.get(projectId);
		if (!projectPrefs) {
			projectPrefs = new Map();
			this.prefs.set(projectId, projectPrefs);
		}

		if (value === null) {
			// null clears the preference
			projectPrefs.delete(key);
			log.info('preference.cleared', {
				message: 'Preference cleared',
				trace: { projectId },
				data: { key },
			});
		} else {
			projectPrefs.set(key, {
				key,
				value,
				updatedAt: Date.now(),
			});
			log.info('preference.set', {
				message: 'Preference set',
				trace: { projectId },
				data: { key, value },
			});
		}
	}

	/**
	 * List all preferences for a project.
	 */
	list(projectId: ProjectId): StoredPreference[] {
		const projectPrefs = this.prefs.get(projectId);
		if (!projectPrefs) return [];
		return Array.from(projectPrefs.values());
	}

	/**
	 * Clear all preferences for a project.
	 */
	clear(projectId: ProjectId): void {
		this.prefs.delete(projectId);
		log.info('preference.all_cleared', {
			message: 'All preferences cleared for project',
			trace: { projectId },
		});
	}
}
