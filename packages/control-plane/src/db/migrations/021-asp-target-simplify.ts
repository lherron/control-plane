import type { Migration } from './index.js';

/**
 * Migration 021: Simplify aspTarget structure
 *
 * Changes the asp_target_json column from:
 * { "projectPath": "...", "target": "..." }
 * to:
 * { "targetName": "..." }
 *
 * The projectPath field is removed since it should always be derived from project.rootDir.
 */
export const migration021: Migration = {
	version: 21,
	description: 'simplify asp_target to targetName only',
	up(db) {
		// Update asp_target_json to use new simplified format
		// Extract the 'target' field and rename it to 'targetName'
		db.exec(`
			UPDATE projects
			SET asp_target_json = json_object('targetName', json_extract(asp_target_json, '$.target'))
			WHERE asp_target_json IS NOT NULL
			  AND json_extract(asp_target_json, '$.target') IS NOT NULL;
		`);
	},
};
