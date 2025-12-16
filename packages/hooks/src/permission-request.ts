import { appendFileSync } from 'node:fs';
import { postEvent } from '@lherron/rex-shared';
import type { HookEvent, HookResponse, PermissionRequestPayload } from '@lherron/rex-shared';

const LOG_FILE = '/tmp/rex-hooks.log';
const INTERNAL_TIMEOUT_MS = 30000; // 30 seconds - auto-approve if no response

function log(msg: string): void {
	const timestamp = new Date().toISOString();
	appendFileSync(LOG_FILE, `[${timestamp}] ${msg}\n`);
}

interface PermissionRequestInput {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

export async function handlePermissionRequest(projectId: string, input: unknown): Promise<void> {
	const payload = input as PermissionRequestInput;

	log(`[permission-request] Starting for ${projectId}, tool: ${payload.tool_name}`);

	const event: HookEvent<PermissionRequestPayload> = {
		type: 'permission_request',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			tool_name: payload.tool_name,
			tool_input: payload.tool_input,
			tool_use_id: payload.tool_use_id,
		},
	};

	log(`[permission-request] Posting event to bot, waiting for Discord reaction (${INTERNAL_TIMEOUT_MS / 1000}s timeout)...`);

	// Post event and wait for decision, with internal timeout that auto-approves
	let timedOut = false;
	const timeoutPromise = new Promise<HookResponse>((resolve) => {
		setTimeout(() => {
			timedOut = true;
			resolve({ ok: true, decision: { behavior: 'allow' } });
		}, INTERNAL_TIMEOUT_MS);
	});

	const response = await Promise.race([
		postEvent(event) as Promise<HookResponse>,
		timeoutPromise,
	]);

	// Check if we timed out
	if (timedOut) {
		log(`[permission-request] Timed out after ${INTERNAL_TIMEOUT_MS / 1000}s, auto-approving`);
	} else {
		log(`[permission-request] Got response: ${JSON.stringify(response)}`);
	}

	// Output the decision from the bot (user's choice via Discord)
	if (response.decision) {
		const output = {
			hookSpecificOutput: {
				hookEventName: 'PermissionRequest',
				decision: response.decision,
			},
		};
		log(`[permission-request] Outputting: ${JSON.stringify(output)}`);
		console.log(JSON.stringify(output));
	} else {
		// Fallback: allow if no decision returned
		log(`[permission-request] No decision in response, defaulting to allow`);
		const output = {
			hookSpecificOutput: {
				hookEventName: 'PermissionRequest',
				decision: { behavior: 'allow' },
			},
		};
		console.log(JSON.stringify(output));
	}

	log(`[permission-request] Done`);
}
