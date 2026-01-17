/**
 * Tests for terminal hook activation serialization.
 *
 * Why: Terminal-launched runs should not silently override an active run for the same session.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
	ProjectConfig,
	RexSessionEvent,
	SessionBackend,
	SessionStatus,
} from '@lherron/shared';
import { InjectionRegistry } from '../injection-registry.js';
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

function createSessionBackend(): SessionBackend {
	return {
		async ensureStarted() {},
		async restart() {},
		async status(projectId): Promise<SessionStatus> {
			return { projectId, healthy: true, backendKind: 'asp' };
		},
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

describe('RunManager terminal activation', () => {
	test('preempts active run when terminal hook activates a launched run', () => {
		const events: RexSessionEvent[] = [];
		const runManager = new RunManager({
			session: createSessionBackend(),
			ledger: new Ledger(50),
			runOutputs: createRunOutputs(),
			stateDir: '/tmp/control-plane',
			runtimePatches: new RuntimePatchStore(),
			injections: new InjectionRegistry(),
			sessionRepo: {} as ISessionRepository,
			getGatewayConnected: () => true,
			getProject: (projectId) => (projectId === project.projectId ? project : undefined),
			getSession: () => undefined,
			emitEvent: (_projectId, event) => {
				events.push(event);
			},
		});

		const sessionId = 'session-1';
		const activeRun = runManager.startHookRun(project.projectId, sessionId, 'hello');
		assert.ok(activeRun);
		assert.equal(activeRun.status, 'running');

		const terminalRun = runManager.createTerminalRun(project.projectId, { sessionId });
		assert.equal(terminalRun.status, 'launched');

		runManager.onHookEvent(
			project.projectId,
			{ cp_run_id: terminalRun.runId, hook_event_name: 'Notification', message: 'Ping' },
			sessionId,
		);

		const updatedActive = runManager.getRun(activeRun.runId);
		const updatedTerminal = runManager.getRun(terminalRun.runId);

		assert.equal(updatedActive?.status, 'failed');
		assert.equal(updatedActive?.error?.code, 'parallel_run_detected');
		assert.equal(updatedTerminal?.status, 'running');
		assert.equal(
			runManager.getActiveRunForSession(project.projectId, sessionId)?.runId,
			terminalRun.runId,
		);

		const failedEvents = events.filter((event) => event.type === 'run_failed');
		assert.ok(
			failedEvents.some((event) => event.type === 'run_failed' && event.runId === activeRun.runId),
		);
	});
});
