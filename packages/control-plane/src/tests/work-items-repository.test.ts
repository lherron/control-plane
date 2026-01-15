/**
 * Tests for work item repositories (work items, roles, locks, events).
 *
 * Why: These tests ensure the new SQLite repositories correctly store and
 * retrieve coordination metadata without relying on higher-level services.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { WorkItemEventsRepositoryDb } from '../db/repositories/work-item-events-repository.js';
import { WorkItemLocksRepositoryDb } from '../db/repositories/work-item-locks-repository.js';
import { WorkItemRepositoryDb } from '../db/repositories/work-item-repository.js';
import { WorkItemRoleBindingsRepositoryDb } from '../db/repositories/work-item-roles-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;
let projectId: string;

before(async () => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-work-items-test-'));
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
}

describe('WorkItemRepositoryDb', () => {
	test('creates and retrieves work items', () => {
		setupDb();

		const repo = new WorkItemRepositoryDb(sqliteState!.db);
		const created = repo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-1', taskId: 'T-1' },
			policy: { allowedRoles: ['triager'] },
		});

		const fetched = repo.getWorkItem(created.workItemId);
		assert.ok(fetched);
		assert.equal(fetched!.projectId, projectId);
		assert.equal(fetched!.sourceKind, 'wrkq');
		assert.equal(fetched!.sourceRef.taskUuid, 'task-uuid-1');
	});

	test('finds work item by source', () => {
		setupDb();

		const repo = new WorkItemRepositoryDb(sqliteState!.db);
		const created = repo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-2' },
			policy: { allowedRoles: ['coordinator'] },
		});

		const found = repo.getWorkItemBySource({
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-2' },
			projectId,
		});

		assert.ok(found);
		assert.equal(found!.workItemId, created.workItemId);
	});

	test('updates work item fields', () => {
		setupDb();

		const repo = new WorkItemRepositoryDb(sqliteState!.db);
		const created = repo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-3' },
			policy: { allowedRoles: ['triager'] },
		});

		const updated = repo.updateWorkItem(created.workItemId, {
			blackboard: { plan: 'Do the thing' },
			archivedAt: Date.now(),
		});

		assert.equal(updated.blackboard?.plan, 'Do the thing');
		assert.ok(updated.archivedAt);
	});
});

describe('Work item role bindings', () => {
	test('upserts and removes role bindings', () => {
		setupDb();

		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const workItem = workItemRepo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-roles' },
			policy: { allowedRoles: ['triager', 'implementer'] },
		});

		const rolesRepo = new WorkItemRoleBindingsRepositoryDb(sqliteState!.db);
		const binding = rolesRepo.upsertRoleBinding({
			workItemId: workItem.workItemId,
			roleName: 'triager',
			enabled: true,
		});

		assert.equal(binding.roleName, 'triager');

		const roles = rolesRepo.listRoles(workItem.workItemId);
		assert.equal(roles.length, 1);

		const removed = rolesRepo.removeRoleBinding(workItem.workItemId, 'triager');
		assert.equal(removed, true);
	});
});

describe('Work item locks', () => {
	test('creates and releases locks', () => {
		setupDb();

		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const workItem = workItemRepo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-locks' },
			policy: { allowedRoles: ['implementer'] },
		});

		const locksRepo = new WorkItemLocksRepositoryDb(sqliteState!.db);
		const lock = locksRepo.createLock({
			workItemId: workItem.workItemId,
			resource: 'repo_write',
			mode: 'exclusive',
			expiresAt: Date.now() + 60_000,
		});

		assert.equal(lock.workItemId, workItem.workItemId);

		const active = locksRepo.listLocks({ workItemId: workItem.workItemId });
		assert.equal(active.length, 1);

		const released = locksRepo.releaseLock(lock.lockId);
		assert.ok(released.releasedAt);
	});
});

describe('Work item events', () => {
	test('appends and lists events', () => {
		setupDb();

		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const workItem = workItemRepo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-events' },
			policy: { allowedRoles: ['triager'] },
		});

		const eventsRepo = new WorkItemEventsRepositoryDb(sqliteState!.db);
		eventsRepo.appendEvent({
			workItemId: workItem.workItemId,
			type: 'note',
			payload: { message: 'hello' },
		});

		const events = eventsRepo.listEvents({ workItemId: workItem.workItemId });
		assert.equal(events.length, 1);
		assert.equal(events[0].type, 'note');
	});
});
