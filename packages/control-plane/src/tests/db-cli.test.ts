/**
 * Tests for SQLite CLI commands.
 *
 * Why: These tests verify the db status, verify, export, and compact commands
 * work correctly as part of Phase 7 CLI Tools implementation.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import type { ControlPlaneConfig } from '../config.js';
import { getDbStatus, runExport, runVerify } from '../db/db-cli.js';
import { importLegacyData } from '../db/import.js';
import { SqliteState } from '../db/sqlite-state.js';

function createTestConfig(dir: string): ControlPlaneConfig {
	return {
		host: '127.0.0.1',
		port: 18420,
		stateDir: dir,
		stateStorage: 'sqlite',
		authToken: 'test',
		ledgerSize: 100,
		permissionTimeoutMs: 60000,
		debug: false,
		runHistoryEnabled: true,
		runHistoryMaxRuns: 100,
		wrkqBin: 'wrkq',
		wrkqadmBin: 'wrkqadm',
		ghosttyApiPort: 19999,
		ghosttyApiHost: '127.0.0.1',
		agentSpaces: {
			aspHome: path.join(os.homedir(), '.asp'),
			lockDir: path.join(dir, 'spaces'),
			materializeTtlMs: 3600000,
			fetchRegistry: true,
			refresh: false,
		},
	};
}

function createTestDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-db-cli-test-'));
	fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
	fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
	fs.mkdirSync(path.join(dir, 'recordings'), { recursive: true });
	return dir;
}

function cleanupDir(dir: string): void {
	if (dir) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// Ignore cleanup errors
		}
	}
}

describe('db status command', () => {
	test('returns status when database does not exist', () => {
		const stateDir = createTestDir();
		try {
			const cfg = createTestConfig(stateDir);
			const status = getDbStatus(cfg);

			assert.equal(status.exists, false);
			assert.equal(status.fileSizeBytes, null);
			assert.equal(status.journalMode, 'N/A');
			assert.equal(status.schemaVersion, 0);
			assert.equal(status.appliedMigrations.length, 0);
			assert.equal(status.latestAvailableMigration, 15);
			assert.equal(status.pendingMigrations, 15);
		} finally {
			cleanupDir(stateDir);
		}
	});

	test('returns full status when database exists', () => {
		const stateDir = createTestDir();
		let sqliteState: SqliteState | undefined;
		try {
			// Create database and close it
			sqliteState = SqliteState.open({ stateDir });
			sqliteState.close();
			sqliteState = undefined;

			const cfg = createTestConfig(stateDir);
			const status = getDbStatus(cfg);

			assert.equal(status.exists, true);
			assert.ok(status.fileSizeBytes !== null && status.fileSizeBytes > 0);
			assert.equal(status.journalMode, 'wal');
			assert.equal(status.schemaVersion, 15);
			assert.equal(status.appliedMigrations.length, 15);
			assert.equal(status.pendingMigrations, 0);
			assert.ok(status.tableCounts.projects !== undefined);
			assert.ok(status.tableCounts.sessions !== undefined);
		} finally {
			sqliteState?.close();
			cleanupDir(stateDir);
		}
	});
});

describe('db verify command', () => {
	test('verification passes with empty database and no legacy files', () => {
		const stateDir = createTestDir();
		let sqliteState: SqliteState | undefined;
		try {
			// Create database and close it
			sqliteState = SqliteState.open({ stateDir });
			sqliteState.close();
			sqliteState = undefined;

			const cfg = createTestConfig(stateDir);
			const passed = runVerify(cfg);
			assert.equal(passed, true);
		} finally {
			sqliteState?.close();
			cleanupDir(stateDir);
		}
	});

	test('verification passes after importing legacy data', () => {
		const stateDir = createTestDir();
		let sqliteState: SqliteState | undefined;
		try {
			// Create test legacy data
			const testProjects = {
				projects: {
					'cli-test-project-1': {
						projectId: 'cli-test-project-1',
						rootDir: path.join(stateDir, 'project-1'),
						createdAt: Date.now(),
						permissionPolicy: { alwaysAllowTools: ['*'] },
						code: { skills: [], hooks: [], tools: [] },
					},
				},
			};

			const testBindings = {
				bindings: [
					{
						bindingId: randomUUID(),
						gatewayId: 'discord-cli-test',
						projectId: 'cli-test-project-1',
						conversation: { kind: 'discord', workspaceId: 'w1', channelId: 'c1' },
						createdAt: Date.now(),
					},
				],
			};

			const testSessions = {
				v: 1,
				sessions: [
					{
						sessionId: randomUUID(),
						projectId: 'cli-test-project-1',
						status: 'active',
						createdAt: Date.now(),
						lastActivityAt: Date.now(),
						backendKind: 'mock',
					},
				],
			};

			// Write legacy files
			fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(testProjects));
			fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify(testBindings));
			fs.writeFileSync(path.join(stateDir, 'sessions', 'index.json'), JSON.stringify(testSessions));

			// Create DB and import
			sqliteState = SqliteState.open({ stateDir });
			importLegacyData(sqliteState.db, stateDir);
			sqliteState.close();
			sqliteState = undefined;

			// Verify
			const cfg = createTestConfig(stateDir);
			const passed = runVerify(cfg);
			assert.equal(passed, true);
		} finally {
			sqliteState?.close();
			cleanupDir(stateDir);
		}
	});
});

describe('db export command', () => {
	test('exports database to legacy file format', () => {
		const stateDir = createTestDir();
		let sqliteState: SqliteState | undefined;
		try {
			// Create test data
			const testProjects = {
				projects: {
					'export-test-project': {
						projectId: 'export-test-project',
						rootDir: path.join(stateDir, 'project-1'),
						createdAt: Date.now(),
						permissionPolicy: { alwaysAllowTools: ['*'] },
						code: { skills: [], hooks: [], tools: [] },
					},
				},
			};

			const testBindings = {
				bindings: [
					{
						bindingId: randomUUID(),
						gatewayId: 'discord-export-test',
						projectId: 'export-test-project',
						conversation: { kind: 'discord', workspaceId: 'w1', channelId: 'c1' },
						createdAt: Date.now(),
					},
				],
			};

			const testSessions = {
				v: 1,
				sessions: [
					{
						sessionId: randomUUID(),
						projectId: 'export-test-project',
						status: 'active',
						createdAt: Date.now(),
						lastActivityAt: Date.now(),
						backendKind: 'mock',
					},
				],
			};

			// Write legacy files
			fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(testProjects));
			fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify(testBindings));
			fs.writeFileSync(path.join(stateDir, 'sessions', 'index.json'), JSON.stringify(testSessions));

			// Create DB and import
			sqliteState = SqliteState.open({ stateDir });
			importLegacyData(sqliteState.db, stateDir);
			sqliteState.close();
			sqliteState = undefined;

			// Export
			const cfg = createTestConfig(stateDir);
			const exportDir = path.join(stateDir, 'export-test');
			const stats = runExport(cfg, exportDir);

			// Check that files were created
			assert.ok(fs.existsSync(path.join(exportDir, 'projects.json')));
			assert.ok(fs.existsSync(path.join(exportDir, 'bindings.json')));
			assert.ok(fs.existsSync(path.join(exportDir, 'sessions', 'index.json')));
			assert.ok(fs.existsSync(path.join(exportDir, 'runs', 'index.json')));
			assert.ok(fs.existsSync(path.join(exportDir, 'recordings', 'index.json')));

			// Verify exported project count
			assert.equal(stats.projects, 1);
			assert.equal(stats.bindings, 1);
			assert.equal(stats.sessions, 1);
		} finally {
			sqliteState?.close();
			cleanupDir(stateDir);
		}
	});

	test('exported data can be re-imported', () => {
		const stateDir = createTestDir();
		const reimportDir = createTestDir();
		let sqliteState: SqliteState | undefined;
		let reimportState: SqliteState | undefined;
		try {
			// Create test data
			const testProjects = {
				projects: {
					'reimport-test-project': {
						projectId: 'reimport-test-project',
						rootDir: path.join(stateDir, 'project-1'),
						createdAt: Date.now(),
						permissionPolicy: { alwaysAllowTools: ['*'] },
						code: { skills: [], hooks: [], tools: [] },
					},
				},
			};

			fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(testProjects));
			fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify({ bindings: [] }));
			fs.writeFileSync(
				path.join(stateDir, 'sessions', 'index.json'),
				JSON.stringify({ v: 1, sessions: [] }),
			);

			// Create DB and import
			sqliteState = SqliteState.open({ stateDir });
			importLegacyData(sqliteState.db, stateDir);
			sqliteState.close();
			sqliteState = undefined;

			// Export
			const cfg = createTestConfig(stateDir);
			const exportDir = path.join(stateDir, 'export-reimport');
			runExport(cfg, exportDir);

			// Copy exported files to reimport directory
			fs.copyFileSync(
				path.join(exportDir, 'projects.json'),
				path.join(reimportDir, 'projects.json'),
			);
			fs.copyFileSync(
				path.join(exportDir, 'bindings.json'),
				path.join(reimportDir, 'bindings.json'),
			);
			fs.copyFileSync(
				path.join(exportDir, 'sessions', 'index.json'),
				path.join(reimportDir, 'sessions', 'index.json'),
			);

			// Re-import
			reimportState = SqliteState.open({ stateDir: reimportDir });
			const importStats = importLegacyData(reimportState.db, reimportDir);
			reimportState.close();
			reimportState = undefined;

			// Verify counts match
			assert.equal(importStats.projects, 1);

			// Verify
			const reimportCfg = createTestConfig(reimportDir);
			const passed = runVerify(reimportCfg);
			assert.equal(passed, true);
		} finally {
			sqliteState?.close();
			reimportState?.close();
			cleanupDir(stateDir);
			cleanupDir(reimportDir);
		}
	});
});

describe('import/export round-trip', () => {
	test('full round-trip preserves data integrity', () => {
		const stateDir = createTestDir();
		const reimportDir = createTestDir();
		let state1: SqliteState | undefined;
		let state2: SqliteState | undefined;
		try {
			// Create complex test data
			const complexProjects = {
				projects: {
					'roundtrip-project-1': {
						projectId: 'roundtrip-project-1',
						rootDir: path.join(stateDir, 'roundtrip-1'),
						createdAt: Date.now() - 86400000,
						permissionPolicy: { alwaysAllowTools: ['Read', 'Write'] },
						code: { skills: [], hooks: [], tools: [] },
					},
					'roundtrip-project-2': {
						projectId: 'roundtrip-project-2',
						rootDir: path.join(stateDir, 'roundtrip-2'),
						createdAt: Date.now(),
						permissionPolicy: { alwaysAllowTools: ['*'] },
						code: { skills: [], hooks: [], tools: [] },
					},
				},
			};

			fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(complexProjects));
			fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify({ bindings: [] }));
			fs.writeFileSync(
				path.join(stateDir, 'sessions', 'index.json'),
				JSON.stringify({ v: 1, sessions: [] }),
			);

			// Step 1: Import
			state1 = SqliteState.open({ stateDir });
			const importStats = importLegacyData(state1.db, stateDir);
			assert.equal(importStats.projects, 2);
			state1.close();
			state1 = undefined;

			// Step 2: Verify import
			const cfg = createTestConfig(stateDir);
			const verifyPass1 = runVerify(cfg);
			assert.equal(verifyPass1, true);

			// Step 3: Export
			const exportDir = path.join(stateDir, 'export');
			const exportStats = runExport(cfg, exportDir);
			assert.equal(exportStats.projects, 2);

			// Step 4: Re-import to new DB
			fs.copyFileSync(
				path.join(exportDir, 'projects.json'),
				path.join(reimportDir, 'projects.json'),
			);
			fs.copyFileSync(
				path.join(exportDir, 'bindings.json'),
				path.join(reimportDir, 'bindings.json'),
			);
			fs.copyFileSync(
				path.join(exportDir, 'sessions', 'index.json'),
				path.join(reimportDir, 'sessions', 'index.json'),
			);

			state2 = SqliteState.open({ stateDir: reimportDir });
			const reimportStats = importLegacyData(state2.db, reimportDir);
			assert.equal(reimportStats.projects, 2);

			// Verify project data is preserved
			const projectRow = state2.db
				.prepare('SELECT root_dir FROM projects WHERE project_id = ?')
				.get('roundtrip-project-1') as { root_dir: string };
			assert.ok(projectRow.root_dir.includes('roundtrip-1'));

			state2.close();
			state2 = undefined;

			// Step 5: Verify final state
			const reimportCfg = createTestConfig(reimportDir);
			const verifyPass2 = runVerify(reimportCfg);
			assert.equal(verifyPass2, true);
		} finally {
			state1?.close();
			state2?.close();
			cleanupDir(stateDir);
			cleanupDir(reimportDir);
		}
	});
});
