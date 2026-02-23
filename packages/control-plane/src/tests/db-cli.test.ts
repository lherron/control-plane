/**
 * Tests for SQLite CLI status command.
 *
 * Why: Ensure db status reporting works with SQLite-only storage.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import type { ControlPlaneConfig } from '../config.js';
import { getDbStatus } from '../db/db-cli.js';
import { migrations } from '../db/migrations/index.js';
import { SqliteState } from '../db/sqlite-state.js';

function createTestConfig(dir: string): ControlPlaneConfig {
	return {
		host: '127.0.0.1',
		port: 18420,
		stateDir: dir,
		stateDbPath: undefined,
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
		},
		eventHubMaxEventsPerSpace: 1000,
		eventHubMaxEventAgeMs: 60 * 60 * 1000,
		cronEnabled: true,
		heartbeatEnabled: true,
		cronPollIntervalMs: 1000,
		cronDueLimit: 20,
		cronJobTimeoutMs: 10 * 60 * 1000,
		cronStuckRunMs: 2 * 60 * 60 * 1000,
		cronMaxScheduleErrors: 3,
		cronErrorBackoffBaseMs: 5000,
		cronErrorBackoffMaxMs: 5 * 60 * 1000,
		cronSessionRetentionMs: 24 * 60 * 60 * 1000,
		cronReaperMinIntervalMs: 5 * 60 * 1000,
		heartbeatDefaultEvery: '30m',
		heartbeatAckMaxChars: 300,
		heartbeatBusyRetryDelayMs: 2000,
		heartbeatWakeNowBusyMaxWaitMs: 30_000,
		webhookHostAllowlist: [],
		webhookAllowPrivateIp: false,
		cronWebhookToken: undefined,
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
		const latestMigration =
			migrations.length > 0 ? Math.max(...migrations.map((migration) => migration.version)) : 0;
		try {
			const cfg = createTestConfig(stateDir);
			const status = getDbStatus(cfg);

			assert.equal(status.exists, false);
			assert.equal(status.fileSizeBytes, null);
			assert.equal(status.journalMode, 'N/A');
			assert.equal(status.schemaVersion, 0);
			assert.equal(status.appliedMigrations.length, 0);
			assert.equal(status.latestAvailableMigration, latestMigration);
			assert.equal(status.pendingMigrations, migrations.length);
		} finally {
			cleanupDir(stateDir);
		}
	});

	test('returns full status when database exists', () => {
		const stateDir = createTestDir();
		const latestMigration =
			migrations.length > 0 ? Math.max(...migrations.map((migration) => migration.version)) : 0;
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
			assert.equal(status.schemaVersion, latestMigration);
			assert.equal(status.appliedMigrations.length, migrations.length);
			assert.equal(status.pendingMigrations, 0);
			assert.ok(status.tableCounts.projects !== undefined);
			assert.ok(status.tableCounts.sessions !== undefined);
		} finally {
			sqliteState?.close();
			cleanupDir(stateDir);
		}
	});
});
