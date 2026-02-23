import type { Database } from 'bun:sqlite';
import type { Logger } from '@lherron/shared';
import { migration001 } from './001-core.js';
import { migration002 } from './002-projects.js';
import { migration003 } from './003-project-code.js';
import { migration004 } from './004-bindings.js';
import { migration005 } from './005-sessions.js';
import { migration006 } from './006-runs.js';
import { migration007 } from './007-recordings.js';
import { migration008 } from './008-session-outputs.js';
import { migration009 } from './009-wrkq-actors.js';
import { migration010 } from './010-wrkq-index.js';
import { migration011 } from './011-skill-catalog.js';
import { migration012 } from './012-hook-catalog.js';
import { migration013 } from './013-tool-catalog.js';
import { migration014 } from './014-preferences.js';
import { migration015 } from './015-media.js';
import { migration016 } from './016-work-items.js';
import { migration017 } from './017-extend-runs.js';
import { migration018 } from './018-session-workitem.js';
import { migration019 } from './019-harness-session-id.js';
import { migration020 } from './020-backend-kind-asp.js';
import { migration021 } from './021-asp-target-simplify.js';
import { migration022 } from './022-session-role-name.js';
import { migration023 } from './023-work-item-roster.js';
import { migration024 } from './024-project-rosters.js';
import { migration025 } from './025-specs.js';
import { migration026 } from './026-agentchat.js';
import { migration027 } from './027-run-events.js';
import { migration028 } from './028-ralph.js';
import { migration029 } from './029-cp-session-runtime-model.js';
import { migration030 } from './030-simplify-project-config.js';
import { migration031 } from './031-drop-legacy-project-columns.js';
import { migration032 } from './032-binding-verbose.js';
import { migration033 } from './033-binding-agent-id.js';
import { migration034 } from './034-cron-heartbeat.js';

type SqliteDatabase = InstanceType<typeof Database>;

export interface Migration {
	version: number;
	description: string;
	up: (db: SqliteDatabase) => void;
}

export const migrations: Migration[] = [
	migration001,
	migration002,
	migration003,
	migration004,
	migration005,
	migration006,
	migration007,
	migration008,
	migration009,
	migration010,
	migration011,
	migration012,
	migration013,
	migration014,
	migration015,
	migration016,
	migration017,
	migration018,
	migration019,
	migration020,
	migration021,
	migration022,
	migration023,
	migration024,
	migration025,
	migration026,
	migration027,
	migration028,
	migration029,
	migration030,
	migration031,
	migration032,
	migration033,
	migration034,
];

function hasMigrationsTable(db: SqliteDatabase): boolean {
	const row = db
		.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`)
		.get();
	return Boolean(row);
}

function readAppliedVersions(db: SqliteDatabase): Set<number> {
	if (!hasMigrationsTable(db)) return new Set();
	const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
		version: number;
	}>;
	return new Set(rows.map((row) => row.version));
}

function updateUserVersion(db: SqliteDatabase, version: number): void {
	db.exec(`PRAGMA user_version = ${version}`);
}

export function runMigrations(db: SqliteDatabase, logger?: Logger): void {
	const appliedVersions = readAppliedVersions(db);
	const pending = migrations
		.slice()
		.sort((a, b) => a.version - b.version)
		.filter((migration) => !appliedVersions.has(migration.version));

	if (pending.length === 0) {
		const latest = Math.max(0, ...appliedVersions);
		if (latest > 0) updateUserVersion(db, latest);
		return;
	}

	for (const migration of pending) {
		logger?.info('cp.db.migration.start', {
			message: 'Applying SQLite migration',
			data: { version: migration.version, description: migration.description },
		});

		const appliedAt = Date.now();
		db.exec('BEGIN IMMEDIATE');
		try {
			migration.up(db);
			db.prepare(
				'INSERT INTO schema_migrations (version, applied_at, description) VALUES (?, ?, ?)',
			).run(migration.version, appliedAt, migration.description);
			updateUserVersion(db, migration.version);
			db.exec('COMMIT');
		} catch (err) {
			db.exec('ROLLBACK');
			logger?.error('cp.db.migration.failed', {
				message: 'SQLite migration failed',
				data: {
					version: migration.version,
					description: migration.description,
					error: err instanceof Error ? err.message : String(err),
				},
			});
			throw err;
		}
	}
}
