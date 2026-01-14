/**
 * Tests for session resolution across file and DB modes.
 *
 * Why: These tests ensure that SessionRepository (file-based) and SessionRepositoryDb
 * (SQLite-backed) produce identical behavior for session resolution. This is critical
 * for the migration because session resolution affects conversation routing.
 *
 * Session resolution scenarios tested:
 * 1. Explicit binding with sessionId
 * 2. Discord thread auto-creation
 * 3. Default session fallback
 * 4. Callback mechanism for session removal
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
import { SessionRepository } from '../session-repository.js';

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
	db.prepare(`
		INSERT OR IGNORE INTO projects (project_id, root_dir, created_at)
		VALUES (?, ?, ?)
	`).run(projectId, path.join(stateDir, projectId), Date.now());
}

// =============================================================================
// Session Resolution Test Suite
// =============================================================================

describe('session resolution - file mode', () => {
	let stateDir: string;
	let repo: SessionRepository;

	before(async () => {
		stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-session-file-test-'));
		fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });
		repo = new SessionRepository(stateDir);
		await repo.load();
	});

	after(async () => {
		if (stateDir) {
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test('creates default session when no sessions exist', () => {
		const projectId = `file-project-${randomUUID().slice(0, 8)}`;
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
		const projectId = `file-reuse-${randomUUID().slice(0, 8)}`;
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
		const projectId = `file-explicit-${randomUUID().slice(0, 8)}`;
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
		const projectId = `file-thread-${randomUUID().slice(0, 8)}`;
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
		const projectId = `file-thread-reuse-${randomUUID().slice(0, 8)}`;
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
		const projectId = `file-callback-${randomUUID().slice(0, 8)}`;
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
		const projectId = `file-delete-${randomUUID().slice(0, 8)}`;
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

describe('session resolution - DB mode', () => {
	let stateDir: string;
	let sqliteState: SqliteState;
	let repo: SessionRepositoryDb;

	before(async () => {
		stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-session-db-test-'));
		fs.mkdirSync(path.join(stateDir, 'sessions'), { recursive: true });
		sqliteState = SqliteState.open({ stateDir });
		repo = new SessionRepositoryDb(sqliteState.db, stateDir);
		await repo.load();
	});

	after(async () => {
		sqliteState?.close();
		if (stateDir) {
			fs.rmSync(stateDir, { recursive: true, force: true });
		}
	});

	test('creates default session when no sessions exist', () => {
		const projectId = `db-project-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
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
		const projectId = `db-reuse-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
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
		const projectId = `db-explicit-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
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
		const projectId = `db-thread-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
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
		const projectId = `db-thread-reuse-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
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
		const projectId = `db-callback-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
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
		const projectId = `db-delete-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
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

	test('session persists to database', () => {
		const projectId = `db-persist-${randomUUID().slice(0, 8)}`;
		createTestProject(sqliteState.db, projectId, stateDir);
		const session = repo.createSession({
			projectId,
			backendKind: 'mock',
			name: 'Persist Test',
		});

		// Query database directly to verify persistence
		const row = sqliteState.db
			.prepare('SELECT session_id, name, status FROM sessions WHERE session_id = ?')
			.get(session.sessionId) as { session_id: string; name: string; status: string };

		assert.ok(row);
		assert.equal(row.session_id, session.sessionId);
		assert.equal(row.name, 'Persist Test');
		assert.equal(row.status, 'active');
	});
});

describe('session resolution - behavior parity', () => {
	let fileModeDir: string;
	let dbModeDir: string;
	let fileRepo: SessionRepository;
	let dbRepo: SessionRepositoryDb;
	let sqliteState: SqliteState;

	before(async () => {
		// Set up file mode
		fileModeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-parity-file-'));
		fs.mkdirSync(path.join(fileModeDir, 'sessions'), { recursive: true });
		fileRepo = new SessionRepository(fileModeDir);
		await fileRepo.load();

		// Set up DB mode
		dbModeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-parity-db-'));
		fs.mkdirSync(path.join(dbModeDir, 'sessions'), { recursive: true });
		sqliteState = SqliteState.open({ stateDir: dbModeDir });
		dbRepo = new SessionRepositoryDb(sqliteState.db, dbModeDir);
		await dbRepo.load();
	});

	after(async () => {
		sqliteState?.close();
		if (fileModeDir) {
			fs.rmSync(fileModeDir, { recursive: true, force: true });
		}
		if (dbModeDir) {
			fs.rmSync(dbModeDir, { recursive: true, force: true });
		}
	});

	test('both modes create default session with same behavior', () => {
		const projectId = 'parity-default';
		createTestProject(sqliteState.db, projectId, dbModeDir);
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'parity-c1',
		};

		const fileResult = fileRepo.resolveSession(projectId, conversation, [], 'mock');
		const dbResult = dbRepo.resolveSession(projectId, conversation, [], 'mock');

		// Both should create new sessions
		assert.equal(fileResult.created, dbResult.created);
		assert.equal(fileResult.session.status, dbResult.session.status);
		assert.equal(fileResult.session.name, dbResult.session.name);
		assert.equal(fileResult.session.backendKind, dbResult.session.backendKind);
	});

	test('both modes handle Discord threads identically', () => {
		const projectId = 'parity-thread';
		createTestProject(sqliteState.db, projectId, dbModeDir);
		const threadId = 'parity-thread-id';
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'parity-c2',
			threadId,
		};

		const fileResult = fileRepo.resolveSession(projectId, conversation, [], 'mock');
		const dbResult = dbRepo.resolveSession(projectId, conversation, [], 'mock');

		// Both should create new thread sessions
		assert.equal(fileResult.created, dbResult.created);
		assert.equal(
			fileResult.session.gatewayMeta?.discord?.threadId,
			dbResult.session.gatewayMeta?.discord?.threadId,
		);
		assert.ok(fileResult.session.name?.startsWith('Thread '));
		assert.ok(dbResult.session.name?.startsWith('Thread '));
	});

	test('both modes respect explicit binding sessionId', () => {
		const projectId = 'parity-explicit';
		createTestProject(sqliteState.db, projectId, dbModeDir);
		const conversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'parity-c3',
		};

		// Create sessions in both modes
		const fileSession = fileRepo.createSession({ projectId, backendKind: 'mock' });
		const dbSession = dbRepo.createSession({ projectId, backendKind: 'mock' });

		// Create bindings pointing to the sessions
		const fileBinding = createTestBinding(projectId, conversation, fileSession.sessionId);
		const dbBinding = createTestBinding(projectId, conversation, dbSession.sessionId);

		// Resolve should return the bound sessions (not create new ones)
		const fileResult = fileRepo.resolveSession(projectId, conversation, [fileBinding], 'mock');
		const dbResult = dbRepo.resolveSession(projectId, conversation, [dbBinding], 'mock');

		assert.equal(fileResult.created, false);
		assert.equal(dbResult.created, false);
		assert.equal(fileResult.session.sessionId, fileSession.sessionId);
		assert.equal(dbResult.session.sessionId, dbSession.sessionId);
	});

	test('both modes inherit channel binding for threads', () => {
		const projectId = 'parity-inherit';
		createTestProject(sqliteState.db, projectId, dbModeDir);
		const channelConversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'parity-c4',
		};
		const threadConversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'parity-c4',
			threadId: 'inherit-thread',
		};

		// Create sessions for the channel (not the thread)
		const fileSession = fileRepo.createSession({ projectId, backendKind: 'mock', name: 'Channel' });
		const dbSession = dbRepo.createSession({ projectId, backendKind: 'mock', name: 'Channel' });

		// Create channel bindings with sessionId (no threadId)
		const fileBinding = createTestBinding(projectId, channelConversation, fileSession.sessionId);
		const dbBinding = createTestBinding(projectId, channelConversation, dbSession.sessionId);

		// When resolving for a thread with a channel binding that has sessionId,
		// both should inherit the channel's session (channel fallback behavior)
		const fileResult = fileRepo.resolveSession(
			projectId,
			threadConversation,
			[fileBinding],
			'mock',
		);
		const dbResult = dbRepo.resolveSession(projectId, threadConversation, [dbBinding], 'mock');

		// Both should NOT create new sessions - they inherit from channel binding
		assert.equal(fileResult.created, false);
		assert.equal(dbResult.created, false);
		assert.equal(fileResult.session.sessionId, fileSession.sessionId);
		assert.equal(dbResult.session.sessionId, dbSession.sessionId);
		assert.equal(fileResult.session.name, 'Channel');
		assert.equal(dbResult.session.name, 'Channel');
	});

	test('both modes create thread sessions when no channel binding', () => {
		const projectId = 'parity-no-binding';
		createTestProject(sqliteState.db, projectId, dbModeDir);
		const threadConversation: ConversationRef = {
			kind: 'discord',
			workspaceId: 'w1',
			channelId: 'parity-c5',
			threadId: 'standalone-thread',
		};

		// No bindings - threads should get their own sessions
		const fileResult = fileRepo.resolveSession(projectId, threadConversation, [], 'mock');
		const dbResult = dbRepo.resolveSession(projectId, threadConversation, [], 'mock');

		// Both should create new thread sessions
		assert.equal(fileResult.created, true);
		assert.equal(dbResult.created, true);
		assert.ok(fileResult.session.name?.startsWith('Thread '));
		assert.ok(dbResult.session.name?.startsWith('Thread '));
	});

	test('touchSession updates lastActivityAt in both modes', async () => {
		const projectId = 'parity-touch';
		createTestProject(sqliteState.db, projectId, dbModeDir);

		const fileSession = fileRepo.createSession({ projectId, backendKind: 'mock' });
		const dbSession = dbRepo.createSession({ projectId, backendKind: 'mock' });

		const fileInitialActivity = fileSession.lastActivityAt;
		const dbInitialActivity = dbSession.lastActivityAt;

		// Wait a bit to ensure time difference
		await new Promise((resolve) => setTimeout(resolve, 10));

		fileRepo.touchSession(fileSession.sessionId);
		dbRepo.touchSession(dbSession.sessionId);

		const fileUpdated = fileRepo.getSession(fileSession.sessionId);
		const dbUpdated = dbRepo.getSession(dbSession.sessionId);

		assert.ok(fileUpdated);
		assert.ok(dbUpdated);
		assert.ok(fileUpdated.lastActivityAt > fileInitialActivity);
		assert.ok(dbUpdated.lastActivityAt > dbInitialActivity);
	});

	test('findByBackendSessionId works in both modes', () => {
		const projectId = 'parity-backend-find';
		createTestProject(sqliteState.db, projectId, dbModeDir);
		const backendSessionId = `backend-${randomUUID()}`;

		// Create sessions with backend refs
		const fileSession = fileRepo.createSession({
			projectId,
			backendKind: 'agent-sdk',
			backend: { sessionId: backendSessionId },
		});
		const dbSession = dbRepo.createSession({
			projectId,
			backendKind: 'agent-sdk',
			backend: { sessionId: backendSessionId },
		});

		// Find by backend session ID
		const fileFound = fileRepo.findByBackendSessionId(backendSessionId);
		const dbFound = dbRepo.findByBackendSessionId(backendSessionId);

		assert.ok(fileFound);
		assert.ok(dbFound);
		assert.equal(fileFound.sessionId, fileSession.sessionId);
		assert.equal(dbFound.sessionId, dbSession.sessionId);
	});
});
