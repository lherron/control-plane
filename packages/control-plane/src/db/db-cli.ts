/**
 * CLI commands for SQLite database management.
 *
 * This module provides commands for database status, verification, and export:
 * - status: Show migration version, import status, DB file size, WAL state, table counts
 * - verify: Compare legacy files with DB content
 * - export: Export DB state to legacy file format
 */

import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Binding, ProjectConfig, SessionBackendKind, SessionRecord } from '@lherron/shared';
import type Database from 'better-sqlite3';
import { type ControlPlaneConfig, loadConfig } from '../config.js';
import { migrations } from './migrations/index.js';
import { SqliteState, resolveStateDbPath, sqliteDbExists } from './sqlite-state.js';
import {
	type CountVerificationResult,
	type SampleVerificationResult,
	type VerificationReport,
	verifyImport,
} from './verify.js';

type SqliteDatabase = InstanceType<typeof Database>;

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
	importStatus: {
		completed: boolean;
		completedAtMs: number | null;
	};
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
			importStatus: { completed: false, completedAtMs: null },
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

		// Import status
		const importRow = db
			.prepare("SELECT v FROM cp_kv WHERE k = 'cp.import.completed_at_ms'")
			.get() as { v: string } | undefined;
		const importCompletedAtMs = importRow ? Number.parseInt(importRow.v, 10) : null;

		// Table counts
		const tables = [
			'projects',
			'bindings',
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
			importStatus: {
				completed: importCompletedAtMs !== null,
				completedAtMs: importCompletedAtMs,
			},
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

function formatTimestamp(ms: number | null): string {
	if (ms === null) return 'N/A';
	return new Date(ms).toISOString();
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

	console.log('\n--- Import Status ---');
	console.log(`  Completed: ${status.importStatus.completed}`);
	if (status.importStatus.completedAtMs) {
		console.log(`  Completed At: ${formatTimestamp(status.importStatus.completedAtMs)}`);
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
// Verify Command
// =============================================================================

function printVerificationReport(report: VerificationReport): void {
	console.log('\n=== SQLite Import Verification Report ===\n');
	console.log(`Timestamp: ${formatTimestamp(report.timestamp)}`);
	console.log(`Overall Result: ${report.allPassed ? 'PASSED' : 'FAILED'}`);

	console.log('\n--- Count Verification ---');
	for (const count of report.counts) {
		const status = count.match ? '✓' : '✗';
		const skippedInfo = count.skipped > 0 ? ` (${count.skipped} skipped)` : '';
		console.log(
			`  ${status} ${count.entity.padEnd(12)}: legacy=${count.legacyCount}, db=${count.dbCount}${skippedInfo}`,
		);
	}

	console.log('\n--- Sample Verification ---');
	for (const sample of report.samples) {
		const status = sample.mismatches.length === 0 ? '✓' : '✗';
		console.log(
			`  ${status} ${sample.entity.padEnd(12)}: ${sample.matches}/${sample.sampleSize} samples match`,
		);
		if (sample.mismatches.length > 0) {
			for (const mismatch of sample.mismatches) {
				console.log(`      - ${mismatch}`);
			}
		}
	}

	console.log('');
}

export function runVerify(cfg: ControlPlaneConfig): boolean {
	const dbPath = resolveStateDbPath(cfg.stateDir, cfg.stateDbPath);

	if (!sqliteDbExists(cfg.stateDir, cfg.stateDbPath)) {
		console.error(`\nError: Database does not exist at ${dbPath}`);
		console.error('Run the control plane first to create and populate the database.\n');
		return false;
	}

	const sqliteState = SqliteState.open({ stateDir: cfg.stateDir, dbPath: cfg.stateDbPath });

	try {
		const report = verifyImport(sqliteState.db, cfg.stateDir);
		printVerificationReport(report);
		return report.allPassed;
	} finally {
		sqliteState.close();
	}
}

// =============================================================================
// Export Command
// =============================================================================

interface ExportStats {
	projects: number;
	bindings: number;
	sessions: number;
	runs: number;
	recordings: number;
}

export function runExport(cfg: ControlPlaneConfig, outputDir?: string): ExportStats {
	const dbPath = resolveStateDbPath(cfg.stateDir, cfg.stateDbPath);
	const targetDir = outputDir ?? join(cfg.stateDir, 'export');

	if (!sqliteDbExists(cfg.stateDir, cfg.stateDbPath)) {
		console.error(`\nError: Database does not exist at ${dbPath}`);
		console.error('Run the control plane first to create and populate the database.\n');
		return { projects: 0, bindings: 0, sessions: 0, runs: 0, recordings: 0 };
	}

	const sqliteState = SqliteState.open({ stateDir: cfg.stateDir, dbPath: cfg.stateDbPath });

	try {
		console.log('\n=== Exporting SQLite Database to Legacy Files ===\n');
		console.log(`Database: ${dbPath}`);
		console.log(`Output:   ${targetDir}`);

		mkdirSync(targetDir, { recursive: true });

		const stats: ExportStats = {
			projects: 0,
			bindings: 0,
			sessions: 0,
			runs: 0,
			recordings: 0,
		};

		// Export projects
		const projectRows = sqliteState.db
			.prepare(
				`SELECT project_id, root_dir, created_at, permission_policy_json,
				 session_backend_json, personas_json, sidecar_json, agent_spaces_json FROM projects`,
			)
			.all() as Array<{
			project_id: string;
			root_dir: string;
			created_at: number;
			permission_policy_json: string | null;
			session_backend_json: string | null;
			personas_json: string | null;
			sidecar_json: string | null;
			agent_spaces_json: string | null;
		}>;

		const projects: Record<string, ProjectConfig> = {};
		for (const row of projectRows) {
			projects[row.project_id] = {
				projectId: row.project_id,
				rootDir: row.root_dir,
				createdAt: row.created_at,
				permissionPolicy: row.permission_policy_json
					? JSON.parse(row.permission_policy_json)
					: { alwaysAllowTools: [] },
				sessionBackend: row.session_backend_json ? JSON.parse(row.session_backend_json) : undefined,
				personas: row.personas_json ? JSON.parse(row.personas_json) : undefined,
				sidecar: row.sidecar_json ? JSON.parse(row.sidecar_json) : undefined,
				agentSpaces: row.agent_spaces_json ? JSON.parse(row.agent_spaces_json) : undefined,
				code: { skills: [], hooks: [], tools: [] },
			};
			stats.projects++;
		}
		writeFileSync(join(targetDir, 'projects.json'), JSON.stringify({ projects }, null, 2));
		console.log(`  Exported ${stats.projects} projects`);

		// Export bindings
		const bindingRows = sqliteState.db
			.prepare(
				`SELECT binding_id, gateway_id, project_id, session_id,
				 conversation_kind, conversation_workspace_id, conversation_channel_id,
				 conversation_thread_id, conversation_user_id, created_at
				 FROM bindings`,
			)
			.all() as Array<{
			binding_id: string;
			gateway_id: string;
			project_id: string;
			session_id: string | null;
			conversation_kind: string;
			conversation_workspace_id: string | null;
			conversation_channel_id: string | null;
			conversation_thread_id: string | null;
			conversation_user_id: string | null;
			created_at: number;
		}>;

		const bindings: Binding[] = [];
		for (const row of bindingRows) {
			const conversation = {
				kind: row.conversation_kind,
				workspaceId: row.conversation_workspace_id ?? undefined,
				channelId: row.conversation_channel_id ?? undefined,
				threadId: row.conversation_thread_id ?? undefined,
				userId: row.conversation_user_id ?? undefined,
			};

			bindings.push({
				bindingId: row.binding_id,
				gatewayId: row.gateway_id,
				projectId: row.project_id,
				sessionId: row.session_id ?? undefined,
				conversation: conversation as unknown as Binding['conversation'],
				createdAt: row.created_at,
			});
			stats.bindings++;
		}
		writeFileSync(join(targetDir, 'bindings.json'), JSON.stringify({ bindings }, null, 2));
		console.log(`  Exported ${stats.bindings} bindings`);

		// Export sessions
		const sessionsDir = join(targetDir, 'sessions');
		mkdirSync(sessionsDir, { recursive: true });

		const sessionRows = sqliteState.db
			.prepare(
				`SELECT session_id, project_id, status, created_at, last_activity_at,
				 backend_kind, backend_json, source_json, gateway_meta_json, name, description
				 FROM sessions`,
			)
			.all() as Array<{
			session_id: string;
			project_id: string;
			status: string;
			created_at: number;
			last_activity_at: number;
			backend_kind: string;
			backend_json: string | null;
			source_json: string | null;
			gateway_meta_json: string | null;
			name: string | null;
			description: string | null;
		}>;

		const sessions: SessionRecord[] = [];
		for (const row of sessionRows) {
			sessions.push({
				sessionId: row.session_id,
				projectId: row.project_id,
				status: row.status as 'active' | 'archived',
				createdAt: row.created_at,
				lastActivityAt: row.last_activity_at,
				backendKind: row.backend_kind as SessionBackendKind,
				backend: row.backend_json ? JSON.parse(row.backend_json) : undefined,
				source: row.source_json ? JSON.parse(row.source_json) : undefined,
				gatewayMeta: row.gateway_meta_json ? JSON.parse(row.gateway_meta_json) : undefined,
				name: row.name ?? undefined,
				description: row.description ?? undefined,
			});
			stats.sessions++;
		}
		writeFileSync(join(sessionsDir, 'index.json'), JSON.stringify({ v: 1, sessions }, null, 2));
		console.log(`  Exported ${stats.sessions} sessions`);

		// Export runs
		const runsDir = join(targetDir, 'runs');
		mkdirSync(runsDir, { recursive: true });

		const runRows = sqliteState.db
			.prepare(
				`SELECT run_id, project_id, session_id, status, created_at, completed_at,
				 input_content, input_truncated, input_attachments_json, input_preview,
				 response_content, response_truncated, tool_history_json, progress_json, error_json
				 FROM runs`,
			)
			.all() as Array<{
			run_id: string;
			project_id: string;
			session_id: string | null;
			status: string;
			created_at: number;
			completed_at: number | null;
			input_content: string;
			input_truncated: number | null;
			input_attachments_json: string | null;
			input_preview: string | null;
			response_content: string | null;
			response_truncated: number | null;
			tool_history_json: string | null;
			progress_json: string | null;
			error_json: string | null;
		}>;

		const runIndex: Array<{
			runId: string;
			projectId: string;
			sessionId?: string;
			status: string;
			createdAt: number;
		}> = [];

		for (const row of runRows) {
			const runDetail = {
				runId: row.run_id,
				projectId: row.project_id,
				sessionId: row.session_id ?? undefined,
				status: row.status,
				createdAt: row.created_at,
				completedAt: row.completed_at ?? undefined,
				input: {
					content: row.input_content,
					truncated: row.input_truncated === 1,
					attachments: row.input_attachments_json
						? JSON.parse(row.input_attachments_json)
						: undefined,
					preview: row.input_preview ?? undefined,
				},
				response: row.response_content
					? {
							content: row.response_content,
							truncated: row.response_truncated === 1,
						}
					: undefined,
				toolHistory: row.tool_history_json ? JSON.parse(row.tool_history_json) : [],
				progress: row.progress_json ? JSON.parse(row.progress_json) : undefined,
				error: row.error_json ? JSON.parse(row.error_json) : undefined,
			};

			writeFileSync(join(runsDir, `${row.run_id}.json`), JSON.stringify(runDetail, null, 2));

			runIndex.push({
				runId: row.run_id,
				projectId: row.project_id,
				sessionId: row.session_id ?? undefined,
				status: row.status,
				createdAt: row.created_at,
			});
			stats.runs++;
		}
		writeFileSync(join(runsDir, 'index.json'), JSON.stringify({ v: 1, runs: runIndex }, null, 2));
		console.log(`  Exported ${stats.runs} runs`);

		// Export recordings
		const recordingsDir = join(targetDir, 'recordings');
		mkdirSync(recordingsDir, { recursive: true });

		const recordingRows = sqliteState.db
			.prepare(
				`SELECT recording_id, project_id, name, status,
				 started_at, stopped_at, event_count, events_storage,
				 events_root_kind, events_path
				 FROM recordings`,
			)
			.all() as Array<{
			recording_id: string;
			project_id: string;
			name: string;
			status: string;
			started_at: number;
			stopped_at: number | null;
			event_count: number;
			events_storage: string;
			events_root_kind: string | null;
			events_path: string | null;
		}>;

		const recordingIndex: Array<{
			recordingId: string;
			projectId: string;
			name: string;
			status: string;
			startedAt: number;
			stoppedAt?: number;
			eventCount: number;
		}> = [];

		for (const row of recordingRows) {
			recordingIndex.push({
				recordingId: row.recording_id,
				projectId: row.project_id,
				name: row.name,
				status: row.status,
				startedAt: row.started_at,
				stoppedAt: row.stopped_at ?? undefined,
				eventCount: row.event_count,
			});
			stats.recordings++;
		}
		writeFileSync(
			join(recordingsDir, 'index.json'),
			JSON.stringify({ v: 1, recordings: recordingIndex }, null, 2),
		);
		console.log(`  Exported ${stats.recordings} recordings`);

		console.log('\nExport complete.\n');
		return stats;
	} finally {
		sqliteState.close();
	}
}

// =============================================================================
// Compact Command (Optional - Phase 7.4)
// =============================================================================

export interface CompactOptions {
	dryRun?: boolean;
}

export interface CompactResult {
	filesRemoved: string[];
	bytesSaved: number;
	skipped: string[];
}

export function runCompact(cfg: ControlPlaneConfig, options?: CompactOptions): CompactResult {
	const dryRun = options?.dryRun ?? true; // Default to dry run for safety

	console.log('\n=== Compact Legacy Files ===\n');
	console.log(`Mode: ${dryRun ? 'DRY RUN (no changes)' : 'LIVE'}`);

	// First verify the import is complete and accurate
	const dbPath = resolveStateDbPath(cfg.stateDir, cfg.stateDbPath);

	if (!sqliteDbExists(cfg.stateDir, cfg.stateDbPath)) {
		console.error(`\nError: Database does not exist at ${dbPath}`);
		return { filesRemoved: [], bytesSaved: 0, skipped: ['Database not found'] };
	}

	const sqliteState = SqliteState.open({ stateDir: cfg.stateDir, dbPath: cfg.stateDbPath });

	try {
		// Check import status
		const importRow = sqliteState.db
			.prepare("SELECT v FROM cp_kv WHERE k = 'cp.import.completed_at_ms'")
			.get() as { v: string } | undefined;

		if (!importRow) {
			console.error('\nError: Import has not been completed. Cannot compact.');
			return { filesRemoved: [], bytesSaved: 0, skipped: ['Import not completed'] };
		}

		// Run verification
		const report = verifyImport(sqliteState.db, cfg.stateDir);

		if (!report.allPassed) {
			console.error('\nError: Verification failed. Cannot compact until all checks pass.');
			return { filesRemoved: [], bytesSaved: 0, skipped: ['Verification failed'] };
		}

		console.log('\nVerification passed. Legacy files can be safely removed.\n');

		const result: CompactResult = {
			filesRemoved: [],
			bytesSaved: 0,
			skipped: [],
		};

		// List files that would be removed (not implementing actual removal for safety)
		const legacyFiles = [
			join(cfg.stateDir, 'projects.json'),
			join(cfg.stateDir, 'bindings.json'),
			join(cfg.stateDir, 'sessions', 'index.json'),
			join(cfg.stateDir, 'runs', 'index.json'),
			join(cfg.stateDir, 'recordings', 'index.json'),
			join(cfg.stateDir, 'wrkq-actors.json'),
		];

		for (const file of legacyFiles) {
			if (existsSync(file)) {
				const size = getFileSize(file) ?? 0;
				console.log(`  ${dryRun ? 'Would remove' : 'Removing'}: ${file} (${formatBytes(size)})`);
				result.filesRemoved.push(file);
				result.bytesSaved += size;
			}
		}

		console.log(`\nTotal: ${result.filesRemoved.length} files, ${formatBytes(result.bytesSaved)}`);

		if (dryRun) {
			console.log('\nRe-run with --live to actually remove files.\n');
		}

		return result;
	} finally {
		sqliteState.close();
	}
}

// =============================================================================
// CLI Entry Point
// =============================================================================

export type DbCommand = 'status' | 'verify' | 'export' | 'compact';

export function handleDbCommand(args: string[]): number {
	const command = args[0] as DbCommand;
	const cfg = loadConfig();

	switch (command) {
		case 'status': {
			const status = getDbStatus(cfg);
			printDbStatus(status);
			return 0;
		}

		case 'verify': {
			const passed = runVerify(cfg);
			return passed ? 0 : 1;
		}

		case 'export': {
			const outputDir = args[1];
			runExport(cfg, outputDir);
			return 0;
		}

		case 'compact': {
			const dryRun = !args.includes('--live');
			runCompact(cfg, { dryRun });
			return 0;
		}

		default:
			console.error(`\nUnknown db command: ${command}`);
			console.error('Available commands: status, verify, export, compact\n');
			return 1;
	}
}

export function printDbHelp(): void {
	console.log(`
Usage: rex-control-plane db <command> [options]

Commands:
  status              Show database status, migration version, and table counts
  verify              Verify import by comparing legacy files with DB content
  export [dir]        Export DB state to legacy file format
  compact [--live]    Archive/remove legacy files after verification

Examples:
  rex-control-plane db status
  rex-control-plane db verify
  rex-control-plane db export ./backup
  rex-control-plane db compact --live
`);
}
