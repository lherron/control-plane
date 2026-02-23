import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import type { NormalizedInput } from '@lherron/shared';
import { CronJobsRepositoryDb } from '../db/repositories/cron-jobs-repository.js';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { SessionRepositoryDb } from '../db/repositories/session-repository.js';
import { SystemEventsRepositoryDb } from '../db/repositories/system-events-repository.js';
import { SqliteState } from '../db/sqlite-state.js';
import type { GatewayServer } from '../gateway-server.js';
import type { RunManager } from '../run-manager.js';
import { CronSchedulerService } from '../scheduler/cron-scheduler.js';
import type { HeartbeatRunResult, HeartbeatService } from '../scheduler/heartbeat-service.js';

const PROJECT_ID = 'control-plane';

let stateDir = '';
let sqliteState: SqliteState | null = null;

beforeEach(async () => {
	sqliteState?.close();
	if (!stateDir) {
		stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-cron-scheduler-runtime-test-'));
	}
	const dbPath = path.join(stateDir, 'control-plane.db');
	for (const suffix of ['', '-wal', '-shm']) {
		const filePath = `${dbPath}${suffix}`;
		if (fs.existsSync(filePath)) fs.rmSync(filePath);
	}
	sqliteState = SqliteState.open({ stateDir });
});

after(() => {
	sqliteState?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

async function createContext() {
	const sqlite = sqliteState!;
	const registry = new ProjectRepositoryDb(sqlite.db, stateDir);
	await registry.load();
	const rootDir = fs.mkdtempSync(path.join(stateDir, 'project-root-'));
	registry.upsertProject({
		projectId: PROJECT_ID,
		rootDir,
	});

	const sessions = new SessionRepositoryDb(sqlite.db, stateDir);
	await sessions.load();

	const cronJobs = new CronJobsRepositoryDb(sqlite.db);
	const systemEvents = new SystemEventsRepositoryDb(sqlite.db);

	return { registry, sessions, cronJobs, systemEvents, rootDir };
}

function createRunsStub(overrides?: Record<string, unknown>): RunManager {
	const defaults = {
		enqueue: (_input: NormalizedInput) => ({ runId: 'run-default' }),
		waitForCompletion: async () => ({
			status: 'completed' as const,
			run: { finalOutput: 'ok' },
		}),
		cancelRun: () => ({ success: true, message: 'cancelled' }),
		getRunSummaries: () => [],
		getRun: () => undefined,
	};
	return {
		...(defaults as Record<string, unknown>),
		...(overrides ?? {}),
	} as unknown as RunManager;
}

function createHeartbeatStub(overrides?: {
	runOnce?: (args: {
		projectId: string;
		sessionId?: string;
		reasons?: string[];
	}) => Promise<HeartbeatRunResult>;
	requestHeartbeatNow?: (args: { projectId: string; sessionId?: string; reason: string }) => void;
}): HeartbeatService {
	const defaults = {
		runOnce: async () =>
			({
				status: 'ok',
				runId: 'hb-run',
				sessionId: 'hb-session',
				delivered: false,
				suppressed: true,
			}) as HeartbeatRunResult,
		requestHeartbeatNow: () => {},
	};
	return { ...defaults, ...overrides } as unknown as HeartbeatService;
}

describe('CronSchedulerService runtime', () => {
	test('main job with wakeMode=now falls back to requestHeartbeatNow when busy', async () => {
		const { registry, sessions, cronJobs, systemEvents } = await createContext();
		const runOnceCalls: Array<{ projectId: string; sessionId?: string; reasons?: string[] }> = [];
		const wakeCalls: Array<{ projectId: string; sessionId?: string; reason: string }> = [];

		const heartbeat = createHeartbeatStub({
			runOnce: async (args) => {
				runOnceCalls.push(args);
				return {
					status: 'skipped',
					sessionId: args.sessionId ?? 'unknown',
					reason: 'requests-in-flight',
				};
			},
			requestHeartbeatNow: (args) => {
				wakeCalls.push(args);
			},
		});

		const scheduler = new CronSchedulerService({
			cronJobs,
			systemEvents,
			sessions,
			runs: createRunsStub(),
			heartbeat,
			registry,
			gatewayServer: { sendMessage: () => true } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
		});

		const job = cronJobs.createJob({
			projectId: PROJECT_ID,
			name: 'main wake now',
			sessionTarget: 'main',
			wakeMode: 'now',
			schedule: { kind: 'every', every: '1m' },
			payload: { kind: 'systemEvent', text: 'check queue' },
			state: { nextRunAtMs: Date.now() - 1000 },
		});

		await scheduler.runJobNow(job.jobId);

		assert.equal(runOnceCalls.length, 1);
		assert.equal(runOnceCalls[0].projectId, PROJECT_ID);
		assert.deepEqual(runOnceCalls[0].reasons, [`cron:${job.jobId}`]);

		assert.equal(wakeCalls.length, 1);
		assert.equal(wakeCalls[0].projectId, PROJECT_ID);
		assert.equal(wakeCalls[0].reason, `cron:${job.jobId}`);
		assert.equal(wakeCalls[0].sessionId, runOnceCalls[0].sessionId);

		const queued = systemEvents.listEvents({
			projectId: PROJECT_ID,
			sessionId: runOnceCalls[0].sessionId ?? '',
		});
		assert.equal(queued.length, 1);
		assert.equal(queued[0].kind, 'cron');
		assert.equal(queued[0].contextKey, job.jobId);
		assert.equal(queued[0].text, 'check queue');
	});

	test('isolated job timeout records error, run metadata, and cron_run session source', async () => {
		const { registry, sessions, cronJobs, systemEvents } = await createContext();
		let enqueuedInput: NormalizedInput | null = null;
		let cancelCall: { projectId: string; runId?: string; sessionId?: string } | null = null;
		let interruptCall: { projectId: string; sessionId?: string; runId?: string } | null = null;

		const runs = createRunsStub({
			enqueue: (input: NormalizedInput) => {
				enqueuedInput = input;
				return { runId: 'run-timeout' };
			},
			waitForCompletion: async () => ({
				status: 'timeout' as const,
				run: { runId: 'run-timeout' },
			}),
			cancelRun: (projectId: string, runId?: string, sessionId?: string) => {
				cancelCall = { projectId, runId, sessionId };
				return { success: true, runId, message: 'cancelled' };
			},
		});

		const scheduler = new CronSchedulerService({
			cronJobs,
			systemEvents,
			sessions,
			runs,
			heartbeat: createHeartbeatStub(),
			registry,
			gatewayServer: { sendMessage: () => true } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
			interruptInFlight: async (projectId, opts) => {
				interruptCall = {
					projectId,
					sessionId: opts?.sessionId,
					runId: opts?.runId,
				};
			},
			errorBackoffBaseMs: 5_000,
			errorBackoffMaxMs: 5_000,
		});

		const before = Date.now();
		const job = cronJobs.createJob({
			projectId: PROJECT_ID,
			name: 'isolated timeout',
			sessionTarget: 'isolated',
			wakeMode: 'next-heartbeat',
			schedule: { kind: 'every', every: '1m' },
			payload: { kind: 'agentTurn', message: 'do work', timeoutSeconds: 1 },
			state: { nextRunAtMs: Date.now() - 1000 },
		});

		await scheduler.runJobNow(job.jobId);

		assert.ok(enqueuedInput);
		const capturedInput = enqueuedInput as NormalizedInput;
		assert.equal(capturedInput.metadata?.visibility, 'internal');
		assert.equal(capturedInput.metadata?.kind, 'cron.isolated');
		assert.equal(capturedInput.metadata?.cronJobId, job.jobId);

		assert.ok(cancelCall);
		const cancel = cancelCall as { projectId: string; runId?: string; sessionId?: string };
		assert.equal(cancel.projectId, PROJECT_ID);
		assert.equal(cancel.runId, 'run-timeout');
		assert.ok(interruptCall);
		const interrupt = interruptCall as { projectId: string; runId?: string };
		assert.equal(interrupt.projectId, PROJECT_ID);
		assert.equal(interrupt.runId, 'run-timeout');

		const updated = cronJobs.getJob(job.jobId);
		assert.ok(updated);
		assert.equal(updated?.state.lastStatus, 'error');
		assert.match(updated?.state.lastError ?? '', /timed out/i);
		assert.equal(updated?.state.lastRunId, 'run-timeout');
		assert.ok(updated?.state.lastRunSessionId);
		assert.ok((updated?.state.nextRunAtMs ?? 0) >= before + 5_000);

		const created = sessions
			.listSessionsForProject(PROJECT_ID)
			.find((session) => session.sessionId === updated?.state.lastRunSessionId);
		assert.ok(created);
		assert.equal(created?.source?.kind, 'batch');
		assert.equal(created?.source?.batchKind, 'cron_run');
		assert.equal(created?.source?.cronJobId, job.jobId);
		assert.ok(typeof created?.source?.runAtMs === 'number');
	});

	test('announce bestEffort delivery failure keeps successful run status', async () => {
		const { registry, sessions, cronJobs, systemEvents } = await createContext();
		const runs = createRunsStub({
			enqueue: () => ({ runId: 'run-ok' }),
			waitForCompletion: async () => ({
				status: 'completed' as const,
				run: { finalOutput: 'ship complete' },
			}),
		});

		const scheduler = new CronSchedulerService({
			cronJobs,
			systemEvents,
			sessions,
			runs,
			heartbeat: createHeartbeatStub(),
			registry,
			gatewayServer: { sendMessage: () => false } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
		});

		const job = cronJobs.createJob({
			projectId: PROJECT_ID,
			name: 'announce best effort',
			sessionTarget: 'isolated',
			wakeMode: 'next-heartbeat',
			schedule: { kind: 'every', every: '1m' },
			payload: { kind: 'agentTurn', message: 'ship it' },
			delivery: {
				mode: 'announce',
				target: { kind: 'binding', bindingId: 'missing-binding' },
				bestEffort: true,
			},
			state: { nextRunAtMs: Date.now() - 1000 },
		});

		await scheduler.runJobNow(job.jobId);

		const updated = cronJobs.getJob(job.jobId);
		assert.equal(updated?.state.lastStatus, 'ok');
		assert.equal(updated?.state.lastError, undefined);
		assert.equal(updated?.state.lastRunId, 'run-ok');
	});

	test('reaper removes stale cron_run sessions but preserves latest tracked session', async () => {
		const { registry, sessions, cronJobs, systemEvents } = await createContext();
		const now = Date.now();
		const retentionMs = 60_000;

		const keep = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'keep',
			source: {
				kind: 'batch',
				interactive: false,
				batchKind: 'cron_run',
				cronJobId: 'job-reaper',
				runAtMs: now - 3600_000,
			},
		});
		sessions.updateSession(keep.sessionId, { lastActivityAt: now - 3600_000 });

		const stale = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'stale',
			source: {
				kind: 'batch',
				interactive: false,
				batchKind: 'cron_run',
				cronJobId: 'job-reaper',
				runAtMs: now - 3600_000,
			},
		});
		sessions.updateSession(stale.sessionId, { lastActivityAt: now - 3600_000 });

		const fresh = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'fresh',
			source: {
				kind: 'batch',
				interactive: false,
				batchKind: 'cron_run',
				cronJobId: 'job-reaper',
				runAtMs: now,
			},
		});
		sessions.updateSession(fresh.sessionId, { lastActivityAt: now });

		cronJobs.createJob({
			projectId: PROJECT_ID,
			name: 'reaper job',
			sessionTarget: 'isolated',
			wakeMode: 'next-heartbeat',
			schedule: { kind: 'every', every: '1m' },
			payload: { kind: 'agentTurn', message: 'noop' },
			state: {
				nextRunAtMs: now + 3600_000,
				lastRunSessionId: keep.sessionId,
			},
		});

		const scheduler = new CronSchedulerService({
			cronJobs,
			systemEvents,
			sessions,
			runs: createRunsStub(),
			heartbeat: createHeartbeatStub(),
			registry,
			gatewayServer: { sendMessage: () => true } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
			sessionRetentionMs: retentionMs,
			reaperMinIntervalMs: 60_000,
		});

		await scheduler.forceTick();

		assert.ok(sessions.getSession(keep.sessionId));
		assert.equal(sessions.getSession(stale.sessionId), undefined);
		assert.ok(sessions.getSession(fresh.sessionId));
	});

	test('clears stale running lease and marks job errored on tick', async () => {
		const { registry, sessions, cronJobs, systemEvents } = await createContext();
		const now = Date.now();

		const job = cronJobs.createJob({
			projectId: PROJECT_ID,
			name: 'stale lease',
			sessionTarget: 'main',
			wakeMode: 'next-heartbeat',
			schedule: { kind: 'every', every: '1h' },
			payload: { kind: 'systemEvent', text: 'noop' },
			state: {
				nextRunAtMs: now + 3600_000,
				runningAtMs: now - 10_000,
			},
		});

		const scheduler = new CronSchedulerService({
			cronJobs,
			systemEvents,
			sessions,
			runs: createRunsStub(),
			heartbeat: createHeartbeatStub(),
			registry,
			gatewayServer: { sendMessage: () => true } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
			stuckRunMs: 1000,
		});

		await scheduler.forceTick();

		const updated = cronJobs.getJob(job.jobId);
		assert.ok(updated);
		assert.equal(updated?.state.runningAtMs, undefined);
		assert.equal(updated?.state.lastStatus, 'error');
		assert.equal(updated?.state.lastError, 'stuck run cleared');
	});
});
