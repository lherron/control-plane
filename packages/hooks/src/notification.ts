import { postEvent } from '@lherron/rex-shared';
import type { HookEvent, NotificationPayload } from '@lherron/rex-shared';

interface NotificationInput {
	notification_type: string;
	message: string;
}

export async function handleNotification(projectId: string, input: unknown): Promise<void> {
	const payload = input as NotificationInput;

	const event: HookEvent<NotificationPayload> = {
		type: 'notification',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			notification_type: payload.notification_type,
			message: payload.message,
		},
	};

	await postEvent(event);
}
