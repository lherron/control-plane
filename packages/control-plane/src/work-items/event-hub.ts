import { randomUUID } from 'node:crypto';
import type { RunId, WorkItemEvent, WorkItemId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';

const log = createLogger({ component: 'control-plane' });

type WorkItemEventSink = (event: WorkItemEvent) => void;

interface WorkItemEventSubscription {
	id: string;
	workItemId: WorkItemId;
	runId?: RunId;
	sink: WorkItemEventSink;
}

export class WorkItemEventHub {
	private readonly subscriptions = new Map<string, WorkItemEventSubscription>();

	subscribe(
		options: { workItemId: WorkItemId; runId?: RunId },
		sink: WorkItemEventSink,
	): {
		subscriptionId: string;
	} {
		const subscriptionId = `work-item-${randomUUID()}`;
		this.subscriptions.set(subscriptionId, {
			id: subscriptionId,
			workItemId: options.workItemId,
			runId: options.runId,
			sink,
		});
		log.info('work_item.events.subscribe', {
			message: 'Work item events subscribed',
			trace: { runId: options.runId },
			data: { workItemId: options.workItemId, subscriptionId },
		});
		return { subscriptionId };
	}

	unsubscribe(subscriptionId: string): void {
		const existing = this.subscriptions.get(subscriptionId);
		if (!existing) return;
		this.subscriptions.delete(subscriptionId);
		log.info('work_item.events.unsubscribe', {
			message: 'Work item events unsubscribed',
			trace: { runId: existing.runId },
			data: { workItemId: existing.workItemId, subscriptionId },
		});
	}

	emit(event: WorkItemEvent): void {
		for (const sub of this.subscriptions.values()) {
			if (sub.workItemId !== event.workItemId) continue;
			if (sub.runId && event.runId !== sub.runId) continue;
			try {
				sub.sink(event);
			} catch (error) {
				log.warn('work_item.events.emit.failed', {
					message: 'Work item event sink failed',
					trace: { runId: event.runId },
					data: { workItemId: event.workItemId, subscriptionId: sub.id },
					err: { message: error instanceof Error ? error.message : String(error) },
				});
			}
		}
	}
}
