/**
 * Tests for session resolution with SQLite repository.
 *
 * Why: These tests ensure that SessionRepositoryDb produces correct behavior
 * for conversation routing and session lifecycle callbacks.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Binding, ConversationRef } from '@lherron/shared';
import type Database from 'better-sqlite3';
import { SessionRepositoryDb } from '../db/repositories/session-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Test Fixtures
// =============================================================================

function createTestBinding(
	projectId: string,
	conversation: ConversationRef,
	sessionId?: string,
): Binding {
	return {
		bindingId: randomUUID(),
		gatewayId: 'discord-test',
		projectId,
		conversation,
		createdAt: Date.now(),
		...(sessionId ? { sessionId } : {}),
	};
}

/**
 * Create a test project in the database.
 * This is required because sessions have a FK constraint to projects.
 */
function createTestProject(db: SqliteDatabase, projectId: string, stateDir: string): void {
	db.prepare(
		`
		INSERT OR IGNORE INTO projects (project_id, root_dir, created_at)
		VALUES (?, ?, ?)
	`,
	).run(projectId, path.join(stateDir, projectId), Date.now());
}

// =============================================================================
// Session Resolution Test Suite
// =============================================================================

describe('session resolution - SQLite', () => {
	let stateDir: string;
	let sqliteState: SqliteState | null = null;

	before(async () => {
		stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-session-db-test-'));
		fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });
	});

	after(async () => {
		sqliteState?.close();
		if (stateDir) {
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});

	function resetRepo(): SessionRepositoryDb {
		sqliteState?.close();
		sqliteState = null;
		const dbPath = path.join(stateDir, 'control-plane.db');
		if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
		if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
		if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);

		sqliteState = SqliteState.open({ stateDir });
		return new SessionRepositoryDb(sqliteState.db, stateDir);
	}

	test('creates default session when no sessions exist', () => {
		const repo = resetRepo();
		const projectId = `db-project-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState!.db, projectId, stateDir);
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'c1',
		};

		const result = repo.resolveSession(projectId, conversation, [], 'mock');

		assert.ok(result.session);
		assert.equal(result.created, true);
		assert.equal(result.session.projectId, projectId);
		assert.equal(result.session.status, 'active');
		assert.equal(result.session.backendKind, 'mock');
		assert.equal(result.session.name, 'Default');
	});

	test('reuses existing default session', () => {
		const repo = resetRepo();
		const projectId = `db-reuse-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState!.db, projectId, stateDir);
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'c2',
		};

		// First resolution creates session
		const first = repo.resolveSession(projectId, conversation, [], 'mock');
		assert.equal(first.created, true);

		// Second resolution reuses same session
		const second = repo.resolveSession(projectId, conversation, [], 'mock');
		assert.equal(second.created, false);
		assert.equal(second.session.sessionId, first.session.sessionId);
	});

	test('uses explicit binding sessionId when available', () => {
		const repo = resetRepo();
		const projectId = `db-explicit-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState!.db, projectId, stateDir);
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'c3',
		};

		// Create a session first
		const session = repo.createSession({ projectId, backendKind: 'mock', name: 'Explicit' });

		// Create binding pointing to this session
		const binding = createTestBinding(projectId, conversation, session.sessionId);

		// Resolve should return the bound session
		const result = repo.resolveSession(projectId, conversation, [binding], 'mock');
		assert.equal(result.created, false);
		assert.equal(result.session.sessionId, session.sessionId);
		assert.equal(result.session.name, 'Explicit');
	});

	test('creates dedicated session for Discord thread', () => {
		const repo = resetRepo();
		const projectId = `db-thread-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState!.db, projectId, stateDir);
		const threadId = `thread-${randomUUID().slice(0, 8)}`;
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'c4',
			threadId,
		};

		const result = repo.resolveSession(projectId, conversation, [], 'mock');

		assert.equal(result.created, true);
		assert.ok(result.session.name?.startsWith('Thread '));
		assert.equal(result.session.gatewayMeta?.discord?.channelId, 'c4');
		assert.equal(result.session.gatewayMeta?.discord?.threadId, threadId);
	});

	test('reuses existing thread session', () => {
		const repo = resetRepo();
		const projectId = `db-thread-reuse-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState!.db, projectId, stateDir);
		const threadId = `thread-${randomUUID().slice(0, 8)}`;
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'c5',
			threadId,
		};

		// First resolution creates thread session
		const first = repo.resolveSession(projectId, conversation, [], 'mock');
		assert.equal(first.created, true);

		// Second resolution reuses same thread session
		const second = repo.resolveSession(projectId, conversation, [], 'mock');
		assert.equal(second.created, false);
		assert.equal(second.session.sessionId, first.session.sessionId);
	});

	test('callback is invoked on session archive', () => {
		const repo = resetRepo();
		const projectId = `db-callback-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState!.db, projectId, stateDir);
		let removedSessionId: string | undefined;

		repo.setCallbacks({
			onSessionRemoved: (sessionId) => {
				removedSessionId = sessionId;
			},
		});

		const session = repo.createSession({ projectId, backendKind: 'mock' });
		repo.archiveSession(session.sessionId);

		assert.equal(removedSessionId, session.sessionId);
	});

	test('callback is invoked on session delete', () => {
		const repo = resetRepo();
		const projectId = `db-delete-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState!.db, projectId, stateDir);
		let removedSessionId: string | undefined;

		repo.setCallbacks({
			onSessionRemoved: (sessionId) => {
				removedSessionId = sessionId;
			},
		});

		const session = repo.createSession({ projectId, backendKind: 'mock' });
		repo.deleteSession(session.sessionId);

		assert.equal(removedSessionId, session.sessionId);
	});
});
