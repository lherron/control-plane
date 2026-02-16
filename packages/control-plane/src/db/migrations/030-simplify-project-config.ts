import type { Database } from 'bun:sqlite';

type SqliteDatabase = InstanceType<typeof Database>;

export const migration030 = {
	version: 30,
	description:
		'Simplify project config: add persona_json, migrate aspTarget into session_backend_json',
	up: (db: SqliteDatabase) => {
		// Step 1: Add singular persona column
		db.exec('ALTER TABLE projects ADD COLUMN persona_json TEXT');

		// Step 2: Migrate persona data (master preferred, fallback to blaster)
		db.exec(`
			UPDATE projects
			SET persona_json = json_extract(personas_json, '$.master')
			WHERE personas_json IS NOT NULL
			  AND json_extract(personas_json, '$.master') IS NOT NULL
		`);

		db.exec(`
			UPDATE projects
			SET persona_json = json_extract(personas_json, '$.blaster')
			WHERE persona_json IS NULL
			  AND personas_json IS NOT NULL
			  AND json_extract(personas_json, '$.blaster') IS NOT NULL
		`);

		// Step 3: Backfill session_backend_json for rows that have aspTarget but NO backend.
		// Only targets NULL backends — never overwrites existing mock/playback backends.
		// Harness default matches CP_SESSION_HARNESS env var fallback (currently 'agent-sdk').
		db.exec(`
			UPDATE projects
			SET session_backend_json = json_object(
			  'kind', 'asp',
			  'harness', 'agent-sdk',
			  'aspTarget', json_extract(asp_target_json, '$.targetName')
			)
			WHERE asp_target_json IS NOT NULL
			  AND session_backend_json IS NULL
		`);

		// Step 4: Migrate aspTarget into existing ASP backends that don't already have it
		db.exec(`
			UPDATE projects
			SET session_backend_json = json_set(
			  session_backend_json,
			  '$.aspTarget',
			  json_extract(asp_target_json, '$.targetName')
			)
			WHERE asp_target_json IS NOT NULL
			  AND session_backend_json IS NOT NULL
			  AND json_extract(session_backend_json, '$.kind') = 'asp'
			  AND json_extract(session_backend_json, '$.aspTarget') IS NULL
		`);

		// Note: Legacy columns are NOT nulled here — that happens in migration 031
		// after all consumers have been switched to the new fields.
	},
};
