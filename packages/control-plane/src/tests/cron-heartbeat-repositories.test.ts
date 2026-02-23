import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { CronJobsRepositoryDb } from '../db/repositories/cron-jobs-repository.js';
import { HeartbeatConfigRepositoryDb } from '../db/repositories/heartbeat-config-repository.js';
import { SystemEventsRepositoryDb } from '../db/repositories/system-events-repository.js';
import { SqliteState } from '../db/sqlite-state.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;

before(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-cron-heartbeat-repo-test-'));
});

after(() => {
	sqliteState?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

function resetDb(): void {
	sqliteState?.close();
	sqliteState = null;
	const dbPath = path.join(stateDir, 'control-plane.db');
	if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
	if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
	if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);
	sqliteState = SqliteState.open({ stateDir });
}

describe('CronJobsRepositoryDb', () => {
	test('creates, lists due jobs, and manages run lease', () => {
		resetDb();
		const repo = new CronJobsRepositoryDb(sqliteState!.db);
		const now = Date.now();

		const job = repo.createJob({
			projectId: 'p1',
			name: 'every 10m',
			sessionTarget: 'main',
			wakeMode: 'next-heartbeat',
			schedule: { kind: 'every', every: '10m' },
			payload: { kind: 'systemEvent', text: 'hello' },
			state: { nextRunAtMs: now - 1_000 },
		});

		const due = repo.listDueJobs(now);
		assert.equal(due.length, 1);
		assert.equal(due[0].jobId, job.jobId);

		assert.equal(repo.tryAcquireRunLease(job.jobId, now), true);
		assert.equal(repo.tryAcquireRunLease(job.jobId, now + 1), false);

		const afterLease = repo.getJob(job.jobId);
		assert.ok(afterLease?.state.runningAtMs);

		assert.equal(repo.clearRunLease(job.jobId), true);
		assert.equal(repo.getJob(job.jobId)?.state.runningAtMs, undefined);

		const updated = repo.updateJob(job.jobId, {
			state: { lastStatus: 'ok', lastRunAtMs: now, nextRunAtMs: now + 60_000 },
		});
		assert.equal(updated.state.lastStatus, 'ok');
		assert.ok((updated.state.nextRunAtMs ?? 0) > now);
	});
});

describe('SystemEventsRepositoryDb', () => {
	test('supports dedupe, context replacement, and claim lifecycle', () => {
		resetDb();
		const repo = new SystemEventsRepositoryDb(sqliteState!.db);

		const first = repo.enqueueEvent({
			projectId: 'p1',
			sessionId: 's1',
			kind: 'cron',
			contextKey: 'job-1',
			text: 'Run backup',
		});
		assert.equal(first.inserted, true);

		const deduped = repo.enqueueEvent({
			projectId: 'p1',
			sessionId: 's1',
			kind: 'cron',
			contextKey: 'job-1',
			text: 'Run backup',
		});
		assert.equal(deduped.deduped, true);

		const replaced = repo.enqueueEvent({
			projectId: 'p1',
			sessionId: 's1',
			kind: 'cron',
			contextKey: 'job-1',
			text: 'Run backup now',
		});
		assert.equal(replaced.replaced, true);

		const listed = repo.listEvents({ projectId: 'p1', sessionId: 's1' });
		assert.equal(listed.length, 1);
		assert.equal(listed[0].text, 'Run backup now');

		const claimed = repo.claimEvents({
			projectId: 'p1',
			sessionId: 's1',
			claimId: 'claim-1',
			limit: 10,
		});
		assert.equal(claimed.length, 1);
		assert.equal(claimed[0].claimedBy, 'claim-1');
		assert.equal(repo.countPending('p1', 's1'), 0);

		assert.equal(repo.releaseClaim('claim-1'), 1);
		assert.equal(repo.countPending('p1', 's1'), 1);

		repo.claimEvents({
			projectId: 'p1',
			sessionId: 's1',
			claimId: 'claim-2',
		});
		assert.equal(repo.drainClaim('claim-2'), 1);
		assert.equal(repo.listEvents({ projectId: 'p1', sessionId: 's1' }).length, 0);
	});
});

describe('HeartbeatConfigRepositoryDb', () => {
	test('upserts and clears nullable fields', () => {
		resetDb();
		const repo = new HeartbeatConfigRepositoryDb(sqliteState!.db);

		const created = repo.upsertConfig('p1', {
			enabled: true,
			sessionId: 's1',
			every: '30m',
			prompt: 'heartbeat prompt',
			ackMaxChars: 250,
			activeHours: {
				timezone: 'UTC',
				start: '09:00',
				end: '17:00',
			},
			target: { kind: 'last' },
			model: 'opus',
			harness: 'agent-sdk',
		});

		assert.equal(created.enabled, true);
		assert.equal(created.sessionId, 's1');
		assert.equal(created.every, '30m');

		const updated = repo.upsertConfig('p1', {
			sessionId: null,
			prompt: null,
			activeHours: null,
			target: null,
		});
		assert.equal(updated.sessionId, undefined);
		assert.equal(updated.prompt, undefined);
		assert.equal(updated.activeHours, undefined);
		assert.equal(updated.target, undefined);

		assert.equal(repo.listConfigs({ enabled: true }).length, 1);
		assert.equal(repo.deleteConfig('p1'), true);
		assert.equal(repo.getConfig('p1'), null);
	});
});
