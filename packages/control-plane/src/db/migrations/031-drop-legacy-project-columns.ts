import type Database from 'better-sqlite3';

type SqliteDatabase = InstanceType<typeof Database>;

export const migration031 = {
	version: 31,
	description: 'Null legacy project config columns after simplification migration',
	up: (db: SqliteDatabase) => {
		db.exec(`
			UPDATE projects
			SET
				sidecar_json = NULL,
				agent_spaces_json = NULL,
				asp_target_json = NULL,
				personas_json = NULL,
				wrkq_db_path = NULL
		`);
	},
};
