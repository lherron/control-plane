/**
 * Tests for media import and verification.
 *
 * Why: These tests verify that media metadata is correctly imported from legacy JSON files
 * to the SQLite database, and that the verification functions correctly detect matches
 * and mismatches. This is critical for Phase 6.8 - validating media import integrity.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { importLegacyData } from '../db/import.js';
import { SqliteState } from '../db/sqlite-state.js';
import {
	countMedia,
	getMediaCount,
	getMediaCountForProject,
	getMediaCountForRun,
	sampleMedia,
	verifyImport,
} from '../db/verify.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;

before(async () => {
	// Create temp directory for test state
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-media-verify-test-'));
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
	// Create minimal project and session files to avoid import errors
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

describe('media count verification', () => {
	test('counts match when no media exists', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const result = countMedia(sqliteState.db, stateDir);
		assert.equal(result.legacyCount, 0);
		assert.equal(result.dbCount, 0);
		assert.equal(result.match, true);
		assert.equal(result.skipped, 0);
	});

	test('counts match after importing media with complete pairs', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		// Create media with .json + .bin pairs
		const mediaId1 = randomUUID();
		const mediaId2 = randomUUID();

		const meta1 = {
			id: mediaId1,
			filename: 'image1.png',
			mimeType: 'image/png',
			size: 1024,
			createdAt: Date.now(),
		};
		const meta2 = {
			id: mediaId2,
			filename: 'document.pdf',
			mimeType: 'application/pdf',
			size: 2048,
			createdAt: Date.now(),
		};

		fs.writeFileSync(path.join(mediaDir, `${mediaId1}.json`), JSON.stringify(meta1));
		fs.writeFileSync(path.join(mediaDir, `${mediaId1}.bin`), Buffer.alloc(1024));
		fs.writeFileSync(path.join(mediaDir, `${mediaId2}.json`), JSON.stringify(meta2));
		fs.writeFileSync(path.join(mediaDir, `${mediaId2}.bin`), Buffer.alloc(2048));

		sqliteState = SqliteState.open({ stateDir });
		const stats = importLegacyData(sqliteState.db, stateDir);
		assert.equal(stats.media, 2, 'should import 2 media items');

		const result = countMedia(sqliteState.db, stateDir);
		assert.equal(result.legacyCount, 2);
		assert.equal(result.dbCount, 2);
		assert.equal(result.match, true);
		assert.equal(result.skipped, 0);
	});

	test('skipped count tracks media without .bin files', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		// Create one complete pair and one orphaned .json
		const completeId = randomUUID();
		const orphanId = randomUUID();

		fs.writeFileSync(
			path.join(mediaDir, `${completeId}.json`),
			JSON.stringify({ id: completeId, size: 100, createdAt: Date.now() }),
		);
		fs.writeFileSync(path.join(mediaDir, `${completeId}.bin`), Buffer.alloc(100));

		// Only .json, no .bin
		fs.writeFileSync(
			path.join(mediaDir, `${orphanId}.json`),
			JSON.stringify({ id: orphanId, size: 50, createdAt: Date.now() }),
		);

		sqliteState = SqliteState.open({ stateDir });
		const stats = importLegacyData(sqliteState.db, stateDir);
		assert.equal(stats.media, 1, 'should only import complete pairs');

		const result = countMedia(sqliteState.db, stateDir);
		assert.equal(result.legacyCount, 2, 'legacy count includes orphan .json');
		assert.equal(result.dbCount, 1, 'db only has complete import');
		assert.equal(result.skipped, 1, 'one orphan skipped');
		assert.equal(result.match, true, 'match is true when accounting for skipped');
	});
});

describe('media sample verification', () => {
	test('sampleMedia returns empty when no media exists', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const result = sampleMedia(sqliteState.db, stateDir, 5);
		assert.equal(result.entity, 'media');
		assert.equal(result.sampleSize, 0);
		assert.equal(result.matches, 0);
		assert.deepEqual(result.mismatches, []);
	});

	test('sampleMedia verifies matching records correctly', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		// Create 3 media items
		const mediaIds = [randomUUID(), randomUUID(), randomUUID()];
		for (let i = 0; i < mediaIds.length; i++) {
			const meta = {
				id: mediaIds[i],
				filename: `file${i}.txt`,
				mimeType: 'text/plain',
				size: 100 + i,
				createdAt: Date.now() + i,
			};
			fs.writeFileSync(path.join(mediaDir, `${mediaIds[i]}.json`), JSON.stringify(meta));
			fs.writeFileSync(path.join(mediaDir, `${mediaIds[i]}.bin`), Buffer.alloc(100 + i));
		}

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const result = sampleMedia(sqliteState.db, stateDir, 3);
		assert.equal(result.entity, 'media');
		assert.equal(result.sampleSize, 3);
		assert.equal(result.matches, 3);
		assert.deepEqual(result.mismatches, []);
	});

	test('sampleMedia detects mismatched data', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		const mediaId = randomUUID();
		const meta = {
			id: mediaId,
			filename: 'original.txt',
			mimeType: 'text/plain',
			size: 100,
			createdAt: Date.now(),
		};
		fs.writeFileSync(path.join(mediaDir, `${mediaId}.json`), JSON.stringify(meta));
		fs.writeFileSync(path.join(mediaDir, `${mediaId}.bin`), Buffer.alloc(100));

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		// Modify the legacy file to create a mismatch
		const modifiedMeta = { ...meta, filename: 'modified.txt' };
		fs.writeFileSync(path.join(mediaDir, `${mediaId}.json`), JSON.stringify(modifiedMeta));

		const result = sampleMedia(sqliteState.db, stateDir, 1);
		assert.equal(result.sampleSize, 1);
		assert.equal(result.matches, 0);
		assert.equal(result.mismatches.length, 1);
		assert.ok(
			result.mismatches[0].includes('filename mismatch'),
			`Expected filename mismatch, got: ${result.mismatches[0]}`,
		);
	});

	test('sampleMedia skips orphaned .json files', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		const completeId = randomUUID();
		const orphanId = randomUUID();

		// Complete pair
		fs.writeFileSync(
			path.join(mediaDir, `${completeId}.json`),
			JSON.stringify({ id: completeId, size: 100, createdAt: Date.now() }),
		);
		fs.writeFileSync(path.join(mediaDir, `${completeId}.bin`), Buffer.alloc(100));

		// Orphan .json (no .bin)
		fs.writeFileSync(
			path.join(mediaDir, `${orphanId}.json`),
			JSON.stringify({ id: orphanId, size: 50, createdAt: Date.now() }),
		);

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const result = sampleMedia(sqliteState.db, stateDir, 5);
		// sampleSize is 2 because it includes both .json files
		assert.equal(result.sampleSize, 2, 'sample includes both .json files');
		// 2 matches: complete pair matches, orphan is skipped (uses continue, so sample.length - mismatches = 2 - 0 = 2)
		// The sampleMedia function skips orphans without counting them as mismatches
		// This is correct behavior: orphans are expected to be skipped during import
		assert.equal(result.matches, 2, 'both processed without adding mismatches');
		assert.equal(result.mismatches.length, 0, 'orphan is not a mismatch, just skipped');
	});
});

describe('media direct count queries', () => {
	test('getMediaCount returns total media count', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		// Create 4 media items
		for (let i = 0; i < 4; i++) {
			const id = randomUUID();
			fs.writeFileSync(
				path.join(mediaDir, `${id}.json`),
				JSON.stringify({ id, size: 100, createdAt: Date.now() }),
			);
			fs.writeFileSync(path.join(mediaDir, `${id}.bin`), Buffer.alloc(100));
		}

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		assert.equal(getMediaCount(sqliteState.db), 4);
	});

	test('getMediaCountForProject returns count for specific project', () => {
		cleanupDb();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		// Create project first
		const projectId = 'media-project-test';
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
		fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(projects));
		fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify({ bindings: [] }));
		fs.writeFileSync(
			path.join(stateDir, 'sessions', 'index.json'),
			JSON.stringify({ v: 1, sessions: [] }),
		);

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		// Add media directly to DB with project association
		const stmt = sqliteState.db.prepare(`
			INSERT INTO media (media_id, filename, mime_type, size_bytes, created_at,
				storage_kind, storage_root_kind, relative_path, project_id)
			VALUES (?, ?, ?, ?, ?, 'file', 'cp_media_dir', ?, ?)
		`);
		stmt.run('media-1', 'test.png', 'image/png', 100, Date.now(), 'media-1.bin', projectId);
		stmt.run('media-2', 'test2.png', 'image/png', 200, Date.now(), 'media-2.bin', projectId);
		stmt.run('media-3', 'test3.png', 'image/png', 300, Date.now(), 'media-3.bin', null); // No project

		assert.equal(getMediaCount(sqliteState.db), 3);
		assert.equal(getMediaCountForProject(sqliteState.db, projectId), 2);
		assert.equal(getMediaCountForProject(sqliteState.db, 'nonexistent'), 0);
	});

	test('getMediaCountForRun returns count for specific run', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		// First need to create a run (input_content is required)
		const runId = randomUUID();
		sqliteState.db
			.prepare(
				`
			INSERT INTO runs (run_id, project_id, status, created_at, input_content)
			VALUES (?, ?, ?, ?, ?)
		`,
			)
			.run(runId, 'test-project', 'completed', Date.now(), 'test input content');

		// Add media with run association
		const stmt = sqliteState.db.prepare(`
			INSERT INTO media (media_id, filename, size_bytes, created_at,
				storage_kind, storage_root_kind, relative_path, run_id)
			VALUES (?, ?, ?, ?, 'file', 'cp_media_dir', ?, ?)
		`);
		stmt.run('media-r1', 'output.png', 100, Date.now(), 'media-r1.bin', runId);
		stmt.run('media-r2', 'output2.png', 200, Date.now(), 'media-r2.bin', runId);
		stmt.run('media-r3', 'other.png', 300, Date.now(), 'media-r3.bin', null); // No run

		assert.equal(getMediaCount(sqliteState.db), 3);
		assert.equal(getMediaCountForRun(sqliteState.db, runId), 2);
		assert.equal(getMediaCountForRun(sqliteState.db, 'nonexistent-run'), 0);
	});
});

describe('media in full verification report', () => {
	test('verifyImport includes media verification', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		// Create 2 media items
		for (let i = 0; i < 2; i++) {
			const id = randomUUID();
			fs.writeFileSync(
				path.join(mediaDir, `${id}.json`),
				JSON.stringify({ id, filename: `test${i}.txt`, size: 100, createdAt: Date.now() }),
			);
			fs.writeFileSync(path.join(mediaDir, `${id}.bin`), Buffer.alloc(100));
		}

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		const report = verifyImport(sqliteState.db, stateDir);

		// Find media count result
		const mediaCount = report.counts.find((c) => c.entity === 'media');
		assert.ok(mediaCount, 'report should include media count');
		assert.equal(mediaCount.legacyCount, 2);
		assert.equal(mediaCount.dbCount, 2);
		assert.equal(mediaCount.match, true);

		// Find media sample result
		const mediaSample = report.samples.find((s) => s.entity === 'media');
		assert.ok(mediaSample, 'report should include media sample');
		assert.equal(mediaSample.sampleSize, 2);
		assert.equal(mediaSample.matches, 2);
		assert.deepEqual(mediaSample.mismatches, []);

		// Overall report should pass
		assert.equal(report.allPassed, true);
	});

	test('verifyImport fails when media counts mismatch', () => {
		cleanupDb();
		setupMinimalLegacyFiles();
		// Clear media directory
		const mediaDir = path.join(stateDir, 'media');
		for (const f of fs.readdirSync(mediaDir)) {
			fs.rmSync(path.join(mediaDir, f));
		}

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		// Add media directly to DB without legacy file
		sqliteState.db
			.prepare(
				`
			INSERT INTO media (media_id, filename, size_bytes, created_at,
				storage_kind, storage_root_kind, relative_path)
			VALUES (?, ?, ?, ?, 'file', 'cp_media_dir', ?)
		`,
			)
			.run('orphan-db-media', 'orphan.png', 100, Date.now(), 'orphan.bin');

		const report = verifyImport(sqliteState.db, stateDir);

		const mediaCount = report.counts.find((c) => c.entity === 'media');
		assert.ok(mediaCount);
		assert.equal(mediaCount.legacyCount, 0);
		assert.equal(mediaCount.dbCount, 1);
		assert.equal(mediaCount.match, false, 'mismatch when DB has more than legacy');

		// Overall report should fail due to media mismatch
		assert.equal(report.allPassed, false);
	});
});
