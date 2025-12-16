import { postEvent } from '@lherron/rex-shared';
import type { HookEvent, PreToolUsePayload } from '@lherron/rex-shared';

interface PreToolUseInput {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

export async function handlePreToolUse(projectId: string, input: unknown): Promise<void> {
	const payload = input as PreToolUseInput;

	const event: HookEvent<PreToolUsePayload> = {
		type: 'pre_tool_use',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			tool_name: payload.tool_name,
			tool_input: payload.tool_input,
			tool_use_id: payload.tool_use_id,
		},
	};

	await postEvent(event);
}
