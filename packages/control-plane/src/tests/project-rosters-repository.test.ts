/**
 * Tests for project roster repository storage.
 *
 * Why: Project roster state is persisted in SQLite and must enforce one member
 * per role without duplicating entries across updates.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { WorkItemRosterMember } from '@lherron/shared';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { ProjectRosterRepositoryDb } from '../db/repositories/project-roster-repository.js';
import { SqliteState } from '../db/sqlite-state.js';
import {
	ProjectRosterRoleConflictError,
	bumpProjectRoster,
	upsertProjectRosterMember,
} from '../project-roster.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;
let projectId: string;

before(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-project-roster-test-'));
});

after(() => {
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
	projectId = 'test-project-roster';
	const projectRepo = new ProjectRepositoryDb(sqliteState.db, stateDir);
	projectRepo.upsertProject({ projectId, rootDir: path.join(stateDir, projectId) });
}

function createMember(roleName: string, now: number): WorkItemRosterMember {
	return {
		memberId: randomUUID(),
		roleName,
		persona: roleName,
		agentTarget: roleName,
		session: { activeSessionId: null },
		state: 'active',
		createdAt: now,
		createdBy: { kind: 'system', name: 'test' },
	};
}

describe('ProjectRosterRepositoryDb', () => {
	test('creates a roster and persists members', () => {
		setupDb();

		const repo = new ProjectRosterRepositoryDb(sqliteState!.db);
		const now = Date.now();
		const member = createMember('oracle', now);

		const result = repo.withRoster(projectId, { createIfMissing: true, now }, (roster) => {
			const updatedRoster = bumpProjectRoster(upsertProjectRosterMember(roster, member), now);
			return { roster: updatedRoster, value: member.memberId };
		});

		assert.ok(result);
		assert.equal(result?.created, true);

		const fetched = repo.getRoster(projectId);
		assert.ok(fetched);
		assert.equal(fetched?.members.length, 1);
		assert.equal(fetched?.members[0].roleName, 'oracle');
	});

	test('upserts role members without duplicating role names', () => {
		setupDb();

		const repo = new ProjectRosterRepositoryDb(sqliteState!.db);
		const now = Date.now();
		const member = createMember('oracle', now);

		repo.withRoster(projectId, { createIfMissing: true, now }, (roster) => {
			const updatedRoster = bumpProjectRoster(upsertProjectRosterMember(roster, member), now);
			return { roster: updatedRoster, value: member.memberId };
		});

		const now2 = now + 1000;
		repo.withRoster(projectId, { createIfMissing: true, now: now2 }, (roster) => {
			const existing = roster.members.find((item) => item.roleName === 'oracle');
			assert.ok(existing);
			const updatedMember: WorkItemRosterMember = {
				...existing,
				persona: 'Updated Oracle',
				updatedAt: now2,
				updatedBy: { kind: 'system', name: 'test' },
			};
			const updatedRoster = bumpProjectRoster(
				upsertProjectRosterMember(roster, updatedMember),
				now2,
			);
			return { roster: updatedRoster, value: updatedMember.memberId };
		});

		const fetched = repo.getRoster(projectId);
		assert.ok(fetched);
		assert.equal(fetched?.members.length, 1);
		assert.equal(fetched?.members[0].persona, 'Updated Oracle');
	});

	test('prevents duplicate role members on parallel upserts', async () => {
		setupDb();

		const repo = new ProjectRosterRepositoryDb(sqliteState!.db);
		const now = Date.now();
		const memberA = createMember('oracle', now);
		const memberB = createMember('oracle', now);

		const upsert = (member: WorkItemRosterMember, offset: number) =>
			new Promise<void>((resolve, reject) => {
				setImmediate(() => {
					try {
						repo.withRoster(projectId, { createIfMissing: true, now: now + offset }, (roster) => {
							const updatedRoster = bumpProjectRoster(
								upsertProjectRosterMember(roster, member),
								now + offset,
							);
							return { roster: updatedRoster, value: member.memberId };
						});
						resolve();
					} catch (error) {
						reject(error);
					}
				});
			});

		const results = await Promise.allSettled([upsert(memberA, 1), upsert(memberB, 2)]);
		const rejected = results.filter((result) => result.status === 'rejected');
		const fulfilled = results.filter((result) => result.status === 'fulfilled');

		assert.equal(fulfilled.length, 1);
		assert.equal(rejected.length, 1);
		assert.ok(rejected[0].status === 'rejected');
		assert.ok(rejected[0].reason instanceof ProjectRosterRoleConflictError);
	});
});
