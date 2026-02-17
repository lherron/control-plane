import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
	NormalizedInput,
	ProjectConfig,
	RexSessionEvent,
	SessionBackend,
	SessionStatus,
} from '@lherron/shared';
import { Ledger } from '../ledger.js';
import type { IRunOutputsRepository, ISessionRepository } from '../repository-interfaces.js';
import { RunManager } from '../run-manager.js';
import { RuntimePatchStore } from '../runtime-patch-store.js';

const project: ProjectConfig = {
	projectId: 'project-1',
	rootDir: '/tmp/project-1',
	createdAt: 1,
	sessionBackend: { kind: 'asp', harness: 'agent-sdk', aspTarget: 'dev' },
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

function flushAsync(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('RunManager completion authority', () => {
	test('ignores hook completion for session-event-authoritative runs', async () => {
		let outputReadyCalls = 0;
		const runManager = new RunManager({
			session: createSessionBackend(),
			ledger: new Ledger(50),
			runOutputs: createRunOutputs(),
			stateDir: '/tmp/control-plane',
			runtimePatches: new RuntimePatchStore(),
			sessionRepo: {} as ISessionRepository,
			getGatewayConnected: () => true,
			getProject: (projectId) => (projectId === project.projectId ? project : undefined),
			getSession: () => undefined,
			emitEvent: () => {},
			onRunOutputReady: () => {
				outputReadyCalls += 1;
			},
		});

		const sessionId = 'session-1';
		const input: NormalizedInput = {
			gatewayId: 'terminal',
			conversation: { kind: 'terminal' },
			projectId: project.projectId,
			ui: { gatewayId: 'terminal', kind: 'stream', id: 'main' },
			content: 'hello',
			metadata: { sessionId },
			receivedAt: Date.now(),
			inputKind: 'message',
		};

		const run = runManager.enqueue(input);
		assert.equal(run.completionAuthority, 'session_event');

		runManager.onHookEvent(project.projectId, { hook_event_name: 'Stop' }, sessionId);
		await flushAsync();

		assert.equal(runManager.getRun(run.runId)?.status, 'running');
		assert.equal(outputReadyCalls, 0);

		const completedEvent: RexSessionEvent = {
			type: 'run_completed',
			runId: run.runId,
			projectId: run.projectId,
			completedAt: Date.now(),
			finalOutput: 'final',
		};
		runManager.onSessionEvent(project.projectId, completedEvent, run.runId, sessionId);
		await flushAsync();

		assert.equal(runManager.getRun(run.runId)?.status, 'completed');
		assert.equal(outputReadyCalls, 1);
	});

	test('ignores duplicate session run_completed and does not re-emit run_completed', async () => {
		const emitted: RexSessionEvent[] = [];
		let outputReadyCalls = 0;
		const runManager = new RunManager({
			session: createSessionBackend(),
			ledger: new Ledger(50),
			runOutputs: createRunOutputs(),
			stateDir: '/tmp/control-plane',
			runtimePatches: new RuntimePatchStore(),
			sessionRepo: {} as ISessionRepository,
			getGatewayConnected: () => true,
			getProject: (projectId) => (projectId === project.projectId ? project : undefined),
			getSession: () => undefined,
			emitEvent: (_projectId, event) => {
				emitted.push(event);
			},
			onRunOutputReady: () => {
				outputReadyCalls += 1;
			},
		});

		const sessionId = 'session-dup';
		const input: NormalizedInput = {
			gatewayId: 'terminal',
			conversation: { kind: 'terminal' },
			projectId: project.projectId,
			ui: { gatewayId: 'terminal', kind: 'stream', id: 'main' },
			content: 'hello',
			metadata: { sessionId },
			receivedAt: Date.now(),
			inputKind: 'message',
		};

		const run = runManager.enqueue(input);
		const completedEvent: RexSessionEvent = {
			type: 'run_completed',
			runId: run.runId,
			projectId: run.projectId,
			completedAt: Date.now(),
			finalOutput: 'final',
		};

		runManager.onSessionEvent(project.projectId, completedEvent, run.runId, sessionId);
		runManager.onSessionEvent(project.projectId, completedEvent, run.runId, sessionId);
		await flushAsync();

		assert.equal(runManager.getRun(run.runId)?.status, 'completed');
		assert.equal(outputReadyCalls, 1);
		assert.equal(
			emitted.filter((event) => event.type === 'run_completed').length,
			0,
			'session completion path should not emit an additional run_completed event',
		);
	});
});
