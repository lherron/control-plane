/**
 * Tests for WorkItemCoordinator and WorkItemLockManager.
 *
 * Why: Validate multi-agent role enforcement and lock compatibility without
 * relying on higher-level routers.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { WorkItemLocksRepositoryDb } from '../db/repositories/work-item-locks-repository.js';
import { WorkItemRepositoryDb } from '../db/repositories/work-item-repository.js';
import { WorkItemRoleBindingsRepositoryDb } from '../db/repositories/work-item-roles-repository.js';
import { SqliteState } from '../db/sqlite-state.js';
import type { WrkqCli } from '../services/wrkq-cli.js';
import {
	WorkItemCoordinator,
	WorkItemMutationError,
	WorkItemTransitionError,
} from '../work-items/coordinator.js';
import { WorkItemLockConflictError, WorkItemLockManager } from '../work-items/lock-manager.js';
import type { WrkqCatTask } from '../wrkq-router/shared.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;
let projectId: string;

before(async () => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-work-item-coordinator-test-'));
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

describe('WorkItemLockManager', () => {
	test('enforces shared/exclusive compatibility', () => {
		setupDb();
		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const workItem = workItemRepo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-locks-1' },
			policy: { allowedRoles: ['implementer'] },
		});
		const locksRepo = new WorkItemLocksRepositoryDb(sqliteState!.db);
		const lockManager = new WorkItemLockManager({ locks: locksRepo, now: () => Date.now() });

		lockManager.acquireLock({
			workItemId: workItem.workItemId,
			resource: 'repo_read',
			mode: 'shared',
			holderRunId: 'run-a',
		});
		lockManager.acquireLock({
			workItemId: workItem.workItemId,
			resource: 'repo_read',
			mode: 'shared',
			holderRunId: 'run-b',
		});

		assert.throws(() => {
			lockManager.acquireLock({
				workItemId: workItem.workItemId,
				resource: 'repo_read',
				mode: 'exclusive',
				holderRunId: 'run-c',
			});
		}, WorkItemLockConflictError);
	});

	test('expires locks before re-acquiring', () => {
		setupDb();
		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const workItem = workItemRepo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-locks-2' },
			policy: { allowedRoles: ['implementer'] },
		});
		const locksRepo = new WorkItemLocksRepositoryDb(sqliteState!.db);
		let now = 1_000;
		const lockManager = new WorkItemLockManager({
			locks: locksRepo,
			now: () => now,
			defaultTtlMs: 10,
		});

		lockManager.acquireLock({
			workItemId: workItem.workItemId,
			resource: 'repo_write',
			mode: 'exclusive',
			holderRunId: 'run-a',
			ttlMs: 5,
		});

		now += 20;

		const lock = lockManager.acquireLock({
			workItemId: workItem.workItemId,
			resource: 'repo_write',
			mode: 'exclusive',
			holderRunId: 'run-b',
			ttlMs: 5,
		});

		assert.equal(lock.holderRunId, 'run-b');
	});
});

describe('WorkItemCoordinator', () => {
	test('creates work item bindings from task snapshot', async () => {
		setupDb();
		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const rolesRepo = new WorkItemRoleBindingsRepositoryDb(sqliteState!.db);
		const lockManager = new WorkItemLockManager({
			locks: new WorkItemLocksRepositoryDb(sqliteState!.db),
		});
		const wrkqCli = { runJson: async () => [] } as unknown as WrkqCli;
		const coordinator = new WorkItemCoordinator({
			workItems: workItemRepo,
			workItemRoles: rolesRepo,
			lockManager,
			wrkqCli,
		});

		const task = {
			uuid: 'task-uuid-1',
			id: 'T-00001',
			slug: 'task-1',
			title: 'Task 1',
			state: 'draft',
			priority: 1,
			kind: 'task',
			etag: 1,
			created_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
			project_uuid: 'project-uuid',
			project_id: projectId,
		};

		const result = await coordinator.ensureWorkItemForWrkqTask({
			projectId,
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: task.uuid, taskId: task.id },
			task: task as WrkqCatTask,
			allowedRoles: ['triager'],
		});

		assert.equal(result.created, true);
		assert.equal(result.workItem.taskStateCache, 'draft');
		assert.equal(result.roles.length, 1);
		assert.equal(result.roles[0].roleName, 'triager');
	});

	test('rejects disallowed WRKQ transitions', async () => {
		setupDb();
		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const rolesRepo = new WorkItemRoleBindingsRepositoryDb(sqliteState!.db);
		const lockManager = new WorkItemLockManager({
			locks: new WorkItemLocksRepositoryDb(sqliteState!.db),
		});

		const workItem = workItemRepo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-2', taskId: 'T-00002' },
			policy: { allowedRoles: ['implementer'] },
		});
		rolesRepo.upsertRoleBinding({
			workItemId: workItem.workItemId,
			roleName: 'implementer',
			enabled: true,
		});

		const task = {
			uuid: 'task-uuid-2',
			id: 'T-00002',
			slug: 'task-2',
			title: 'Task 2',
			state: 'draft',
			priority: 1,
			kind: 'task',
			etag: 1,
			created_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
			project_uuid: 'project-uuid',
			project_id: projectId,
		};

		const wrkqCli = {
			runJson: async () => [task],
			runText: async () => {
				throw new Error('wrkq set should not be called for invalid transition');
			},
		} as unknown as WrkqCli;

		const coordinator = new WorkItemCoordinator({
			workItems: workItemRepo,
			workItemRoles: rolesRepo,
			lockManager,
			wrkqCli,
		});

		await assert.rejects(
			coordinator.applyTaskPatch({
				workItemId: workItem.workItemId,
				roleName: 'implementer',
				actorSlug: 'system',
				patch: { state: 'open' },
			}),
			WorkItemTransitionError,
		);
	});

	test('rejects label changes for comment-only roles', async () => {
		setupDb();
		const workItemRepo = new WorkItemRepositoryDb(sqliteState!.db);
		const rolesRepo = new WorkItemRoleBindingsRepositoryDb(sqliteState!.db);
		const lockManager = new WorkItemLockManager({
			locks: new WorkItemLocksRepositoryDb(sqliteState!.db),
		});

		const workItem = workItemRepo.createWorkItem({
			projectId,
			sourceKind: 'wrkq',
			sourceRef: { dbPath: '/tmp/wrkq.db', taskUuid: 'task-uuid-3', taskId: 'T-00003' },
			policy: { allowedRoles: ['reviewer'] },
		});
		rolesRepo.upsertRoleBinding({
			workItemId: workItem.workItemId,
			roleName: 'reviewer',
			enabled: true,
		});

		const task = {
			uuid: 'task-uuid-3',
			id: 'T-00003',
			slug: 'task-3',
			title: 'Task 3',
			state: 'open',
			priority: 1,
			kind: 'task',
			etag: 1,
			created_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
			project_uuid: 'project-uuid',
			project_id: projectId,
		};

		const wrkqCli = {
			runJson: async () => [task],
			runText: async () => {
				throw new Error('wrkq set should not be called for invalid mutation');
			},
		} as unknown as WrkqCli;

		const coordinator = new WorkItemCoordinator({
			workItems: workItemRepo,
			workItemRoles: rolesRepo,
			lockManager,
			wrkqCli,
		});

		await assert.rejects(
			coordinator.applyTaskPatch({
				workItemId: workItem.workItemId,
				roleName: 'reviewer',
				actorSlug: 'system',
				patch: { labels: ['needs-review'] },
			}),
			WorkItemMutationError,
		);
	});
});
