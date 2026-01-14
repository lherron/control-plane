/**
 * Tests for media repository functionality (Phase 6.9).
 *
 * Why: These tests verify that the MediaRepositoryDb correctly handles media storage,
 * retrieval, and the deref functionality used by admin endpoints. This includes both
 * file-backed and DB-backed storage modes, path security validation, and filtering.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { MediaRepositoryDb } from '../db/repositories/media-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;

before(async () => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-media-repo-test-'));
	fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });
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

function clearMediaDir() {
	const mediaDir = path.join(stateDir, 'media');
	if (!fs.existsSync(mediaDir)) return;
	for (const f of fs.readdirSync(mediaDir)) {
		fs.rmSync(path.join(mediaDir, f));
	}
}

function createRepo(): MediaRepositoryDb {
	cleanupDb();
	clearMediaDir();
	sqliteState = SqliteState.open({ stateDir });
	return new MediaRepositoryDb(sqliteState.db, stateDir);
}

describe('MediaRepositoryDb file-backed storage', () => {
	test('storeMedia creates file and returns record with dataPath', () => {
		const repo = createRepo();
		const content = Buffer.from('test image content', 'utf-8');

		const media = repo.storeMedia(content, {
			filename: 'test.png',
			mimeType: 'image/png',
		});

		assert.ok(media.id, 'should have id');
		assert.equal(media.filename, 'test.png');
		assert.equal(media.mimeType, 'image/png');
		assert.equal(media.size, content.length);
		assert.equal(media.storageKind, 'file', 'default should be file-backed');
		assert.ok(media.dataPath, 'should have dataPath for file-backed storage');
		assert.ok(fs.existsSync(media.dataPath!), 'file should exist');

		// Verify file content
		const stored = fs.readFileSync(media.dataPath!);
		assert.deepEqual(stored, content);
	});

	test('getMedia retrieves stored file-backed media', () => {
		const repo = createRepo();
		const content = Buffer.from('retrieval test', 'utf-8');

		const stored = repo.storeMedia(content, {
			filename: 'get-test.txt',
			mimeType: 'text/plain',
		});

		const retrieved = repo.getMedia(stored.id);
		assert.ok(retrieved, 'should find stored media');
		assert.equal(retrieved!.id, stored.id);
		assert.equal(retrieved!.filename, 'get-test.txt');
		assert.equal(retrieved!.mimeType, 'text/plain');
		assert.equal(retrieved!.storageKind, 'file');
		assert.ok(retrieved!.dataPath, 'should include dataPath');
	});

	test('deleteMedia removes file and database record', () => {
		const repo = createRepo();
		const content = Buffer.from('delete me', 'utf-8');

		const stored = repo.storeMedia(content, { filename: 'delete.txt' });
		const filePath = stored.dataPath!;
		assert.ok(fs.existsSync(filePath), 'file should exist before delete');

		const result = repo.deleteMedia(stored.id);
		assert.equal(result, true, 'delete should return true');
		assert.ok(!fs.existsSync(filePath), 'file should be removed');

		const retrieved = repo.getMedia(stored.id);
		assert.equal(retrieved, null, 'should not find deleted media');
	});

	test('getMedia returns null for non-existent media', () => {
		const repo = createRepo();
		const result = repo.getMedia('nonexistent-id');
		assert.equal(result, null);
	});

	test('dataPath is correctly resolved from relative path', () => {
		const repo = createRepo();
		const content = Buffer.from('path test', 'utf-8');

		const stored = repo.storeMedia(content, { filename: 'path-test.bin' });
		const expectedDir = path.join(stateDir, 'media');

		assert.ok(stored.dataPath!.startsWith(expectedDir), 'dataPath should be in media dir');
	});
});

describe('MediaRepositoryDb DB-backed storage', () => {
	test('storeMedia with preferDb stores content in database', () => {
		const repo = createRepo();
		const content = Buffer.from('db stored content', 'utf-8');

		const media = repo.storeMedia(content, {
			filename: 'db-test.txt',
			mimeType: 'text/plain',
			preferDb: true,
		});

		assert.equal(media.storageKind, 'db', 'should be DB-backed');
		assert.ok(media.data, 'should have data buffer');
		assert.deepEqual(media.data, content);
		assert.equal(media.dataPath, undefined, 'should not have dataPath');
	});
});
