import { config } from './config.js';
import type { HookEvent, HookResponse } from './types.js';

/**
 * Post a hook event to the Rex bot.
 * Fire-and-forget by default; errors are logged but not thrown.
 */
export async function postEvent(event: HookEvent): Promise<HookResponse> {
	try {
		const response = await fetch(`${config.botUrl}/event`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(event),
		});

		if (!response.ok) {
			return { ok: false, error: `HTTP ${response.status}` };
		}

		return (await response.json()) as HookResponse;
	} catch (error) {
		// Fire and forget - don't block Claude on hook failures
		const message = error instanceof Error ? error.message : 'Unknown error';
		console.error(`[rex-hooks] Failed to post event: ${message}`);
		return { ok: false, error: message };
	}
}
