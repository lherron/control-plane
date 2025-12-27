import type { HookFactory } from '@mariozechner/pi-coding-agent/hooks';
import type { SpaceId } from '@lherron/shared';
import type { PiHookEventBusAdapter } from '../pi-backend.js';

export interface CPPermissionHookOptions {
	spaceId: SpaceId;
	hookEventBus: PiHookEventBusAdapter;
	sessionId?: string;
	cwd?: string;
}

export function createCPPermissionHook(options: CPPermissionHookOptions): HookFactory {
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

			if (options.hookEventBus.isToolAutoAllowed(options.spaceId, event.toolName)) {
				options.hookEventBus.emitHook(options.spaceId, hook);
				return;
			}

			const decision = await options.hookEventBus.requestPermission(options.spaceId, hook);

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
