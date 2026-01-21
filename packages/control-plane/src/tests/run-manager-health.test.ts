/**
 * Tests for session backend health check integration in RunManager.
 *
 * Why: The BlasterStatus should reflect actual session backend health, not always return true.
 * This allows Master to make informed decisions about whether Blaster is operational.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ProjectConfig, SessionBackend, SessionStatus } from '@lherron/shared';
import { Ledger } from '../ledger.js';
import type { IRunOutputsRepository, ISessionRepository } from '../repository-interfaces.js';
import { RunManager } from '../run-manager.js';
import { RuntimePatchStore } from '../runtime-patch-store.js';

const project: ProjectConfig = {
	projectId: 'project-1',
	rootDir: '/tmp/project-1',
	createdAt: 1,
	code: { skills: [], hooks: [], tools: [] },
	sessionBackend: { kind: 'asp', harness: 'agent-sdk' },
};

function createSessionBackend(
	statusFn: (projectId: string) => Promise<SessionStatus>,
): SessionBackend {
	return {
		async ensureStarted() {},
		async restart() {},
		status: statusFn,
		async sendUserPrompt() {},
	};
}

function createRunOutputs(): IRunOutputsRepository {
	let counter = 0;
	const outputs = new Map<string, ReturnType<IRunOutputsRepository['createOutput']>>();
	return {
		getOutput: (outputId) => outputs.get(outputId) ?? null,
		listOutputs: ({ runId, kind } = {}) =>
			Array.from(outputs.values()).filter((output) => {
				if (runId && output.runId !== runId) return false;
				if (kind && output.kind !== kind) return false;
				return true;
			}),
		createOutput: (options) => {
			const outputId = options.outputId ?? `output-${counter++}`;
			const createdAt = options.createdAt ?? Date.now();
			const record = { ...options, outputId, createdAt };
			outputs.set(outputId, record);
			return record;
		},
		updateOutput: (outputId, patch) => {
			const existing = outputs.get(outputId);
			const fallback = {
				outputId,
				runId: 'unknown',
				kind: 'unknown',
				storageRootKind: 'unknown',
				relativePath: 'unknown',
				createdAt: Date.now(),
			};
			const record = { ...(existing ?? fallback), ...patch };
			outputs.set(outputId, record);
			return record;
		},
		deleteOutput: (outputId) => outputs.delete(outputId),
		deleteOutputsForRun: (runId) => {
			let removed = 0;
			for (const [outputId, record] of outputs) {
				if (record.runId === runId) {
					outputs.delete(outputId);
					removed += 1;
				}
			}
			return removed;
		},
	};
}

function createRunManager(sessionBackend: SessionBackend): RunManager {
	return new RunManager({
		session: sessionBackend,
		ledger: new Ledger(50),
		runOutputs: createRunOutputs(),
		stateDir: '/tmp/control-plane',
		runtimePatches: new RuntimePatchStore(),
		sessionRepo: {} as ISessionRepository,
		getGatewayConnected: () => true,
		getProject: (projectId) => (projectId === project.projectId ? project : undefined),
		getSession: () => undefined,
		emitEvent: () => {},
	});
}

describe('RunManager health check integration', () => {
	test('returns healthy=true when session backend reports healthy', async () => {
		const backend = createSessionBackend(async (projectId) => ({
			projectId,
			healthy: true,
			backendKind: 'asp',
		}));
		const runManager = createRunManager(backend);

		const status = await runManager.getBlasterStatus(project.projectId);

		assert.equal(status.session.healthy, true);
		assert.equal(status.session.projectId, project.projectId);
	});

	test('returns healthy=false when session backend reports unhealthy', async () => {
		const backend = createSessionBackend(async (projectId) => ({
			projectId,
			healthy: false,
			backendKind: 'asp',
		}));
		const runManager = createRunManager(backend);

		const status = await runManager.getBlasterStatus(project.projectId);

		assert.equal(status.session.healthy, false);
		assert.equal(status.session.projectId, project.projectId);
	});

	test('returns healthy=false when session backend throws error', async () => {
		const backend = createSessionBackend(async () => {
			throw new Error('Connection refused');
		});
		const runManager = createRunManager(backend);

		const status = await runManager.getBlasterStatus(project.projectId);

		assert.equal(status.session.healthy, false);
		assert.equal(status.session.projectId, project.projectId);
	});

	test('returns healthy=false when session backend times out', async () => {
		const backend = createSessionBackend(async (projectId) => {
			// Simulate a slow response that exceeds the 5s timeout
			await new Promise((resolve) => setTimeout(resolve, 6000));
			return { projectId, healthy: true, backendKind: 'asp' };
		});
		const runManager = createRunManager(backend);

		const start = Date.now();
		const status = await runManager.getBlasterStatus(project.projectId);
		const elapsed = Date.now() - start;

		assert.equal(status.session.healthy, false);
		// Should timeout around 5s (allow some margin for test timing)
		assert.ok(elapsed < 5500, `Expected timeout around 5s but took ${elapsed}ms`);
	});

	test('includes active run info in status', async () => {
		const backend = createSessionBackend(async (projectId) => ({
			projectId,
			healthy: true,
			backendKind: 'asp',
		}));
		const runManager = createRunManager(backend);

		// Create an active run
		const run = runManager.startHookRun(project.projectId, 'session-1', 'test prompt');
		assert.ok(run);

		const status = await runManager.getBlasterStatus(project.projectId);

		assert.equal(status.session.healthy, true);
		assert.ok(status.activeRun);
		assert.equal(status.activeRun.runId, run.runId);
		assert.equal(status.activeRun.state, 'running');
		assert.ok(status.activeRun.prompt.includes('test prompt'));
	});
});
