import { postEvent } from '@lherron/rex-shared';
import type { HookEvent, PostToolUsePayload } from '@lherron/rex-shared';

interface PostToolUseInput {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_response: unknown;
	tool_use_id: string;
}

export async function handlePostToolUse(projectId: string, input: unknown): Promise<void> {
	const payload = input as PostToolUseInput;

	// Truncate tool_response to avoid huge payloads
	let toolResponse = payload.tool_response;
	if (typeof toolResponse === 'string' && toolResponse.length > 500) {
		toolResponse = `${toolResponse.substring(0, 500)}... (truncated)`;
	}

	const event: HookEvent<PostToolUsePayload> = {
		type: 'post_tool_use',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			tool_name: payload.tool_name,
			tool_input: payload.tool_input,
			tool_response: toolResponse,
			tool_use_id: payload.tool_use_id,
		},
	};

	await postEvent(event);
}
