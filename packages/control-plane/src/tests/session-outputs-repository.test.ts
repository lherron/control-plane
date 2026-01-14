/**
 * Tests for session outputs repository functionality (Phase 6.10).
 *
 * Why: These tests verify that the SessionOutputsRepositoryDb correctly handles
 * session output metadata, path resolution, and the deref functionality used by
 * admin endpoints. This includes security validation, filtering, and cascade deletes.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { SessionOutputsRepositoryDb } from '../db/repositories/session-outputs-repository.js';
import { SessionRepositoryDb } from '../db/repositories/session-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;
let sessionId: string;
let projectId: string;
let projectRepo: ProjectRepositoryDb;
let sessionRepo: SessionRepositoryDb;

before(async () => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-session-outputs-test-'));
	fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });
	fs.mkdirSync(path.join(stateDir, 'transcripts'), { recursive: true });
	fs.mkdirSync(path.join(stateDir, 'media'), { recursive: true });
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
	projectRepo = new ProjectRepositoryDb(sqliteState.db, stateDir);
	projectRepo.upsertProject({ projectId, rootDir: path.join(stateDir, projectId) });

	sessionRepo = new SessionRepositoryDb(sqliteState.db, stateDir);
	const session = sessionRepo.createSession({ projectId, backendKind: 'mock' });
	sessionId = session.sessionId;
}

describe('SessionOutputsRepositoryDb basic operations', () => {
	test('createOutput creates output with generated UUID', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		const output = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_transcripts_dir',
			relativePath: 'test-transcript.jsonl',
		});

		assert.ok(output.outputId, 'should return output with ID');
		assert.match(output.outputId, /^[a-f0-9-]{36}$/, 'should be valid UUID format');
	});

	test('getOutput retrieves created output with resolved path', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_transcripts_dir',
			relativePath: 'session-output.jsonl',
		});

		const output = repo.getOutput(created.outputId);
		assert.ok(output, 'should find created output');
		assert.equal(output!.outputId, created.outputId);
		assert.equal(output!.sessionId, sessionId);
		assert.equal(output!.kind, 'transcript');
		assert.equal(output!.storageRootKind, 'cp_transcripts_dir');
		assert.equal(output!.relativePath, 'session-output.jsonl');
		assert.ok(output!.resolvedPath, 'should have resolved path');
		assert.ok(
			output!.resolvedPath!.includes('transcripts'),
			'resolved path should include transcripts dir',
		);
	});

	test('getOutput returns null for non-existent output', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);
		const result = repo.getOutput('nonexistent-id');
		assert.equal(result, null);
	});

	test('updateOutput modifies sizeBytes and contentHash', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'update-test.jsonl',
		});

		repo.updateOutput(created.outputId, {
			sizeBytes: 1024,
			contentHash: 'abc123',
		});

		const output = repo.getOutput(created.outputId);
		assert.ok(output);
		assert.equal(output!.sizeBytes, 1024);
		assert.equal(output!.contentHash, 'abc123');
	});

	test('deleteOutput removes output', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'delete-me.jsonl',
		});

		const result = repo.deleteOutput(created.outputId);
		assert.equal(result, true);

		const output = repo.getOutput(created.outputId);
		assert.equal(output, null);
	});
});

describe('SessionOutputsRepositoryDb filtering', () => {
	test('listOutputs returns all outputs for session', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output-1.jsonl',
		});
		repo.createOutput({
			sessionId,
			kind: 'log',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output-2.log',
		});

		const outputs = repo.listOutputs({ sessionId });
		assert.equal(outputs.length, 2);
		assert.ok(outputs.every((o) => o.sessionId === sessionId));
	});

	test('listOutputs filters by kind', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output-1.jsonl',
		});
		repo.createOutput({
			sessionId,
			kind: 'log',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output-2.log',
		});

		const outputs = repo.listOutputs({ sessionId, kind: 'transcript' });
		assert.equal(outputs.length, 1);
		assert.equal(outputs[0].kind, 'transcript');
	});

	test('listOutputs respects limit', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output-1.jsonl',
		});
		repo.createOutput({
			sessionId,
			kind: 'log',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output-2.log',
		});

		const outputs = repo.listOutputs({ sessionId, limit: 1 });
		assert.equal(outputs.length, 1);
	});
});

describe('SessionOutputsRepositoryDb security validation', () => {
	test('createOutput rejects invalid relative path', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		assert.throws(() => {
			repo.createOutput({
				sessionId,
				kind: 'transcript',
				storageRootKind: 'cp_state_dir',
				relativePath: '../escape.jsonl',
			});
		});
	});

	test('getOutput resolves invalid paths to undefined', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);

		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'safe.jsonl',
		});

		// Manually corrupt relative path in DB
		sqliteState!.db
			.prepare('UPDATE session_outputs SET relative_path = ? WHERE output_id = ?')
			.run('../escape.jsonl', created.outputId);

		const output = repo.getOutput(created.outputId);
		assert.ok(output);
		assert.equal(output!.resolvedPath, undefined);
	});
});

describe('SessionOutputsRepositoryDb cascade deletes', () => {
	test('outputs are deleted when session is deleted', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);
		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'cascade.jsonl',
		});

		// Delete session
		sessionRepo.deleteSession(sessionId);

		const outputs = repo.listOutputs({ sessionId });
		assert.equal(outputs.length, 0, 'outputs should be deleted on session delete');
	});

	test('outputs are deleted when project is deleted', () => {
		setupDb();

		const repo = new SessionOutputsRepositoryDb(sqliteState!.db, stateDir);
		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'cascade-project.jsonl',
		});

		// Delete project
		projectRepo.removeProject(projectId);
		const outputs = repo.listOutputs({ sessionId });
		assert.equal(outputs.length, 0, 'outputs should be deleted on project delete');
	});
});
