import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import type { NormalizedInput } from '@lherron/shared';
import { HeartbeatConfigRepositoryDb } from '../db/repositories/heartbeat-config-repository.js';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { SessionRepositoryDb } from '../db/repositories/session-repository.js';
import { SystemEventsRepositoryDb } from '../db/repositories/system-events-repository.js';
import { SqliteState } from '../db/sqlite-state.js';
import type { GatewayServer } from '../gateway-server.js';
import type { RunManager } from '../run-manager.js';
import { HeartbeatService } from '../scheduler/heartbeat-service.js';

const PROJECT_ID = 'control-plane';

let stateDir = '';
let sqliteState: SqliteState | null = null;

beforeEach(async () => {
	sqliteState?.close();
	if (!stateDir) {
		stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-heartbeat-runtime-test-'));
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
	const rootDir = fs.mkdtempSync(path.join(stateDir, 'heartbeat-project-root-'));
	registry.upsertProject({
		projectId: PROJECT_ID,
		rootDir,
	});

	const sessions = new SessionRepositoryDb(sqlite.db, stateDir);
	await sessions.load();

	const heartbeatConfigs = new HeartbeatConfigRepositoryDb(sqlite.db);
	const systemEvents = new SystemEventsRepositoryDb(sqlite.db);
	return { registry, sessions, heartbeatConfigs, systemEvents, rootDir };
}

function createRunsStub(overrides?: Record<string, unknown>): RunManager {
	const defaults = {
		getActiveRunForSession: () => undefined,
		getQueueDepthForSession: () => 0,
		enqueue: (_input: NormalizedInput) => ({ runId: 'run-heartbeat' }),
		waitForCompletion: async () => ({
			status: 'completed' as const,
			run: { finalOutput: 'HEARTBEAT_OK' },
		}),
		getRunSummaries: () => [],
		getRun: () => undefined,
	};
	return {
		...(defaults as Record<string, unknown>),
		...(overrides ?? {}),
	} as unknown as RunManager;
}

describe('HeartbeatService runtime', () => {
	test('skips when HEARTBEAT.md is effectively empty and no bypass reason exists', async () => {
		const { registry, sessions, heartbeatConfigs, systemEvents, rootDir } = await createContext();
		fs.writeFileSync(path.join(rootDir, 'HEARTBEAT.md'), '# Heartbeat\n\n- [ ]\n', 'utf-8');
		const session = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'Default',
			source: { kind: 'batch', interactive: false },
		});
		heartbeatConfigs.upsertConfig(PROJECT_ID, {
			enabled: true,
			sessionId: session.sessionId,
		});

		let enqueueCalled = false;
		const runs = createRunsStub({
			enqueue: () => {
				enqueueCalled = true;
				return { runId: 'unexpected' };
			},
		});

		const heartbeat = new HeartbeatService({
			heartbeatConfigs,
			systemEvents,
			sessions,
			runs,
			registry,
			gatewayServer: { sendMessage: () => true } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
			busyRetryDelayMs: 1,
			wakeNowBusyMaxWaitMs: 1,
		});

		const result = await heartbeat.runOnce({
			projectId: PROJECT_ID,
			sessionId: session.sessionId,
			reasons: ['interval'],
		});

		assert.equal(result.status, 'skipped');
		assert.equal(result.reason, 'empty-heartbeat-file');
		assert.equal(enqueueCalled, false);
	});

	test('pending system events bypass empty HEARTBEAT.md and silent token suppresses delivery', async () => {
		const { registry, sessions, heartbeatConfigs, systemEvents, rootDir } = await createContext();
		fs.writeFileSync(path.join(rootDir, 'HEARTBEAT.md'), '# Heartbeat\n\n- [ ]\n', 'utf-8');
		const session = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'Default',
			source: { kind: 'batch', interactive: false },
		});
		heartbeatConfigs.upsertConfig(PROJECT_ID, {
			enabled: true,
			sessionId: session.sessionId,
		});
		systemEvents.enqueueEvent({
			projectId: PROJECT_ID,
			sessionId: session.sessionId,
			kind: 'cron',
			contextKey: 'job-1',
			text: 'please check builds',
		});

		let sentCount = 0;
		const runs = createRunsStub({
			enqueue: () => ({ runId: 'hb-run-1' }),
			waitForCompletion: async () => ({
				status: 'completed' as const,
				run: { finalOutput: 'HEARTBEAT_OK' },
			}),
		});
		const heartbeat = new HeartbeatService({
			heartbeatConfigs,
			systemEvents,
			sessions,
			runs,
			registry,
			gatewayServer: {
				sendMessage: () => {
					sentCount += 1;
					return true;
				},
			} as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
		});

		const result = await heartbeat.runOnce({
			projectId: PROJECT_ID,
			sessionId: session.sessionId,
			reasons: ['interval'],
		});

		assert.equal(result.status, 'ok');
		assert.equal(result.delivered, false);
		assert.equal(result.suppressed, true);
		assert.equal(result.reason, 'silent-token');
		assert.equal(sentCount, 0);
		assert.equal(systemEvents.countPending(PROJECT_ID, session.sessionId), 0);
		assert.equal(
			systemEvents.listEvents({
				projectId: PROJECT_ID,
				sessionId: session.sessionId,
				includeClaimed: true,
			}).length,
			0,
		);
	});

	test('delivers non-silent output to explicit conversation target', async () => {
		const { registry, sessions, heartbeatConfigs, systemEvents } = await createContext();
		const session = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'Default',
			source: { kind: 'batch', interactive: false },
		});
		heartbeatConfigs.upsertConfig(PROJECT_ID, {
			enabled: true,
			sessionId: session.sessionId,
			target: {
				kind: 'conversation',
				gatewayId: 'discord',
				conversation: {
					kind: 'discord',
					channelId: '123',
					threadId: '456',
				},
			},
		});

		const sendCalls: Array<{
			gatewayId: string;
			channelId: string;
			content: string;
			threadId?: string;
		}> = [];
		const runs = createRunsStub({
			enqueue: () => ({ runId: 'hb-run-2' }),
			waitForCompletion: async () => ({
				status: 'completed' as const,
				run: { finalOutput: 'Deployment finished successfully' },
			}),
		});
		const heartbeat = new HeartbeatService({
			heartbeatConfigs,
			systemEvents,
			sessions,
			runs,
			registry,
			gatewayServer: {
				sendMessage: (gatewayId: string, channelId: string, content: string, threadId?: string) => {
					sendCalls.push({ gatewayId, channelId, content, threadId });
					return true;
				},
			} as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
		});

		const result = await heartbeat.runOnce({
			projectId: PROJECT_ID,
			sessionId: session.sessionId,
			reasons: ['manual:test'],
		});

		assert.equal(result.status, 'ok');
		assert.equal(result.delivered, true);
		assert.equal(result.suppressed, false);
		assert.equal(sendCalls.length, 1);
		assert.deepEqual(sendCalls[0], {
			gatewayId: 'discord',
			channelId: '123',
			content: 'Deployment finished successfully',
			threadId: '456',
		});
	});

	test('returns requests-in-flight when active run exists and no busy wait is requested', async () => {
		const { registry, sessions, heartbeatConfigs, systemEvents } = await createContext();
		const session = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'Default',
			source: { kind: 'batch', interactive: false },
		});
		heartbeatConfigs.upsertConfig(PROJECT_ID, {
			enabled: true,
			sessionId: session.sessionId,
		});

		const runs = createRunsStub({
			getActiveRunForSession: () => ({ runId: 'active-run' }),
		});
		const heartbeat = new HeartbeatService({
			heartbeatConfigs,
			systemEvents,
			sessions,
			runs,
			registry,
			gatewayServer: { sendMessage: () => true } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
			busyRetryDelayMs: 1,
		});

		const result = await heartbeat.runOnce({
			projectId: PROJECT_ID,
			sessionId: session.sessionId,
			reasons: ['interval'],
			waitForBusyMs: 0,
		});

		assert.equal(result.status, 'skipped');
		assert.equal(result.reason, 'requests-in-flight');
	});

	test('releases claimed system events when heartbeat run fails', async () => {
		const { registry, sessions, heartbeatConfigs, systemEvents } = await createContext();
		const session = sessions.createSession({
			projectId: PROJECT_ID,
			backendKind: 'asp',
			name: 'Default',
			source: { kind: 'batch', interactive: false },
		});
		heartbeatConfigs.upsertConfig(PROJECT_ID, {
			enabled: true,
			sessionId: session.sessionId,
			target: { kind: 'none' },
		});
		systemEvents.enqueueEvent({
			projectId: PROJECT_ID,
			sessionId: session.sessionId,
			kind: 'cron',
			contextKey: 'job-fail',
			text: 'fail me',
		});

		const runs = createRunsStub({
			enqueue: () => ({ runId: 'hb-run-fail' }),
			waitForCompletion: async () => ({
				status: 'failed' as const,
				run: { runId: 'hb-run-fail' },
			}),
		});
		const heartbeat = new HeartbeatService({
			heartbeatConfigs,
			systemEvents,
			sessions,
			runs,
			registry,
			gatewayServer: { sendMessage: () => true } as unknown as GatewayServer,
			getProject: (projectId) => registry.getProject(projectId),
			defaultBackendKind: 'asp',
		});

		const result = await heartbeat.runOnce({
			projectId: PROJECT_ID,
			sessionId: session.sessionId,
			reasons: ['manual:test'],
		});

		assert.equal(result.status, 'error');
		assert.match(result.reason, /heartbeat run failed/i);
		assert.equal(systemEvents.countPending(PROJECT_ID, session.sessionId), 1);
	});
});
