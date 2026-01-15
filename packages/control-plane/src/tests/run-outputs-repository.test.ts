/**
 * Tests for run outputs repository functionality.
 *
 * Why: These tests verify that RunOutputsRepositoryDb stores metadata, resolves
 * paths safely, supports filtering, and honors cascade deletes on run removal.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { RunDetail } from '@lherron/shared';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { RunOutputsRepositoryDb } from '../db/repositories/run-outputs-repository.js';
import { RunHistoryRepositoryDb } from '../db/repositories/run-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;
let projectId: string;
let runId: string;

before(async () => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-run-outputs-test-'));
	fs.mkdirSync(path.join(stateDir, 'transcripts'), { recursive: true });
});

after(async () => {
	sqliteState?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

function cleanupDb() {
	sqliteState?.close();
	sqliteState = null;
	const dbPath = path.join(stateDir, 'control-plane.db');
	if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
	if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
	if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);
}

function setupDb(): void {
	cleanupDb();
	sqliteState = SqliteState.open({ stateDir });
	projectId = 'test-project';
	const projectRepo = new ProjectRepositoryDb(sqliteState.db, stateDir);
	projectRepo.upsertProject({ projectId, rootDir: path.join(stateDir, projectId) });

	const runRepo = new RunHistoryRepositoryDb(sqliteState.db, stateDir, { maxRuns: 100 });
	const now = Date.now();
	const runDetail: RunDetail = {
		runId: randomUUID(),
		projectId,
		status: 'completed',
		createdAt: now,
		completedAt: now + 1000,
		input: { content: 'run output test' },
	};
	runRepo.saveRunDetail(runDetail);
	runId = runDetail.runId;
}

describe('RunOutputsRepositoryDb basic operations', () => {
	test('createOutput creates output with generated UUID', () => {
		setupDb();

		const repo = new RunOutputsRepositoryDb(sqliteState!.db, stateDir);

		const output = repo.createOutput({
			runId,
			kind: 'events',
			storageRootKind: 'cp_state_dir',
			relativePath: 'runs/test-events.jsonl',
		});

		assert.ok(output.outputId, 'should return output with ID');
		assert.match(output.outputId, /^[a-f0-9-]{36}$/, 'should be valid UUID format');
	});

	test('getOutput resolves output path', () => {
		setupDb();

		const repo = new RunOutputsRepositoryDb(sqliteState!.db, stateDir);

		const created = repo.createOutput({
			runId,
			kind: 'transcript',
			storageRootKind: 'cp_transcripts_dir',
			relativePath: 'run-transcript.jsonl',
		});

		const output = repo.getOutput(created.outputId);
		assert.ok(output, 'should find created output');
		assert.equal(output!.runId, runId);
		assert.ok(output!.resolvedPath, 'should resolve path');
		assert.ok(output!.resolvedPath!.includes('transcripts'));
	});

	test('updateOutput modifies sizeBytes and contentHash', () => {
		setupDb();

		const repo = new RunOutputsRepositoryDb(sqliteState!.db, stateDir);
		const created = repo.createOutput({
			runId,
			kind: 'diff',
			storageRootKind: 'cp_state_dir',
			relativePath: 'runs/diff.patch',
		});

		repo.updateOutput(created.outputId, { sizeBytes: 2048, contentHash: 'deadbeef' });

		const output = repo.getOutput(created.outputId);
		assert.ok(output);
		assert.equal(output!.sizeBytes, 2048);
		assert.equal(output!.contentHash, 'deadbeef');
	});

	test('deleteOutput removes output', () => {
		setupDb();

		const repo = new RunOutputsRepositoryDb(sqliteState!.db, stateDir);
		const created = repo.createOutput({
			runId,
			kind: 'report',
			storageRootKind: 'cp_state_dir',
			relativePath: 'runs/report.md',
		});

		const result = repo.deleteOutput(created.outputId);
		assert.equal(result, true);
		assert.equal(repo.getOutput(created.outputId), null);
	});
});

describe('RunOutputsRepositoryDb filtering and validation', () => {
	test('listOutputs filters by runId and kind', () => {
		setupDb();

		const repo = new RunOutputsRepositoryDb(sqliteState!.db, stateDir);
		repo.createOutput({
			runId,
			kind: 'events',
			storageRootKind: 'cp_state_dir',
			relativePath: 'runs/run-events.jsonl',
		});
		repo.createOutput({
			runId,
			kind: 'diff',
			storageRootKind: 'cp_state_dir',
			relativePath: 'runs/run-diff.patch',
		});

		const outputs = repo.listOutputs({ runId, kind: 'events' });
		assert.equal(outputs.length, 1);
		assert.equal(outputs[0].kind, 'events');
	});

	test('createOutput rejects invalid relative paths', () => {
		setupDb();

		const repo = new RunOutputsRepositoryDb(sqliteState!.db, stateDir);
		assert.throws(
			() =>
				repo.createOutput({
					runId,
					kind: 'events',
					storageRootKind: 'cp_state_dir',
					relativePath: '../bad-path.jsonl',
				}),
			/Invalid relative path/,
		);
	});
});

describe('RunOutputsRepositoryDb cascade deletes', () => {
	test('deletes run outputs when run is removed', () => {
		setupDb();

		const repo = new RunOutputsRepositoryDb(sqliteState!.db, stateDir);
		repo.createOutput({
			runId,
			kind: 'events',
			storageRootKind: 'cp_state_dir',
			relativePath: 'runs/run-events.jsonl',
		});

		const before = repo.listOutputs({ runId });
		assert.equal(before.length, 1);

		sqliteState!.db.prepare('DELETE FROM runs WHERE run_id = ?').run(runId);

		const after = repo.listOutputs({ runId });
		assert.equal(after.length, 0);
	});
});
