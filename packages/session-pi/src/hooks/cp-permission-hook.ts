import type { ProjectId } from '@lherron/shared';
import type { ExtensionFactory } from '@mariozechner/pi-coding-agent';
import type { PiHookEventBusAdapter } from '../pi-backend.js';

export interface CPPermissionHookOptions {
	projectId: ProjectId;
	hookEventBus: PiHookEventBusAdapter;
	sessionId?: string;
	cwd?: string;
}

export function createCPPermissionHook(options: CPPermissionHookOptions): ExtensionFactory {
	return (pi) => {
		pi.on('tool_call', async (event, ctx) => {
			const hook: Record<string, unknown> = {
				hook_event_name: 'PreToolUse',
				tool_name: event.toolName,
				tool_input: event.input,
				tool_use_id: event.toolCallId,
				cwd: options.cwd ?? ctx.cwd,
				...(options.sessionId ? { session_id: options.sessionId } : {}),
			};

			if (options.hookEventBus.isToolAutoAllowed(options.projectId, event.toolName)) {
				options.hookEventBus.emitHook(options.projectId, hook);
				return;
			}

			const decision = await options.hookEventBus.requestPermission(options.projectId, hook);

			if (decision.decision === 'allow') {
				return;
			}

			return {
				block: true,
				reason: decision.message ?? 'Permission denied',
			};
		});
	};
}
