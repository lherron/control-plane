import type {
	HookEvent,
	NotificationPayload,
	PermissionRequestPayload,
	PostToolUsePayload,
	PreToolUsePayload,
	StopPayloadWithResponse,
} from '@rex/shared';
import { Router } from 'express';
import type { MessageUpdater } from './discord.js';
import type { PendingPermissions } from './pending-permissions.js';
import type { MessageQueue } from './queue.js';
import type { StateManager } from './state.js';

export function createEventRouter(
	updater: MessageUpdater,
	queue: MessageQueue,
	state: StateManager,
	pendingPermissions: PendingPermissions,
): Router {
	const router = Router();

	router.post('/', async (req, res) => {
		const event = req.body as HookEvent;

		console.log(`[rex] Received ${event.type} event for project ${event.projectId}`);

		try {
			switch (event.type) {
				case 'pre_tool_use':
					await updater.showToolStarting(event.projectId, event.payload as PreToolUsePayload);
					break;

				case 'post_tool_use':
					await updater.showToolCompleted(event.projectId, event.payload as PostToolUsePayload);
					break;

				case 'permission_request': {
					const payload = event.payload as PermissionRequestPayload;
					console.log(`[rex] Permission request payload:`, JSON.stringify(payload, null, 2));

					// Check if auto-approve is enabled for this project
					if (state.isAutoApprove(event.projectId)) {
						console.log(`[rex] Auto-approving permission for ${event.projectId}`);
						res.json({ ok: true, decision: { behavior: 'allow' } });
						return;
					}

					// Show permission request in Discord
					await updater.showPermissionRequest(event.projectId, payload);

					// Hold the response - don't respond until user reacts
					pendingPermissions.store(event.projectId, res);
					return; // Don't call res.json() here
				}

				case 'stop':
					await updater.showFinalResponse(
						event.projectId,
						event.payload as StopPayloadWithResponse,
					);

					// Mark queue as complete so next message can be processed
					queue.markComplete(event.projectId);
					break;

				case 'notification': {
					// Optional: Forward notifications to Discord
					const notification = event.payload as NotificationPayload;
					console.log(`[rex] Notification for ${event.projectId}: ${notification.message}`);
					break;
				}
			}

			res.json({ ok: true });
		} catch (error) {
			console.error(`[rex] Error handling ${event.type} event:`, error);
			res.status(500).json({ ok: false, error: 'Internal error' });
		}
	});

	return router;
}
