/**
 * Tests for AspClientBackend event mapping and SpaceSpec building.
 *
 * Why: Ensure ASP client events correctly map to Rex events for downstream forwarding,
 * and that project configuration correctly produces SpaceSpec for ASP client.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type {
	AgentSpacesClient,
	RunTurnInFlightRequest,
	RunTurnNonInteractiveRequest,
} from '@lherron/agent-spaces/runtime';
import {
	type AspAgentEvent,
	AspClientBackend,
	type SpaceSpec,
	buildSpaceSpec,
	mapAspEventToRexEvent,
} from '@lherron/session-agent-spaces';
import type { ProjectConfig, RexSessionEvent, RunId, SessionRecord } from '@lherron/shared';

/** Helper to create base event fields required by all AgentEvent types */
function baseEvent(): {
	ts: string;
	seq: number;
	cpSessionId: string;
	runId: string;
} {
	return {
		ts: new Date().toISOString(),
		seq: 1,
		cpSessionId: 'session-1',
		runId: 'run-1',
	};
}

const baseProject: ProjectConfig = {
	projectId: 'test-project',
	rootDir: '/home/user/myproject',
	createdAt: Date.now(),
};

async function createProjectTargetsFile(opts?: {
	targetName?: string;
	primingPrompt?: string;
}): Promise<string> {
	const projectDir = await mkdtemp(join(tmpdir(), 'asp-priming-project-'));
	const targetName = opts?.targetName ?? 'dev';
	const primingPrompt = opts?.primingPrompt ?? 'Register with facilitator and send READY';
	const toml = `schema = 1

[targets.${targetName}]
description = "test target"
priming_prompt = """${primingPrompt}"""
compose = ["space:agent-spaces-manager@dev"]
`;
	await writeFile(join(projectDir, 'asp-targets.toml'), toml, 'utf8');
	return projectDir;
}

describe('mapAspEventToRexEvent', () => {
	const projectId = 'test-project';
	const runId = 'run-123';

	describe('state events', () => {
		test('maps state=running to notice with info level', () => {
			const event: AspAgentEvent = { ...baseEvent(), type: 'state', state: 'running' };
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const notice = events[0] as Extract<RexSessionEvent, { type: 'notice' }>;
			assert.equal(notice.type, 'notice');
			assert.equal(notice.level, 'info');
			assert.equal(notice.message, 'Agent session running');
			assert.equal(notice.projectId, projectId);
			assert.equal(notice.runId, runId);
		});

		test('maps state=error to notice with error level', () => {
			const event: AspAgentEvent = { ...baseEvent(), type: 'state', state: 'error' };
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const notice = events[0] as Extract<RexSessionEvent, { type: 'notice' }>;
			assert.equal(notice.type, 'notice');
			assert.equal(notice.level, 'error');
			assert.equal(notice.message, 'Agent session error');
		});

		test('maps state=complete to empty array (handled by complete event)', () => {
			const event: AspAgentEvent = { ...baseEvent(), type: 'state', state: 'complete' };
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 0);
		});
	});

	describe('message events', () => {
		test('maps user message to message_start + message_end', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'message',
				role: 'user',
				content: 'Hello, world!',
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 2);

			const start = events[0] as Extract<RexSessionEvent, { type: 'message_start' }>;
			assert.equal(start.type, 'message_start');
			assert.equal(start.message.role, 'user');
			assert.equal(start.message.content, 'Hello, world!');

			const end = events[1] as Extract<RexSessionEvent, { type: 'message_end' }>;
			assert.equal(end.type, 'message_end');
			assert.ok(end.message);
			assert.equal(end.message!.role, 'user');
			assert.equal(end.message!.content, 'Hello, world!');
		});

		test('maps assistant message to message_start + message_end', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'message',
				role: 'assistant',
				content: 'I can help with that.',
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 2);

			const start = events[0] as Extract<RexSessionEvent, { type: 'message_start' }>;
			assert.equal(start.type, 'message_start');
			assert.equal(start.message.role, 'assistant');
			assert.equal(start.message.content, 'I can help with that.');

			const end = events[1] as Extract<RexSessionEvent, { type: 'message_end' }>;
			assert.equal(end.type, 'message_end');
			assert.ok(end.message);
			assert.equal(end.message!.role, 'assistant');
		});
	});

	describe('message_delta events', () => {
		test('maps message_delta to message_update with textDelta', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'message_delta',
				role: 'assistant',
				delta: 'partial text',
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const update = events[0] as Extract<RexSessionEvent, { type: 'message_update' }>;
			assert.equal(update.type, 'message_update');
			assert.equal(update.textDelta, 'partial text');
		});
	});

	describe('tool_call events', () => {
		test('maps tool_call to tool_execution_start', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'tool_call',
				toolUseId: 'tool-use-1',
				toolName: 'read_file',
				input: { path: '/etc/passwd' },
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const start = events[0] as Extract<RexSessionEvent, { type: 'tool_execution_start' }>;
			assert.equal(start.type, 'tool_execution_start');
			assert.equal(start.toolUseId, 'tool-use-1');
			assert.equal(start.toolName, 'read_file');
			assert.deepEqual(start.input, { path: '/etc/passwd' });
		});

		test('maps tool_call with undefined input to empty object', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'tool_call',
				toolUseId: 'tool-use-2',
				toolName: 'get_time',
				input: undefined,
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const start = events[0] as Extract<RexSessionEvent, { type: 'tool_execution_start' }>;
			assert.deepEqual(start.input, {});
		});
	});

	describe('tool_result events', () => {
		test('maps successful tool_result to tool_execution_end', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'tool_result',
				toolUseId: 'tool-use-1',
				toolName: 'read_file',
				output: 'file contents here',
				isError: false,
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const end = events[0] as Extract<RexSessionEvent, { type: 'tool_execution_end' }>;
			assert.equal(end.type, 'tool_execution_end');
			assert.equal(end.toolUseId, 'tool-use-1');
			assert.equal(end.toolName, 'read_file');
			assert.equal(end.isError, false);
			assert.deepEqual(end.result, {
				content: [{ type: 'text', text: 'file contents here' }],
			});
		});

		test('maps error tool_result to tool_execution_end with isError', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'tool_result',
				toolUseId: 'tool-use-1',
				toolName: 'read_file',
				output: 'File not found',
				isError: true,
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const end = events[0] as Extract<RexSessionEvent, { type: 'tool_execution_end' }>;
			assert.equal(end.isError, true);
		});

		test('maps object output to JSON string', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'tool_result',
				toolUseId: 'tool-use-1',
				toolName: 'get_json',
				output: { key: 'value', nested: { a: 1 } },
				isError: false,
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			const end = events[0] as Extract<RexSessionEvent, { type: 'tool_execution_end' }>;
			assert.deepEqual(end.result, {
				content: [{ type: 'text', text: '{"key":"value","nested":{"a":1}}' }],
			});
		});
	});

	describe('log events', () => {
		test('maps log with info level to notice', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'log',
				level: 'info',
				message: 'Processing started',
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const notice = events[0] as Extract<RexSessionEvent, { type: 'notice' }>;
			assert.equal(notice.type, 'notice');
			assert.equal(notice.level, 'info');
			assert.equal(notice.message, 'Processing started');
		});

		test('maps log with debug level to info notice', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'log',
				level: 'debug',
				message: 'Debug message',
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			const notice = events[0] as Extract<RexSessionEvent, { type: 'notice' }>;
			assert.equal(notice.level, 'info');
		});

		test('maps log with warn level to warn notice', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'log',
				level: 'warn',
				message: 'Warning message',
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			const notice = events[0] as Extract<RexSessionEvent, { type: 'notice' }>;
			assert.equal(notice.level, 'warn');
		});

		test('maps log with error level to error notice', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'log',
				level: 'error',
				message: 'Error message',
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			const notice = events[0] as Extract<RexSessionEvent, { type: 'notice' }>;
			assert.equal(notice.level, 'error');
		});
	});

	describe('complete events', () => {
		test('maps successful complete to run_completed', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'complete',
				result: {
					success: true,
					finalOutput: 'Task completed successfully',
				},
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const completed = events[0] as Extract<RexSessionEvent, { type: 'run_completed' }>;
			assert.equal(completed.type, 'run_completed');
			assert.equal(completed.runId, runId as RunId);
			assert.equal(completed.projectId, projectId);
			assert.equal(completed.finalOutput, 'Task completed successfully');
			assert.ok(completed.completedAt);
		});

		test('maps failed complete to run_failed', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'complete',
				result: {
					success: false,
					error: {
						code: 'resolve_failed',
						message: 'Failed to resolve space',
					},
				},
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			assert.equal(events.length, 1);
			const failed = events[0] as Extract<RexSessionEvent, { type: 'run_failed' }>;
			assert.equal(failed.type, 'run_failed');
			assert.equal(failed.runId, runId as RunId);
			assert.equal(failed.projectId, projectId);
			assert.deepEqual(failed.error, {
				code: 'resolve_failed',
				message: 'Failed to resolve space',
			});
			assert.ok(failed.failedAt);
		});

		test('maps failed complete without error details to unknown_error', () => {
			const event: AspAgentEvent = {
				...baseEvent(),
				type: 'complete',
				result: {
					success: false,
				},
			};
			const events = mapAspEventToRexEvent(event, projectId, runId);

			const failed = events[0] as Extract<RexSessionEvent, { type: 'run_failed' }>;
			assert.deepEqual(failed.error, {
				code: 'unknown_error',
				message: 'Unknown error occurred',
			});
		});
	});

	describe('with undefined runId', () => {
		test('passes undefined runId to events', () => {
			const event: AspAgentEvent = { ...baseEvent(), type: 'state', state: 'running' };
			const events = mapAspEventToRexEvent(event, projectId, undefined);

			const notice = events[0] as Extract<RexSessionEvent, { type: 'notice' }>;
			assert.equal(notice.runId, undefined);
		});
	});
});

describe('buildSpaceSpec', () => {
	test('returns target spec when session backend aspTarget is configured', () => {
		const project: ProjectConfig = {
			...baseProject,
			sessionBackend: { kind: 'asp', harness: 'agent-sdk', aspTarget: 'dev' },
		};

		const spec = buildSpaceSpec(project);

		assert.deepEqual(spec, {
			target: {
				targetName: 'dev',
				targetDir: '/home/user/myproject',
			},
		});
	});

	test('returns null when aspTarget is not configured', () => {
		const spec = buildSpaceSpec(baseProject);

		assert.equal(spec, null);
	});
});

describe('AspClientBackend', () => {
	const projectWithTarget: ProjectConfig = {
		...baseProject,
		sessionBackend: { kind: 'asp', harness: 'agent-sdk', aspTarget: 'dev' },
	};
	const baseSession: SessionRecord = {
		sessionId: 'session-1',
		projectId: baseProject.projectId,
		status: 'active',
		createdAt: Date.now(),
		lastActivityAt: Date.now(),
		backendKind: 'asp',
		harness: { provider: 'anthropic' },
	};

	const makeClient = (overrides: Partial<AgentSpacesClient> = {}): AgentSpacesClient => ({
		runTurnInFlight: async () => ({
			provider: 'anthropic',
			frontend: 'agent-sdk',
			result: { success: true },
		}),
		runTurnNonInteractive: async () => ({
			provider: 'anthropic',
			frontend: 'agent-sdk',
			result: { success: true },
		}),
		queueInFlightInput: async () => ({ accepted: true, pendingTurns: 1 }),
		interruptInFlightTurn: async () => {},
		buildProcessInvocationSpec: async () => ({
			spec: {
				provider: 'anthropic',
				frontend: 'claude-code',
				argv: [],
				cwd: '',
				env: {},
				interactionMode: 'interactive',
				ioMode: 'pty',
			},
		}),
		resolve: async () => ({ ok: true }),
		describe: async () => ({ hooks: [], skills: [], tools: [] }),
		getHarnessCapabilities: async () => ({
			harnesses: [
				{ id: 'agent-sdk', provider: 'anthropic', frontends: ['agent-sdk'], models: ['model-ok'] },
			],
		}),
		...overrides,
	});

	const buildEventBase = (request: { cpSessionId: string; runId: string }) => ({
		ts: new Date().toISOString(),
		seq: 1,
		cpSessionId: request.cpSessionId,
		runId: request.runId,
	});

	const createBackend = ({
		project = projectWithTarget,
		session = baseSession,
		client,
		events,
		updateContinuationKey,
		clearContinuationKey,
	}: {
		project?: ProjectConfig;
		session?: SessionRecord;
		client: AgentSpacesClient;
		events: RexSessionEvent[];
		updateContinuationKey?: (sessionId: string, provider: string, key: string) => void;
		clearContinuationKey?: (sessionId: string) => void;
	}) => {
		const backend = new AspClientBackend({
			getProject: () => project,
			getSession: () => session,
			emitRexEvent: (_projectId, event) => {
				events.push(event);
			},
			updateContinuationKey,
			clearContinuationKey,
			config: {
				aspHome: '/tmp/asp-home',
				defaultHarness: 'agent-sdk',
				defaultModel: 'model-ok',
			},
		});

		Object.assign(backend as unknown as { client: AgentSpacesClient }, { client });

		return backend;
	};

	test('persists continuation key from event once', async () => {
		const events: RexSessionEvent[] = [];
		const updates: Array<{ provider: string; key: string }> = [];
		const client = makeClient({
			runTurnInFlight: async (request: RunTurnInFlightRequest) => {
				await request.callbacks.onEvent({
					...buildEventBase(request),
					type: 'state',
					state: 'running',
					continuation: { provider: 'anthropic', key: 'ck-1' },
				});
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					continuation: { provider: 'anthropic', key: 'ck-1' },
					result: { success: true },
				};
			},
		});

		const backend = createBackend({
			client,
			events,
			updateContinuationKey: (_sessionId, provider, key) => {
				updates.push({ provider, key });
			},
		});

		await backend.sendUserPrompt(baseProject.projectId, 'hello', {
			runId: 'run-1',
			sessionId: baseSession.sessionId,
		});

		assert.deepEqual(updates, [{ provider: 'anthropic', key: 'ck-1' }]);
	});

	test('uses runTurnInFlight for agent-sdk harness', async () => {
		const events: RexSessionEvent[] = [];
		let inFlightCalls = 0;
		let nonInteractiveCalls = 0;
		const client = makeClient({
			runTurnInFlight: async () => {
				inFlightCalls += 1;
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					result: { success: true },
				};
			},
			runTurnNonInteractive: async () => {
				nonInteractiveCalls += 1;
				return {
					provider: 'anthropic',
					frontend: 'pi-sdk',
					result: { success: true },
				};
			},
		});
		const backend = createBackend({ client, events });

		await backend.sendUserPrompt(baseProject.projectId, 'hello', {
			runId: 'run-in-flight-1',
			sessionId: baseSession.sessionId,
		});

		assert.equal(inFlightCalls, 1);
		assert.equal(nonInteractiveCalls, 0);
	});

	test('merges target priming_prompt into agent-sdk turn prompt', async () => {
		const events: RexSessionEvent[] = [];
		const projectDir = await createProjectTargetsFile({
			targetName: 'dev',
			primingPrompt: 'Register and send READY',
		});
		let capturedPrompt: string | undefined;
		const client = makeClient({
			runTurnInFlight: async (request) => {
				capturedPrompt = request.prompt;
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					result: { success: true },
				};
			},
		});
		const project: ProjectConfig = {
			...projectWithTarget,
			rootDir: projectDir,
		};

		try {
			const backend = createBackend({ client, events, project });
			await backend.sendUserPrompt(baseProject.projectId, 'hello world', {
				runId: 'run-priming-1',
				sessionId: baseSession.sessionId,
			});
			assert.equal(capturedPrompt, 'Register and send READY\n\nhello world');
		} finally {
			await rm(projectDir, { recursive: true, force: true });
		}
	});

	test('sendInFlightInput forwards queued prompt to ASP client', async () => {
		const events: RexSessionEvent[] = [];
		let queued:
			| { cpSessionId: string; runId: string; prompt: string; attachments?: string[] }
			| undefined;
		const client = makeClient({
			queueInFlightInput: async (request) => {
				queued = request;
				return { accepted: true, pendingTurns: 1 };
			},
		});
		const backend = createBackend({ client, events });

		await backend.sendInFlightInput(baseProject.projectId, 'follow-up', {
			sessionId: baseSession.sessionId,
			runId: 'run-in-flight-2',
			deliveryMode: 'interrupt',
			attachments: [{ kind: 'file', url: '/tmp/input.txt' }],
		});

		assert.deepEqual(queued, {
			cpSessionId: baseSession.sessionId,
			runId: 'run-in-flight-2',
			prompt: 'follow-up',
			attachments: ['/tmp/input.txt'],
		});
	});

	test('sendInFlightInput does NOT apply priming_prompt (not first turn)', async () => {
		const events: RexSessionEvent[] = [];
		const projectDir = await createProjectTargetsFile({
			targetName: 'dev',
			primingPrompt: 'Facilitator bootstrap',
		});
		let queuedPrompt: string | undefined;
		const client = makeClient({
			queueInFlightInput: async (request) => {
				queuedPrompt = request.prompt;
				return { accepted: true, pendingTurns: 1 };
			},
		});
		const project: ProjectConfig = {
			...projectWithTarget,
			rootDir: projectDir,
		};

		try {
			const backend = createBackend({ client, events, project });
			await backend.sendInFlightInput(baseProject.projectId, 'follow-up', {
				sessionId: baseSession.sessionId,
				runId: 'run-in-flight-priming',
				deliveryMode: 'interrupt',
			});
			assert.equal(queuedPrompt, 'follow-up');
		} finally {
			await rm(projectDir, { recursive: true, force: true });
		}
	});

	test('priming_prompt is only applied on first turn of a session', async () => {
		const events: RexSessionEvent[] = [];
		const projectDir = await createProjectTargetsFile({
			targetName: 'dev',
			primingPrompt: 'Register and send READY',
		});
		const prompts: string[] = [];
		const client = makeClient({
			runTurnInFlight: async (request) => {
				prompts.push(request.prompt);
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					result: { success: true },
				};
			},
		});
		const project: ProjectConfig = {
			...projectWithTarget,
			rootDir: projectDir,
		};

		try {
			const backend = createBackend({ client, events, project });
			// First turn: priming prompt should be applied
			await backend.sendUserPrompt(baseProject.projectId, 'hello', {
				runId: 'run-1',
				sessionId: baseSession.sessionId,
			});
			// Second turn (same session): priming prompt should NOT be applied
			await backend.sendUserPrompt(baseProject.projectId, 'world', {
				runId: 'run-2',
				sessionId: baseSession.sessionId,
			});
			assert.equal(prompts[0], 'Register and send READY\n\nhello');
			assert.equal(prompts[1], 'world');
		} finally {
			await rm(projectDir, { recursive: true, force: true });
		}
	});

	test('interruptInFlight forwards interrupt request to ASP client', async () => {
		const events: RexSessionEvent[] = [];
		let interrupted: { cpSessionId: string; runId?: string; reason?: string } | undefined;
		const client = makeClient({
			interruptInFlightTurn: async (request) => {
				interrupted = request;
			},
		});
		const backend = createBackend({ client, events });

		await backend.interruptInFlight(baseProject.projectId, {
			sessionId: baseSession.sessionId,
			runId: 'run-in-flight-3',
			reason: 'user_input',
		});

		assert.deepEqual(interrupted, {
			cpSessionId: baseSession.sessionId,
			runId: 'run-in-flight-3',
			reason: 'user_input',
		});
	});

	test('emits continuation_key_observed event when key is first captured from event', async () => {
		const events: RexSessionEvent[] = [];
		const client = makeClient({
			runTurnInFlight: async (request: RunTurnInFlightRequest) => {
				await request.callbacks.onEvent({
					...buildEventBase(request),
					type: 'state',
					state: 'running',
					continuation: { provider: 'anthropic', key: 'ck-observed-1' },
				});
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					continuation: { provider: 'anthropic', key: 'ck-observed-1' },
					result: { success: true },
				};
			},
		});

		const backend = createBackend({
			client,
			events,
			updateContinuationKey: () => {},
		});

		await backend.sendUserPrompt(baseProject.projectId, 'hello', {
			runId: 'run-key-obs-1',
			sessionId: baseSession.sessionId,
		});

		const keyObservedEvent = events.find((e) => e.type === 'continuation_key_observed');
		assert.ok(keyObservedEvent, 'continuation_key_observed event should be emitted');
		assert.equal(
			(keyObservedEvent as { provider: string }).provider,
			'anthropic',
			'event should have correct provider',
		);
		assert.equal(
			(keyObservedEvent as { continuationKey: string }).continuationKey,
			'ck-observed-1',
			'event should have correct continuation key',
		);
	});

	test('emits continuation_key_observed event when key is captured from response', async () => {
		const events: RexSessionEvent[] = [];
		const client = makeClient({
			runTurnInFlight: async (request: RunTurnInFlightRequest) => {
				// Event without continuation key
				await request.callbacks.onEvent({
					...buildEventBase(request),
					type: 'state',
					state: 'running',
				});
				// Response with continuation key
				return {
					provider: 'openai',
					frontend: 'agent-sdk',
					continuation: { provider: 'openai', key: 'ck-observed-2' },
					result: { success: true },
				};
			},
		});

		const backend = createBackend({
			client,
			events,
			updateContinuationKey: () => {},
		});

		await backend.sendUserPrompt(baseProject.projectId, 'hello', {
			runId: 'run-key-obs-2',
			sessionId: baseSession.sessionId,
		});

		const keyObservedEvent = events.find((e) => e.type === 'continuation_key_observed');
		assert.ok(keyObservedEvent, 'continuation_key_observed event should be emitted');
		assert.equal(
			(keyObservedEvent as { provider: string }).provider,
			'openai',
			'event should have correct provider',
		);
		assert.equal(
			(keyObservedEvent as { continuationKey: string }).continuationKey,
			'ck-observed-2',
			'event should have correct continuation key',
		);
	});

	test('persists continuation key from response when event has none', async () => {
		const events: RexSessionEvent[] = [];
		const updates: Array<{ provider: string; key: string }> = [];
		const client = makeClient({
			runTurnInFlight: async (request: RunTurnInFlightRequest) => {
				await request.callbacks.onEvent({
					...buildEventBase(request),
					type: 'state',
					state: 'running',
				});
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					continuation: { provider: 'anthropic', key: 'ck-2' },
					result: { success: true },
				};
			},
		});

		const backend = createBackend({
			client,
			events,
			updateContinuationKey: (_sessionId, provider, key) => {
				updates.push({ provider, key });
			},
		});

		await backend.sendUserPrompt(baseProject.projectId, 'hello', {
			runId: 'run-2',
			sessionId: baseSession.sessionId,
		});

		assert.deepEqual(updates, [{ provider: 'anthropic', key: 'ck-2' }]);
	});

	test('uses existing continuation key when resuming', async () => {
		const events: RexSessionEvent[] = [];
		const session: SessionRecord = {
			...baseSession,
			harness: { provider: 'anthropic', continuationKey: 'ck-existing' },
		};
		let requestedContinuation: unknown;
		const client = makeClient({
			runTurnInFlight: async (request: RunTurnInFlightRequest) => {
				requestedContinuation = request.continuation;
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					continuation: { provider: 'anthropic', key: 'ck-existing' },
					result: { success: true },
				};
			},
		});

		const backend = createBackend({ client, events, session });

		await backend.sendUserPrompt(baseProject.projectId, 'hello', {
			runId: 'run-3',
			sessionId: session.sessionId,
		});

		assert.deepEqual(requestedContinuation, { provider: 'anthropic', key: 'ck-existing' });
	});

	test('retries on continuation_not_found and clears session', async () => {
		const events: RexSessionEvent[] = [];
		const session: SessionRecord = {
			...baseSession,
			harness: { provider: 'anthropic', continuationKey: 'ck-old' },
		};
		const cleared: string[] = [];
		const requests: Array<unknown> = [];
		let callCount = 0;
		const client = makeClient({
			runTurnInFlight: async (request: RunTurnInFlightRequest) => {
				requests.push(request.continuation);
				callCount += 1;
				if (callCount === 1) {
					throw { code: 'continuation_not_found' };
				}
				return {
					provider: 'anthropic',
					frontend: 'agent-sdk',
					continuation: { provider: 'anthropic', key: 'ck-new' },
					result: { success: true },
				};
			},
		});

		const backend = createBackend({
			client,
			events,
			session,
			clearContinuationKey: (sessionId) => {
				cleared.push(sessionId);
			},
		});

		await backend.sendUserPrompt(baseProject.projectId, 'hello', {
			runId: 'run-4',
			sessionId: session.sessionId,
		});

		assert.equal(callCount, 2);
		assert.deepEqual(cleared, [session.sessionId]);
		assert.deepEqual(requests, [{ provider: 'anthropic', key: 'ck-old' }, undefined]);
		assert.ok(
			events.some(
				(event) =>
					event.type === 'notice' &&
					event.level === 'warn' &&
					event.message === 'Continuation not found, creating new session',
			),
		);
	});

	test('emits run_failed for model_not_supported and throws', async () => {
		const events: RexSessionEvent[] = [];
		const project: ProjectConfig = {
			...projectWithTarget,
			sessionBackend: {
				kind: 'asp',
				harness: 'agent-sdk',
				model: 'model-bad',
				aspTarget: 'dev',
			},
		};
		const client = makeClient({
			getHarnessCapabilities: async () => ({
				harnesses: [
					{
						id: 'agent-sdk',
						provider: 'anthropic',
						frontends: ['agent-sdk'],
						models: ['model-ok'],
					},
				],
			}),
		});

		const backend = createBackend({ client, events, project });

		await assert.rejects(
			() =>
				backend.sendUserPrompt(baseProject.projectId, 'hello', {
					runId: 'run-5',
					sessionId: baseSession.sessionId,
				}),
			/Model 'model-bad' is not supported/,
		);

		assert.ok(
			events.some(
				(event) => event.type === 'run_failed' && event.error?.code === 'model_not_supported',
			),
		);
	});
});
