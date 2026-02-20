import type { ProjectId, RexSessionEvent, Run, SessionId } from '@lherron/shared';
import { formatToolOutput } from './tool-output-formatter.js';

export type EmitEvent = (
	projectId: ProjectId,
	event: RexSessionEvent,
	runId?: string,
	sessionId?: SessionId,
) => void;

export type ToolStartRecorder = (
	run: Run,
	toolUseId: string | undefined,
	toolName: string,
	toolInput: unknown,
	summary: string,
) => void;

export type ToolEndRecorder = (
	run: Run,
	opts: {
		toolUseId: string | undefined;
		toolName: string;
		toolInput: unknown;
		summary: string;
		output: string | undefined;
		approvalInfo?: { approved: boolean; source: string };
		isError: boolean;
	},
) => void;

export type HookEventHandlerDeps = {
	emitEvent: EmitEvent;
	recordToolStart: ToolStartRecorder;
	recordToolEnd: ToolEndRecorder;
	takeApprovalInfo: (
		toolUseId: string | undefined,
	) => { approved: boolean; source: string } | undefined;
	onCompleteRun: (
		projectId: ProjectId,
		run: Run,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	) => void;
};

function asToolInputRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== 'object') return undefined;
	return value as Record<string, unknown>;
}

function formatToolSummary(
	toolName: string,
	toolInput: Record<string, unknown> | undefined,
): string {
	if (!toolInput) return toolName;

	const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\u2026` : s);

	switch (toolName) {
		case 'Bash':
			if (typeof toolInput.command === 'string') {
				return `\`${truncate(toolInput.command, 80)}\``;
			}
			break;
		case 'Read':
			if (typeof toolInput.file_path === 'string') {
				return `Read \`${truncate(toolInput.file_path, 60)}\``;
			}
			break;
		case 'Write':
			if (typeof toolInput.file_path === 'string') {
				return `Write \`${truncate(toolInput.file_path, 60)}\``;
			}
			break;
		case 'Edit':
			if (typeof toolInput.file_path === 'string') {
				const fileName = toolInput.file_path.split('/').pop() || toolInput.file_path;
				return `${truncate(fileName, 60)}`;
			}
			break;
		case 'Glob':
			if (typeof toolInput.pattern === 'string') {
				return `Glob \`${truncate(toolInput.pattern, 60)}\``;
			}
			break;
		case 'Grep':
			if (typeof toolInput.pattern === 'string') {
				return `Grep \`${truncate(toolInput.pattern, 60)}\``;
			}
			break;
		case 'Task':
			if (typeof toolInput.description === 'string') {
				return `Task: ${truncate(toolInput.description, 60)}`;
			}
			break;
		case 'WebFetch':
			if (typeof toolInput.url === 'string') {
				return `Fetch \`${truncate(toolInput.url, 60)}\``;
			}
			break;
		case 'WebSearch':
			if (typeof toolInput.query === 'string') {
				return `Search: ${truncate(toolInput.query, 60)}`;
			}
			break;
	}

	return toolName;
}

function compactHookDetails(hook: Record<string, unknown>): Record<string, unknown> | undefined {
	const details: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(hook)) {
		if (
			key === 'hook_event_name' ||
			key === 'cp_run_id' ||
			key === 'session_id' ||
			key === 'transcript_path' ||
			key === 'permission_mode' ||
			key === 'cwd' ||
			key === 'trigger' ||
			key === 'custom_instructions'
		) {
			continue;
		}
		details[key] = value;
	}
	return Object.keys(details).length > 0 ? details : undefined;
}

export class HookEventHandler {
	constructor(private readonly deps: HookEventHandlerDeps) {}

	handle(options: {
		projectId: ProjectId;
		run: Run;
		hook: Record<string, unknown>;
		sessionId?: SessionId;
	}): void {
		const { projectId, run, hook, sessionId } = options;
		const hookName = typeof hook.hook_event_name === 'string' ? hook.hook_event_name : 'unknown';
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : undefined;

		if (hookName === 'PreToolUse') {
			const name = toolName ?? 'tool';
			const rawToolInput = hook.tool_input;
			const toolInput = asToolInputRecord(rawToolInput);
			const summary = formatToolSummary(name, toolInput);
			run.progress = { toolUseId, lastMessage: summary };
			this.deps.recordToolStart(run, toolUseId, name, rawToolInput, summary);

			if (toolUseId) {
				this.deps.emitEvent(
					projectId,
					{
						type: 'tool_execution_start',
						toolUseId,
						toolName: name,
						input: toolInput ?? {},
					},
					run.runId,
					sessionId,
				);
			}
			return;
		}

		if (hookName === 'PostToolUse') {
			const name = toolName ?? 'tool';
			const rawToolInput = hook.tool_input;
			const toolInput = asToolInputRecord(rawToolInput);
			const isError = hook.is_error === true;
			const { output, responseObject } = formatToolOutput({
				toolName: name,
				toolInput: rawToolInput,
				toolResponse: hook.tool_response,
				isError,
			});
			const summary = formatToolSummary(name, toolInput);
			run.progress = { toolUseId, lastMessage: `\u2713 ${summary}` };

			const approvalInfo = this.deps.takeApprovalInfo(toolUseId);
			this.deps.recordToolEnd(run, {
				toolUseId,
				toolName: name,
				toolInput: rawToolInput,
				summary,
				output,
				approvalInfo,
				isError,
			});

			if (toolUseId) {
				this.deps.emitEvent(
					projectId,
					{
						type: 'tool_execution_end',
						toolUseId,
						toolName: name,
						result: {
							content: [{ type: 'text', text: output ?? '' }],
							details: responseObject,
						},
						isError,
					},
					run.runId,
					sessionId,
				);
			}
			return;
		}

		if (hookName === 'Notification') {
			const message = typeof hook.message === 'string' ? hook.message : 'notification';
			run.progress = { toolUseId, lastMessage: message };

			if (toolUseId) {
				this.deps.emitEvent(
					projectId,
					{
						type: 'tool_execution_update',
						toolUseId,
						message,
					},
					run.runId,
					sessionId,
				);
			} else {
				this.deps.emitEvent(
					projectId,
					{
						type: 'notice',
						level: 'info',
						message,
						projectId,
						runId: run.runId,
					},
					run.runId,
					sessionId,
				);
			}
			return;
		}

		if (hookName === 'PreCompact') {
			const trigger = typeof hook.trigger === 'string' ? hook.trigger : undefined;
			const customInstructions =
				typeof hook.custom_instructions === 'string' ? hook.custom_instructions : undefined;
			const triggerLabel = trigger ? ` (${trigger})` : '';
			run.progress = { toolUseId, lastMessage: `Context compaction${triggerLabel}` };

			this.deps.emitEvent(
				projectId,
				{
					type: 'context_compaction',
					trigger,
					customInstructions,
					details: compactHookDetails(hook),
				},
				run.runId,
				sessionId,
			);
			return;
		}

		if (hookName === 'SubagentStart') {
			const agentId = typeof hook.agent_id === 'string' ? hook.agent_id : undefined;
			const agentType = typeof hook.agent_type === 'string' ? hook.agent_type : undefined;
			const label =
				agentType || agentId
					? `${agentType ?? 'subagent'}${agentId ? ` (${agentId})` : ''}`
					: 'subagent';
			run.progress = { toolUseId, lastMessage: `Subagent start: ${label}` };

			this.deps.emitEvent(
				projectId,
				{
					type: 'subagent_start',
					agentId,
					agentType,
				},
				run.runId,
				sessionId,
			);
			return;
		}

		if (hookName === 'Stop' || hookName === 'SessionEnd' || hookName === 'SubagentStop') {
			this.deps.onCompleteRun(projectId, run, hook, sessionId);
		}
	}
}
