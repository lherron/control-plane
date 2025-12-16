import type { Response } from 'express';
import type { PermissionDecision } from '@rex/shared';

interface PendingRequest {
	projectId: string;
	res: Response;
	timeout: NodeJS.Timeout;
}

/**
 * Manages pending permission requests that are waiting for user reaction.
 * Holds Express response objects until user reacts on Discord.
 */
export class PendingPermissions {
	private pending: Map<string, PendingRequest> = new Map(); // projectId -> pending request
	private timeoutMs = 120000; // 2 minute timeout

	/**
	 * Store a pending permission request.
	 * The HTTP response will be held until resolve() is called.
	 */
	store(projectId: string, res: Response): void {
		// Cancel any existing pending request for this project
		this.cancel(projectId);

		const timeout = setTimeout(() => {
			console.log(`[rex] Permission request timed out for ${projectId}`);
			this.resolve(projectId, { behavior: 'deny', message: 'Permission request timed out' });
		}, this.timeoutMs);

		this.pending.set(projectId, { projectId, res, timeout });
		console.log(`[rex] Stored pending permission request for ${projectId}`);
	}

	/**
	 * Resolve a pending permission request with a decision.
	 * Sends the HTTP response back to the hook.
	 */
	resolve(projectId: string, decision: PermissionDecision): boolean {
		const pending = this.pending.get(projectId);
		if (!pending) {
			console.log(`[rex] No pending permission request for ${projectId}`);
			return false;
		}

		clearTimeout(pending.timeout);
		this.pending.delete(projectId);

		console.log(`[rex] Resolving permission request for ${projectId}: ${decision.behavior}`);
		pending.res.json({ ok: true, decision });
		return true;
	}

	/**
	 * Cancel a pending request without sending a response.
	 */
	cancel(projectId: string): void {
		const pending = this.pending.get(projectId);
		if (pending) {
			clearTimeout(pending.timeout);
			this.pending.delete(projectId);
		}
	}

	/**
	 * Check if there's a pending request for a project.
	 */
	hasPending(projectId: string): boolean {
		return this.pending.has(projectId);
	}
}
