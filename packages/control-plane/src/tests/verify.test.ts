/**
 * Tests for SQLite import verification.
 *
 * Why: These tests ensure the verification module correctly compares legacy JSON files
 * with SQLite database contents. This is critical for validating data integrity during
 * the migration from file-based to SQLite storage.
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
	countBindings,
	countProjects,
	countSessions,
	getBindingCount,
	getProjectCount,
	getSessionCount,
	verifyImport,
} from '../db/verify.js';

let stateDir: string;
let sqliteState: SqliteState;

before(async () => {
	// Create temp directory for test state
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-verify-test-'));
	fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });
});

after(async () => {
	sqliteState?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

describe('count verification', () => {
	test('counts match when legacy files are empty', () => {
		// Initialize SQLite without any legacy data
		sqliteState = SqliteState.open({ stateDir });

		const projectCount = countProjects(sqliteState.db, stateDir);
		assert.equal(projectCount.legacyCount, 0);
		assert.equal(projectCount.dbCount, 0);
		assert.equal(projectCount.match, true);

		const bindingCount = countBindings(sqliteState.db, stateDir);
		assert.equal(bindingCount.legacyCount, 0);
		assert.equal(bindingCount.dbCount, 0);
		assert.equal(bindingCount.match, true);

		const sessionCount = countSessions(sqliteState.db, stateDir);
		assert.equal(sessionCount.legacyCount, 0);
		assert.equal(sessionCount.dbCount, 0);
		assert.equal(sessionCount.match, true);

		sqliteState.close();
	});

	test('counts match after importing legacy data', () => {
		// Create test legacy data
		const testProjects = {
			projects: {
				'test-project-1': {
					projectId: 'test-project-1',
					rootDir: path.join(stateDir, 'project-1'),
					createdAt: Date.now(),
					permissionPolicy: { alwaysAllowTools: ['*'] },
					code: { skills: [], hooks: [], tools: [] },
				},
				'test-project-2': {
					projectId: 'test-project-2',
					rootDir: path.join(stateDir, 'project-2'),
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
					gatewayId: 'discord-test',
					projectId: 'test-project-1',
					conversation: { kind: 'discord', workspaceId: 'w1', channelId: 'c1' },
					createdAt: Date.now(),
				},
				{
					bindingId: randomUUID(),
					gatewayId: 'discord-test',
					projectId: 'test-project-2',
					conversation: { kind: 'discord', workspaceId: 'w1', channelId: 'c2' },
					createdAt: Date.now(),
				},
			],
		};

		const testSessions = {
			v: 1,
			sessions: [
				{
					sessionId: randomUUID(),
					projectId: 'test-project-1',
					status: 'active',
					createdAt: Date.now(),
					lastActivityAt: Date.now(),
					backendKind: 'mock',
				},
				{
					sessionId: randomUUID(),
					projectId: 'test-project-2',
					status: 'active',
					createdAt: Date.now(),
					lastActivityAt: Date.now(),
					backendKind: 'mock',
				},
				{
					sessionId: randomUUID(),
					projectId: 'test-project-1',
					status: 'archived',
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

		// Create fresh DB (remove old one first)
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });

		// Import legacy data
		const stats = importLegacyData(sqliteState.db, stateDir);
		assert.equal(stats.projects, 2);
		assert.equal(stats.bindings, 2);
		assert.equal(stats.sessions, 3);

		// Verify counts
		const projectCount = countProjects(sqliteState.db, stateDir);
		assert.equal(projectCount.legacyCount, 2);
		assert.equal(projectCount.dbCount, 2);
		assert.equal(projectCount.match, true);

		const bindingCount = countBindings(sqliteState.db, stateDir);
		assert.equal(bindingCount.legacyCount, 2);
		assert.equal(bindingCount.dbCount, 2);
		assert.equal(bindingCount.match, true);

		const sessionCount = countSessions(sqliteState.db, stateDir);
		assert.equal(sessionCount.legacyCount, 3);
		assert.equal(sessionCount.dbCount, 3);
		assert.equal(sessionCount.match, true);

		sqliteState.close();
	});

	test('skipped count is tracked for orphaned bindings', () => {
		// Create project and binding files, but binding references non-existent project
		const testProjects = {
			projects: {
				'valid-project': {
					projectId: 'valid-project',
					rootDir: path.join(stateDir, 'valid-project'),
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
					gatewayId: 'discord-test',
					projectId: 'valid-project',
					conversation: { kind: 'discord', workspaceId: 'w1', channelId: 'c1' },
					createdAt: Date.now(),
				},
				{
					bindingId: randomUUID(),
					gatewayId: 'discord-test',
					projectId: 'orphan-project', // Does not exist
					conversation: { kind: 'discord', workspaceId: 'w1', channelId: 'c2' },
					createdAt: Date.now(),
				},
			],
		};

		// Write legacy files
		fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify(testProjects));
		fs.writeFileSync(path.join(stateDir, 'bindings.json'), JSON.stringify(testBindings));
		fs.writeFileSync(
			path.join(stateDir, 'sessions', 'index.json'),
			JSON.stringify({ v: 1, sessions: [] }),
		);

		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		// Verify binding count accounts for skipped orphan
		const bindingCount = countBindings(sqliteState.db, stateDir);
		assert.equal(bindingCount.legacyCount, 2);
		assert.equal(bindingCount.dbCount, 1); // Only valid one imported
		assert.equal(bindingCount.skipped, 1);
		assert.equal(bindingCount.match, true); // 2 - 1 skipped = 1 in DB

		sqliteState.close();
	});
});

describe('full verification report', () => {
	test('verifyImport returns complete report', () => {
		// Create test data
		const testProjects = {
			projects: {
				'report-test-project': {
					projectId: 'report-test-project',
					rootDir: path.join(stateDir, 'report-test'),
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
					gatewayId: 'discord-report',
					projectId: 'report-test-project',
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
					projectId: 'report-test-project',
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

		// Create fresh DB
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		// Run full verification
		const report = verifyImport(sqliteState.db, stateDir);

		// Now includes projects, bindings, sessions, runs, recordings, wrkqActors, and media
		assert.equal(report.counts.length, 7);
		assert.equal(report.samples.length, 7);
		assert.equal(report.allPassed, true);
		assert.ok(report.timestamp > 0);

		// Check each count result
		const projectCount = report.counts.find((c) => c.entity === 'projects');
		assert.ok(projectCount);
		assert.equal(projectCount.match, true);

		const bindingCount = report.counts.find((c) => c.entity === 'bindings');
		assert.ok(bindingCount);
		assert.equal(bindingCount.match, true);

		const sessionCount = report.counts.find((c) => c.entity === 'sessions');
		assert.ok(sessionCount);
		assert.equal(sessionCount.match, true);

		// Runs and recordings should also match (empty in this test case)
		const runCount = report.counts.find((c) => c.entity === 'runs');
		assert.ok(runCount);
		assert.equal(runCount.match, true);

		const recordingCount = report.counts.find((c) => c.entity === 'recordings');
		assert.ok(recordingCount);
		assert.equal(recordingCount.match, true);

		// WrkqActors and media should also match (empty in this test case)
		const wrkqActorsCount = report.counts.find((c) => c.entity === 'wrkqActors');
		assert.ok(wrkqActorsCount);
		assert.equal(wrkqActorsCount.match, true);

		const mediaCount = report.counts.find((c) => c.entity === 'media');
		assert.ok(mediaCount);
		assert.equal(mediaCount.match, true);

		sqliteState.close();
	});
});

describe('direct count queries', () => {
	test('getProjectCount returns correct count', () => {
		const testProjects = {
			projects: {
				'count-test-1': {
					projectId: 'count-test-1',
					rootDir: path.join(stateDir, 'ct1'),
					createdAt: Date.now(),
					code: { skills: [], hooks: [], tools: [] },
				},
				'count-test-2': {
					projectId: 'count-test-2',
					rootDir: path.join(stateDir, 'ct2'),
					createdAt: Date.now(),
					code: { skills: [], hooks: [], tools: [] },
				},
				'count-test-3': {
					projectId: 'count-test-3',
					rootDir: path.join(stateDir, 'ct3'),
					createdAt: Date.now(),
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

		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });
		importLegacyData(sqliteState.db, stateDir);

		assert.equal(getProjectCount(sqliteState.db), 3);
		assert.equal(getBindingCount(sqliteState.db), 0);
		assert.equal(getSessionCount(sqliteState.db), 0);

		sqliteState.close();
	});
});
