/**
 * CLI commands for SQLite database management.
 *
 * This module provides commands for database status:
 * - status: Show migration version, DB file size, WAL state, table counts
 */

import { existsSync, statSync } from 'node:fs';
import { type ControlPlaneConfig, loadConfig } from '../config.js';
import { migrations } from './migrations/index.js';
import { SqliteState, resolveStateDbPath, sqliteDbExists } from './sqlite-state.js';

// =============================================================================
// Status Command
// =============================================================================

interface DbStatus {
	dbPath: string;
	exists: boolean;
	fileSizeBytes: number | null;
	walSizeBytes: number | null;
	shmSizeBytes: number | null;
	journalMode: string;
	schemaVersion: number;
	appliedMigrations: Array<{
		version: number;
		description: string;
		appliedAt: number;
	}>;
	latestAvailableMigration: number;
	pendingMigrations: number;
	tableCounts: Record<string, number>;
}

function getFileSize(path: string): number | null {
	try {
		if (existsSync(path)) {
			return statSync(path).size;
		}
	} catch {
		// Ignore
	}
	return null;
}

export function getDbStatus(cfg: ControlPlaneConfig): DbStatus {
	const dbPath = resolveStateDbPath(cfg.stateDir, cfg.stateDbPath);
	const exists = sqliteDbExists(cfg.stateDir, cfg.stateDbPath);

	if (!exists) {
		return {
			dbPath,
			exists: false,
			fileSizeBytes: null,
			walSizeBytes: null,
			shmSizeBytes: null,
			journalMode: 'N/A',
			schemaVersion: 0,
			appliedMigrations: [],
			latestAvailableMigration:
				migrations.length > 0 ? Math.max(...migrations.map((m) => m.version)) : 0,
			pendingMigrations: migrations.length,
			tableCounts: {},
		};
	}

	const sqliteState = SqliteState.open({ stateDir: cfg.stateDir, dbPath: cfg.stateDbPath });
	const db = sqliteState.db;

	try {
		// File sizes
		const fileSizeBytes = getFileSize(dbPath);
		const walSizeBytes = getFileSize(`${dbPath}-wal`);
		const shmSizeBytes = getFileSize(`${dbPath}-shm`);

		// Journal mode
		const journalModeRow = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
		const journalMode = journalModeRow?.journal_mode ?? 'unknown';

		// Schema version
		const userVersionRow = db.prepare('PRAGMA user_version').get() as { user_version: number };
		const schemaVersion = userVersionRow?.user_version ?? 0;

		// Applied migrations
		const appliedMigrations = db
			.prepare('SELECT version, description, applied_at FROM schema_migrations ORDER BY version')
			.all() as Array<{ version: number; description: string; applied_at: number }>;

		const appliedVersions = new Set(appliedMigrations.map((m) => m.version));
		const latestAvailableMigration =
			migrations.length > 0 ? Math.max(...migrations.map((m) => m.version)) : 0;
		const pendingMigrations = migrations.filter((m) => !appliedVersions.has(m.version)).length;

		// Table counts
		const tables = [
			'projects',
			'bindings',
			'project_rosters',
			'sessions',
			'runs',
			'recordings',
			'session_outputs',
			'wrkq_actors',
			'wrkq_index_projects',
			'wrkq_index_tasks',
			'wrkq_index_containers',
			'skill_catalog',
			'skill_resources',
			'hook_catalog',
			'tool_catalog',
			'preferences',
			'media',
		];

		const tableCounts: Record<string, number> = {};
		for (const table of tables) {
			try {
				const row = db.prepare(`SELECT COUNT(*) as count FROM ${table}`).get() as { count: number };
				tableCounts[table] = row.count;
			} catch {
				tableCounts[table] = -1; // Table doesn't exist
			}
		}

		return {
			dbPath,
			exists: true,
			fileSizeBytes,
			walSizeBytes,
			shmSizeBytes,
			journalMode,
			schemaVersion,
			appliedMigrations: appliedMigrations.map((m) => ({
				version: m.version,
				description: m.description,
				appliedAt: m.applied_at,
			})),
			latestAvailableMigration,
			pendingMigrations,
			tableCounts,
		};
	} finally {
		sqliteState.close();
	}
}

function formatBytes(bytes: number | null): string {
	if (bytes === null) return 'N/A';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function printDbStatus(status: DbStatus): void {
	console.log('\n=== SQLite Database Status ===\n');
	console.log(`Database Path: ${status.dbPath}`);
	console.log(`Exists: ${status.exists}`);

	if (!status.exists) {
		console.log('\nDatabase does not exist. Run the control plane to create it.\n');
		return;
	}

	console.log('\n--- File Sizes ---');
	console.log(`  Main DB: ${formatBytes(status.fileSizeBytes)}`);
	console.log(`  WAL:     ${formatBytes(status.walSizeBytes)}`);
	console.log(`  SHM:     ${formatBytes(status.shmSizeBytes)}`);

	console.log('\n--- Configuration ---');
	console.log(`  Journal Mode: ${status.journalMode}`);
	console.log(`  Schema Version: ${status.schemaVersion}`);

	console.log('\n--- Migrations ---');
	console.log(`  Applied: ${status.appliedMigrations.length}`);
	console.log(`  Latest Available: ${status.latestAvailableMigration}`);
	console.log(`  Pending: ${status.pendingMigrations}`);

	if (status.appliedMigrations.length > 0) {
		console.log('\n  Applied Migrations:');
		for (const m of status.appliedMigrations) {
			console.log(`    ${String(m.version).padStart(3, '0')}: ${m.description}`);
		}
	}

	console.log('\n--- Table Row Counts ---');
	const maxTableNameLen = Math.max(...Object.keys(status.tableCounts).map((t) => t.length));
	for (const [table, count] of Object.entries(status.tableCounts)) {
		if (count === -1) {
			console.log(`  ${table.padEnd(maxTableNameLen)}: (table not found)`);
		} else {
			console.log(`  ${table.padEnd(maxTableNameLen)}: ${count}`);
		}
	}

	console.log('');
}

// =============================================================================
// CLI Entry Point
// =============================================================================

export type DbCommand = 'status';

export function handleDbCommand(args: string[]): number {
	const command = args[0] as DbCommand;
	const cfg = loadConfig();

	switch (command) {
		case 'status': {
			const status = getDbStatus(cfg);
			printDbStatus(status);
			return 0;
		}

		default:
			console.error(`\nUnknown db command: ${command}`);
			console.error('Available commands: status\n');
			return 1;
	}
}

export function printDbHelp(): void {
	console.log(`
Usage: rex-control-plane db <command> [options]

Commands:
  status              Show database status, migration version, and table counts

Examples:
  rex-control-plane db status
`);
}
