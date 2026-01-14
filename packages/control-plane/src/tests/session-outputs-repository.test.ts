/**
 * Tests for session outputs repository functionality (Phase 6.10).
 *
 * Why: These tests verify that the SessionOutputsRepositoryDb correctly handles
 * session output metadata, path resolution, and the deref functionality used by
 * admin endpoints. This includes security validation, filtering, and cascade deletes.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { importLegacyData } from '../db/import.js';
import { SessionOutputsRepositoryDb } from '../db/repositories/session-outputs-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;
let sessionId: string;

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

function setupMinimalLegacyFiles() {
	// Create project first
	const projectId = 'test-project';
	const projects = {
		projects: {
			[projectId]: {
				projectId,
				rootDir: path.join(stateDir, projectId),
				createdAt: Date.now(),
				code: { skills: [], hooks: [], tools: [] },
			},
		},
	};

	// Create a session
	sessionId = randomUUID();
	const sessions = {
		v: 1,
		sessions: [
			{
				sessionId,
				projectId,
				status: 'active',
				createdAt: Date.now(),
				lastActivityAt: Date.now(),
				backendKind: 'mock',
			},
		],
	};

	fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(projects));
	fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify({ bindings: [] }));
	fs.writeFileSync(path.join(stateDir, 'sessions', 'index.json'), JSON.stringify(sessions));
}

describe('SessionOutputsRepositoryDb basic operations', () => {
	test('createOutput creates output with generated UUID', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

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
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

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
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);
		const result = repo.getOutput('nonexistent-id');
		assert.equal(result, null);
	});

	test('updateOutput modifies sizeBytes and contentHash', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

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
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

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
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output1.jsonl',
		});
		repo.createOutput({
			sessionId,
			kind: 'pi_session',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output2.jsonl',
		});
		repo.createOutput({
			sessionId,
			kind: 'sdk_transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'output3.jsonl',
		});

		const outputs = repo.listOutputs({ sessionId });
		assert.equal(outputs.length, 3);
	});

	test('listOutputs filters by kind', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'trans1.jsonl',
		});
		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'trans2.jsonl',
		});
		repo.createOutput({
			sessionId,
			kind: 'pi_session',
			storageRootKind: 'cp_state_dir',
			relativePath: 'pi.jsonl',
		});

		const transcripts = repo.listOutputs({ sessionId, kind: 'transcript' });
		assert.equal(transcripts.length, 2);
		for (const o of transcripts) {
			assert.equal(o.kind, 'transcript');
		}

		const piSessions = repo.listOutputs({ sessionId, kind: 'pi_session' });
		assert.equal(piSessions.length, 1);
	});

	test('listOutputs respects limit', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		for (let i = 0; i < 10; i++) {
			repo.createOutput({
				sessionId,
				kind: 'transcript',
				storageRootKind: 'cp_state_dir',
				relativePath: `output-${i}.jsonl`,
			});
		}

		const limited = repo.listOutputs({ sessionId, limit: 5 });
		assert.equal(limited.length, 5);
	});
});

describe('SessionOutputsRepositoryDb path lookup', () => {
	test('getOutputByPath finds output by session and path', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		const relativePath = 'unique/path/output.jsonl';
		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath,
		});

		const found = repo.getOutputByPath(sessionId, relativePath);
		assert.ok(found, 'should find output by path');
		assert.equal(found!.outputId, created.outputId);
	});

	test('getOutputByPath returns null for wrong session', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'specific.jsonl',
		});

		const found = repo.getOutputByPath('wrong-session-id', 'specific.jsonl');
		assert.equal(found, null);
	});
});

describe('SessionOutputsRepositoryDb storage root resolution', () => {
	test('cp_state_dir resolves to stateDir', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'subdir/file.jsonl',
		});

		const output = repo.getOutput(created.outputId);
		assert.ok(output?.resolvedPath);
		assert.ok(output!.resolvedPath!.startsWith(stateDir), 'should start with stateDir');
	});

	test('cp_transcripts_dir resolves to transcripts directory', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_transcripts_dir',
			relativePath: 'my-transcript.jsonl',
		});

		const output = repo.getOutput(created.outputId);
		assert.ok(output?.resolvedPath);
		const expectedTranscriptsDir = path.join(stateDir, 'transcripts');
		assert.ok(
			output!.resolvedPath!.startsWith(expectedTranscriptsDir) ||
				output!.resolvedPath!.includes('/transcripts/'),
			`should resolve to transcripts dir, got: ${output!.resolvedPath}`,
		);
	});

	test('cp_media_dir resolves to media directory', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_media_dir',
			relativePath: 'output.bin',
		});

		const output = repo.getOutput(created.outputId);
		assert.ok(output?.resolvedPath);
		const expectedMediaDir = path.join(stateDir, 'media');
		assert.ok(
			output!.resolvedPath!.startsWith(expectedMediaDir) ||
				output!.resolvedPath!.includes('/media/'),
			`should resolve to media dir, got: ${output!.resolvedPath}`,
		);
	});
});

describe('SessionOutputsRepositoryDb path validation', () => {
	test('rejects paths with .. segments', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		assert.throws(
			() => {
				repo.createOutput({
					sessionId,
					kind: 'transcript',
					storageRootKind: 'cp_state_dir',
					relativePath: '../../../etc/passwd',
				});
			},
			/invalid|traversal/i,
			'should reject path with .. segments',
		);
	});

	test('rejects absolute paths', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		assert.throws(
			() => {
				repo.createOutput({
					sessionId,
					kind: 'transcript',
					storageRootKind: 'cp_state_dir',
					relativePath: '/etc/passwd',
				});
			},
			/invalid|absolute/i,
			'should reject absolute paths',
		);
	});

	test('rejects empty relative paths', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		assert.throws(
			() => {
				repo.createOutput({
					sessionId,
					kind: 'transcript',
					storageRootKind: 'cp_state_dir',
					relativePath: '',
				});
			},
			/invalid|empty/i,
			'should reject empty paths',
		);
	});
});

describe('SessionOutputsRepositoryDb cascade deletes', () => {
	test('deleteOutputsForSession removes all outputs for session', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		// Create multiple outputs
		const output1 = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'out1.jsonl',
		});
		const output2 = repo.createOutput({
			sessionId,
			kind: 'pi_session',
			storageRootKind: 'cp_state_dir',
			relativePath: 'out2.jsonl',
		});

		// Verify they exist
		assert.ok(repo.getOutput(output1.outputId));
		assert.ok(repo.getOutput(output2.outputId));

		// Delete all for session
		const count = repo.deleteOutputsForSession(sessionId);
		assert.equal(count, 2);

		// Verify they're gone
		assert.equal(repo.getOutput(output1.outputId), null);
		assert.equal(repo.getOutput(output2.outputId), null);
	});
});

describe('SessionOutputsRepositoryDb getOutput ID validation', () => {
	test('getOutput returns null for invalid IDs', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		// These should return null due to ID validation
		assert.equal(repo.getOutput('../../../etc/passwd'), null);
		assert.equal(repo.getOutput(''), null);
	});

	test('getOutput accepts valid UUIDs', () => {
		cleanupDb();
		setupMinimalLegacyFiles();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new SessionOutputsRepositoryDb(sqliteState.db, stateDir);

		// Create an output
		const created = repo.createOutput({
			sessionId,
			kind: 'transcript',
			storageRootKind: 'cp_state_dir',
			relativePath: 'test.jsonl',
		});

		// Should find it with valid UUID
		const found = repo.getOutput(created.outputId);
		assert.ok(found);
		assert.equal(found!.outputId, created.outputId);
	});
});
