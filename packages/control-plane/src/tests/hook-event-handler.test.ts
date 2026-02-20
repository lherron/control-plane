import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { RexSessionEvent, Run } from '@lherron/shared';
import { HookEventHandler } from '../hook-event-handler.js';

function createRun(): Run {
	return {
		runId: 'run-1',
		projectId: 'project-1',
		createdAt: 1,
		input: {
			gatewayId: 'gateway-1',
			conversation: { kind: 'terminal' },
			projectId: 'project-1',
			ui: { gatewayId: 'gateway-1', kind: 'stream', id: 'stream-1' },
			content: 'hello',
			receivedAt: 1,
		},
		ui: { gatewayId: 'gateway-1', kind: 'stream', id: 'stream-1' },
		status: 'running',
	};
}

describe('HookEventHandler', () => {
	test('emits context_compaction for PreCompact hooks', () => {
		const emitted: RexSessionEvent[] = [];
		const run = createRun();
		const handler = new HookEventHandler({
			emitEvent: (_projectId, event) => emitted.push(event),
			recordToolStart: () => undefined,
			recordToolEnd: () => undefined,
			takeApprovalInfo: () => undefined,
			onCompleteRun: () => undefined,
		});

		handler.handle({
			projectId: 'project-1',
			run,
			sessionId: 'session-1',
			hook: {
				hook_event_name: 'PreCompact',
				trigger: 'auto',
				custom_instructions: 'Keep recent decisions',
				context_tokens_before: 192000,
				context_tokens_after: 64000,
				kept_messages: 14,
			},
		});

		assert.equal(emitted.length, 1);
		const event = emitted[0];
		assert.equal(event.type, 'context_compaction');
		assert.equal(event.trigger, 'auto');
		assert.equal(event.customInstructions, 'Keep recent decisions');
		assert.deepEqual(event.details, {
			context_tokens_before: 192000,
			context_tokens_after: 64000,
			kept_messages: 14,
		});
		assert.deepEqual(run.progress, {
			lastMessage: 'Context compaction (auto)',
			toolUseId: undefined,
		});
	});

	test('emits subagent_start for SubagentStart hooks', () => {
		const emitted: RexSessionEvent[] = [];
		const run = createRun();
		const handler = new HookEventHandler({
			emitEvent: (_projectId, event) => emitted.push(event),
			recordToolStart: () => undefined,
			recordToolEnd: () => undefined,
			takeApprovalInfo: () => undefined,
			onCompleteRun: () => undefined,
		});

		handler.handle({
			projectId: 'project-1',
			run,
			sessionId: 'session-1',
			hook: {
				hook_event_name: 'SubagentStart',
				agent_id: 'agent-42',
				agent_type: 'researcher',
				transcript_path: '/tmp/agent-42.jsonl',
			},
		});

		assert.equal(emitted.length, 1);
		const event = emitted[0];
		assert.equal(event.type, 'subagent_start');
		assert.equal(event.agentId, 'agent-42');
		assert.equal(event.agentType, 'researcher');
		assert.deepEqual(run.progress, {
			lastMessage: 'Subagent start: researcher (agent-42)',
			toolUseId: undefined,
		});
	});
});
