import { extractLastAssistantResponse, postEvent } from '@lherron/rex-shared';
import type { HookEvent, StopPayloadWithResponse } from '@lherron/rex-shared';

interface StopInput {
	transcript_path: string;
	stop_hook_active: boolean;
	session_id: string;
	cwd: string;
}

export async function handleStop(projectId: string, input: unknown): Promise<void> {
	const payload = input as StopInput;

	// Skip if already in a stop hook loop
	if (payload.stop_hook_active) {
		return;
	}

	// Extract the assistant's response from the transcript
	const assistantResponse = extractLastAssistantResponse(payload.transcript_path);

	const event: HookEvent<StopPayloadWithResponse> = {
		type: 'stop',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			transcript_path: payload.transcript_path,
			stop_hook_active: payload.stop_hook_active,
			assistant_response: assistantResponse,
		},
	};

	await postEvent(event);
}
