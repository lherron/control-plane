/**
 * Tests for AspClientBackend event mapping and SpaceSpec building.
 *
 * Why: Ensure ASP client events correctly map to Rex events for downstream forwarding,
 * and that project configuration correctly produces SpaceSpec for ASP client.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	type AspAgentEvent,
	type SpaceSpec,
	buildSpaceSpec,
	mapAspEventToRexEvent,
} from '@lherron/session-agent-spaces';
import type { ProjectConfig, RexSessionEvent, RunId } from '@lherron/shared';

/** Helper to create base event fields required by all AgentEvent types */
function baseEvent(): {
	ts: string;
	seq: number;
	externalSessionId: string;
	externalRunId: string;
} {
	return {
		ts: new Date().toISOString(),
		seq: 1,
		externalSessionId: 'ext-session-1',
		externalRunId: 'ext-run-1',
	};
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
	const baseProject: ProjectConfig = {
		projectId: 'test-project',
		rootDir: '/home/user/myproject',
		createdAt: Date.now(),
		code: { skills: [], hooks: [], tools: [] },
	};

	test('returns target spec when aspTarget is configured', () => {
		const project: ProjectConfig = {
			...baseProject,
			aspTarget: { targetName: 'dev' },
		};

		const spec = buildSpaceSpec(project);

		assert.deepEqual(spec, {
			target: {
				targetName: 'dev',
				targetDir: '/home/user/myproject',
			},
		});
	});

	test('returns spaces spec when agentSpaces is configured', () => {
		const project: ProjectConfig = {
			...baseProject,
			agentSpaces: ['space:my-space@v1', 'space:other@latest'],
		};

		const spec = buildSpaceSpec(project);

		assert.deepEqual(spec, {
			spaces: ['space:my-space@v1', 'space:other@latest'],
		});
	});

	test('prefers aspTarget over agentSpaces when both are configured', () => {
		const project: ProjectConfig = {
			...baseProject,
			aspTarget: { targetName: 'prod' },
			agentSpaces: ['space:my-space@v1'],
		};

		const spec = buildSpaceSpec(project);

		assert.deepEqual(spec, {
			target: {
				targetName: 'prod',
				targetDir: '/home/user/myproject',
			},
		});
	});

	test('returns null when neither aspTarget nor agentSpaces is configured', () => {
		const spec = buildSpaceSpec(baseProject);

		assert.equal(spec, null);
	});

	test('returns null when agentSpaces is empty array', () => {
		const project: ProjectConfig = {
			...baseProject,
			agentSpaces: [],
		};

		const spec = buildSpaceSpec(project);

		assert.equal(spec, null);
	});

	test('returns null when aspTarget has no targetName', () => {
		const project: ProjectConfig = {
			...baseProject,
			aspTarget: { targetName: '' },
		};

		const spec = buildSpaceSpec(project);

		// Empty string is falsy, so falls through to agentSpaces check
		assert.equal(spec, null);
	});
});
