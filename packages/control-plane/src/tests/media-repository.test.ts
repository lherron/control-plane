/**
 * Tests for media repository functionality (Phase 6.9).
 *
 * Why: These tests verify that the MediaRepositoryDb correctly handles media storage,
 * retrieval, and the deref functionality used by admin endpoints. This includes both
 * file-backed and DB-backed storage modes, path security validation, and filtering.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { importLegacyData } from '../db/import.js';
import { MediaRepositoryDb, MediaRepositoryFile } from '../db/repositories/media-repository.js';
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

function setupMinimalLegacyFiles() {
	const projects = {
		projects: {
			'test-project': {
				projectId: 'test-project',
				rootDir: path.join(stateDir, 'test-project'),
				createdAt: Date.now(),
				code: { skills: [], hooks: [], tools: [] },
			},
		},
	};
	fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(projects));
	fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify({ bindings: [] }));
	fs.writeFileSync(
		path.join(stateDir, 'sessions', 'index.json'),
		JSON.stringify({ v: 1, sessions: [] }),
	);
}

function clearMediaDir() {
	const mediaDir = path.join(stateDir, 'media');
	for (const f of fs.readdirSync(mediaDir)) {
		fs.rmSync(path.join(mediaDir, f));
	}
}

describe('MediaRepositoryDb file-backed storage', () => {
	test('storeMedia creates file and returns record with dataPath', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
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
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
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
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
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
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
		const result = repo.getMedia('nonexistent-id');
		assert.equal(result, null);
	});

	test('dataPath is correctly resolved from relative path', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
		const content = Buffer.from('path test', 'utf-8');

		const stored = repo.storeMedia(content, { filename: 'path-test.bin' });
		const expectedDir = path.join(stateDir, 'media');

		assert.ok(stored.dataPath!.startsWith(expectedDir), 'dataPath should be in media dir');
	});
});

describe('MediaRepositoryDb DB-backed storage', () => {
	test('storeMedia with preferDb stores content in database', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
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

	test('getMedia retrieves DB-backed media with content', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
		const content = Buffer.from('retrieve from db', 'utf-8');

		const stored = repo.storeMedia(content, {
			filename: 'db-get.txt',
			preferDb: true,
		});

		const retrieved = repo.getMedia(stored.id);
		assert.ok(retrieved, 'should find stored media');
		assert.equal(retrieved!.storageKind, 'db');
		assert.ok(retrieved!.data, 'should have data');
		assert.deepEqual(retrieved!.data, content);
	});

	test('large files fall back to file storage even with preferDb', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
		// Create content larger than MAX_DB_STORAGE_SIZE (256KB)
		const largeContent = Buffer.alloc(300 * 1024, 'x');

		const media = repo.storeMedia(largeContent, {
			filename: 'large.bin',
			preferDb: true,
		});

		assert.equal(media.storageKind, 'file', 'large files should fall back to file storage');
		assert.ok(media.dataPath, 'should have dataPath');
		assert.equal(media.data, undefined, 'should not have data in memory');
	});
});

describe('MediaRepositoryDb listing and filtering', () => {
	test('listMedia returns all media when no filters', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);

		repo.storeMedia(Buffer.from('1'), { filename: 'one.txt' });
		repo.storeMedia(Buffer.from('2'), { filename: 'two.txt' });
		repo.storeMedia(Buffer.from('3'), { filename: 'three.txt' });

		const list = repo.listMedia();
		assert.equal(list.length, 3);
	});

	test('listMedia filters by projectId', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);

		repo.storeMedia(Buffer.from('1'), { filename: 'one.txt', projectId: 'test-project' });
		repo.storeMedia(Buffer.from('2'), { filename: 'two.txt', projectId: 'test-project' });
		repo.storeMedia(Buffer.from('3'), { filename: 'three.txt' }); // No project

		const filtered = repo.listMedia({ projectId: 'test-project' });
		assert.equal(filtered.length, 2);
		for (const m of filtered) {
			assert.equal(m.projectId, 'test-project');
		}

		const noProject = repo.listMedia({ projectId: 'nonexistent' });
		assert.equal(noProject.length, 0);
	});

	test('listMedia respects limit', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);

		for (let i = 0; i < 10; i++) {
			repo.storeMedia(Buffer.from(`content-${i}`), { filename: `file-${i}.txt` });
		}

		const limited = repo.listMedia({ limit: 5 });
		assert.equal(limited.length, 5);
	});
});

describe('MediaRepositoryDb import functionality', () => {
	test('importFromFile imports legacy media correctly', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		clearMediaDir();

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const repo = new MediaRepositoryDb(sqliteState.db, stateDir);
		const id = randomUUID();

		// Create legacy media files
		const content = Buffer.from('legacy content', 'utf-8');
		const mediaDir = path.join(stateDir, 'media');
		fs.writeFileSync(path.join(mediaDir, `${id}.bin`), content);

		const meta = {
			id: id,
			filename: 'legacy.txt',
			mimeType: 'text/plain',
			size: content.length,
			createdAt: Date.now(),
		};

		// Import using the repository method
		repo.importFromFile(id, meta);

		const retrieved = repo.getMedia(id);
		assert.ok(retrieved, 'should find imported media');
		assert.equal(retrieved!.id, id);
		assert.equal(retrieved!.filename, 'legacy.txt');
		assert.equal(retrieved!.storageKind, 'file');
	});
});

describe('MediaRepositoryFile fallback', () => {
	test('MediaRepositoryFile stores and retrieves media', () => {
		cleanupDb();
		clearMediaDir();

		const repo = new MediaRepositoryFile(stateDir);
		const content = Buffer.from('file repo content', 'utf-8');

		const stored = repo.storeMedia(content, {
			filename: 'file-test.txt',
			mimeType: 'text/plain',
		});

		assert.ok(stored.id);
		assert.equal(stored.filename, 'file-test.txt');

		const retrieved = repo.getMedia(stored.id);
		assert.ok(retrieved);
		assert.equal(retrieved!.filename, 'file-test.txt');
	});

	test('MediaRepositoryFile list returns all media', () => {
		cleanupDb();
		clearMediaDir();

		const repo = new MediaRepositoryFile(stateDir);

		repo.storeMedia(Buffer.from('1'), { filename: 'a.txt' });
		repo.storeMedia(Buffer.from('2'), { filename: 'b.txt' });

		const list = repo.listMedia();
		assert.equal(list.length, 2);
	});
});
