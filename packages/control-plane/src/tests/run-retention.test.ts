/**
 * Tests for run history retention pruning with SQLite.
 *
 * Why: These tests ensure the SQL-based retention pruning correctly limits the number
 * of stored runs. The pruning logic must:
 * 1. Delete oldest runs when count exceeds maxRuns
 * 2. Keep the newest runs based on created_at timestamp
 * 3. Maintain in-memory cache consistency after pruning
 * 4. Handle edge cases like maxRuns=0 (disabled)
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { RunDetail } from '@lherron/shared';
import type Database from 'better-sqlite3';
import { RunHistoryRepositoryDb } from '../db/repositories/run-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

type SqliteDatabase = InstanceType<typeof Database>;

function getRunCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM runs').get() as { count: number };
	return row.count;
}

let stateDir: string;
let sqliteState: SqliteState;

before(async () => {
	// Create temp directory for test state
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-run-retention-test-'));
	fs.mkdirSync(path.join(stateDir, 'runs'), { recursive: true });
});

after(async () => {
	sqliteState?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

/**
 * Creates a test run with a specific creation timestamp.
 */
function createTestRun(projectId: string, createdAt: number, sessionId?: string): RunDetail {
	return {
		runId: randomUUID(),
		projectId,
		sessionId,
		status: 'completed',
		createdAt,
		completedAt: createdAt + 1000,
		input: {
			content: `Test run content at ${createdAt}`,
			truncated: false,
		},
		toolHistory: [],
	};
}

describe('run retention pruning', () => {
	test('prunes oldest runs when exceeding maxRuns', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		// Create a project first (runs have FK to projects)
		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 3 });
		await repo.load();

		const now = Date.now();

		// Create 5 runs (oldest to newest)
		const runs = [
			createTestRun('test-project', now - 5000), // oldest - should be pruned
			createTestRun('test-project', now - 4000), // should be pruned
			createTestRun('test-project', now - 3000), // kept
			createTestRun('test-project', now - 2000), // kept
			createTestRun('test-project', now - 1000), // newest - kept
		];

		// Save all runs
		for (const run of runs) {
			repo.saveRunDetail(run);
		}

		// Verify only 3 runs remain
		const dbCount = getRunCount(sqliteState.db);
		assert.equal(dbCount, 3, 'Expected 3 runs after pruning');

		// Verify the newest 3 are kept
		const remainingRuns = repo.listIndexEntries();
		assert.equal(remainingRuns.length, 3);

		// Oldest run should be pruned
		const oldestRunId = runs[0].runId;
		const oldestRemains = remainingRuns.some((r) => r.runId === oldestRunId);
		assert.equal(oldestRemains, false, 'Oldest run should be pruned');

		// Newest run should remain
		const newestRunId = runs[4].runId;
		const newestRemains = remainingRuns.some((r) => r.runId === newestRunId);
		assert.equal(newestRemains, true, 'Newest run should remain');

		sqliteState.close();
	});

	test('does not prune when under maxRuns limit', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 10 });
		await repo.load();

		const now = Date.now();

		// Create only 3 runs (under limit)
		const runs = [
			createTestRun('test-project', now - 3000),
			createTestRun('test-project', now - 2000),
			createTestRun('test-project', now - 1000),
		];

		for (const run of runs) {
			repo.saveRunDetail(run);
		}

		// All runs should remain
		const dbCount = getRunCount(sqliteState.db);
		assert.equal(dbCount, 3, 'All 3 runs should remain');

		const remainingRuns = repo.listIndexEntries();
		assert.equal(remainingRuns.length, 3);

		sqliteState.close();
	});

	test('skips pruning when maxRuns is 0 (disabled)', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 0 });
		await repo.load();

		const run = createTestRun('test-project', Date.now());
		repo.saveRunDetail(run);

		// With maxRuns=0, run history is disabled, so no runs should be saved
		const dbCount = getRunCount(sqliteState.db);
		assert.equal(dbCount, 0, 'No runs should be saved when maxRuns=0');

		sqliteState.close();
	});

	test('maintains memory cache consistency after pruning', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 2 });
		await repo.load();

		const now = Date.now();

		const run1 = createTestRun('test-project', now - 3000); // oldest - will be pruned
		const run2 = createTestRun('test-project', now - 2000);
		const run3 = createTestRun('test-project', now - 1000); // newest

		repo.saveRunDetail(run1);
		repo.saveRunDetail(run2);
		repo.saveRunDetail(run3);

		// Memory cache should only have 2 runs
		const memoryRun1 = repo.getRunDetail(run1.runId);
		const memoryRun2 = repo.getRunDetail(run2.runId);
		const memoryRun3 = repo.getRunDetail(run3.runId);

		assert.equal(memoryRun1, undefined, 'Pruned run should not be in memory');
		assert.ok(memoryRun2, 'Kept run should be in memory');
		assert.ok(memoryRun3, 'Newest run should be in memory');

		sqliteState.close();
	});

	test('handles concurrent saves correctly', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 5 });
		await repo.load();

		const now = Date.now();

		// Create 10 runs with unique timestamps
		const runs: RunDetail[] = [];
		for (let i = 0; i < 10; i++) {
			runs.push(createTestRun('test-project', now - (10 - i) * 1000));
		}

		// Save all runs (simulating rapid saves)
		for (const run of runs) {
			repo.saveRunDetail(run);
		}

		// Should only have 5 runs
		const dbCount = getRunCount(sqliteState.db);
		assert.equal(dbCount, 5, 'Should have exactly 5 runs after pruning');

		// Verify the 5 newest runs are kept
		const remaining = repo.listIndexEntries();
		assert.equal(remaining.length, 5);

		// Check that we have the newest 5 (indices 5-9)
		for (let i = 5; i < 10; i++) {
			const found = remaining.some((r) => r.runId === runs[i].runId);
			assert.equal(found, true, `Run ${i} should be kept`);
		}

		// Check that oldest 5 are pruned (indices 0-4)
		for (let i = 0; i < 5; i++) {
			const found = remaining.some((r) => r.runId === runs[i].runId);
			assert.equal(found, false, `Run ${i} should be pruned`);
		}

		sqliteState.close();
	});

	test('updates existing run without affecting count', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 3 });
		await repo.load();

		const now = Date.now();

		// Create 3 runs
		const run1 = createTestRun('test-project', now - 3000);
		const run2 = createTestRun('test-project', now - 2000);
		const run3 = createTestRun('test-project', now - 1000);

		repo.saveRunDetail(run1);
		repo.saveRunDetail(run2);
		repo.saveRunDetail(run3);

		assert.equal(getRunCount(sqliteState.db), 3);

		// Update run2 (same runId, different content)
		const updatedRun2: RunDetail = {
			...run2,
			status: 'failed',
			error: { code: 'TEST_ERROR', message: 'Test error' },
		};
		repo.saveRunDetail(updatedRun2);

		// Should still have 3 runs (update, not insert)
		assert.equal(getRunCount(sqliteState.db), 3);

		// Verify the update
		const retrieved = repo.getRunDetail(run2.runId);
		assert.ok(retrieved);
		assert.equal(retrieved.status, 'failed');
		assert.ok(retrieved.error);
		assert.equal(retrieved.error.code, 'TEST_ERROR');

		sqliteState.close();
	});
});

describe('run filtering', () => {
	test('filters runs by projectId', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('project-a', '/tmp/a', ${Date.now()}),
			       ('project-b', '/tmp/b', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 100 });
		await repo.load();

		const now = Date.now();

		// Create runs for different projects
		repo.saveRunDetail(createTestRun('project-a', now - 3000));
		repo.saveRunDetail(createTestRun('project-a', now - 2000));
		repo.saveRunDetail(createTestRun('project-b', now - 1000));

		// Filter by projectId
		const projectARuns = repo.listIndexEntries({ projectId: 'project-a' });
		assert.equal(projectARuns.length, 2);

		const projectBRuns = repo.listIndexEntries({ projectId: 'project-b' });
		assert.equal(projectBRuns.length, 1);

		sqliteState.close();
	});

	test('filters runs by status', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 100 });
		await repo.load();

		const now = Date.now();

		// Create runs with different statuses
		const completedRun = createTestRun('test-project', now - 3000);
		completedRun.status = 'completed';

		const failedRun = createTestRun('test-project', now - 2000);
		failedRun.status = 'failed';

		const runningRun = createTestRun('test-project', now - 1000);
		runningRun.status = 'running';
		runningRun.completedAt = undefined;

		repo.saveRunDetail(completedRun);
		repo.saveRunDetail(failedRun);
		repo.saveRunDetail(runningRun);

		// Filter by status
		const completedRuns = repo.listIndexEntries({ status: 'completed' });
		assert.equal(completedRuns.length, 1);

		const failedRuns = repo.listIndexEntries({ status: 'failed' });
		assert.equal(failedRuns.length, 1);

		const runningRuns = repo.listIndexEntries({ status: 'running' });
		assert.equal(runningRuns.length, 1);

		sqliteState.close();
	});

	test('respects limit parameter', async () => {
		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		sqliteState.db.exec(`
			INSERT INTO projects (project_id, root_dir, created_at)
			VALUES ('test-project', '/tmp/test', ${Date.now()})
		`);

		const repo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 100 });
		await repo.load();

		const now = Date.now();

		// Create 10 runs
		for (let i = 0; i < 10; i++) {
			repo.saveRunDetail(createTestRun('test-project', now - i * 1000));
		}

		// Verify all 10 exist
		assert.equal(getRunCount(sqliteState.db), 10);

		// Apply limit
		const limited = repo.listIndexEntries({ limit: 5 });
		assert.equal(limited.length, 5);

		// Should return newest 5 (sorted by created_at DESC)
		for (let i = 0; i < 5; i++) {
			const run = limited[i];
			assert.ok(run.createdAt >= now - 5000, 'Should be among the newest 5');
		}

		sqliteState.close();
	});
});
