export class WrkqWriteQueue {
	private queues = new Map<string, Promise<unknown>>();

	enqueue<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
		const current = this.queues.get(projectId) ?? Promise.resolve();
		const next = current.then(fn);
		// Store a caught version for the queue chain (prevents rejection from propagating)
		const caught = next.catch(() => undefined);
		this.queues.set(projectId, caught);
		// Cleanup after completion - attach to caught version to avoid unhandled rejection
		caught.finally(() => {
			if (this.queues.get(projectId) === caught) {
				this.queues.delete(projectId);
			}
		});
		return next;
	}
}
