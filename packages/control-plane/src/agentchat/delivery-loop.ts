/**
 * DeliveryLoop - Background delivery processor for agentchat messages.
 *
 * The delivery loop polls the deliveries table for pending/failed deliveries
 * and attempts to inject them into recipient sessions. It implements:
 * - Configurable polling interval
 * - Exponential backoff for retries
 * - DB busy error backoff
 * - Max attempts limiting
 *
 * See specs/agentchat-cp-integration.md section 7.1 for full specification.
 */

import type { IAgentchatRepository } from '../repository-interfaces.js';
import { parseAgentTarget } from './channel.js';
import type { AgentRow, DeliveryWithMessage, MessageRow } from './types.js';

// =============================================================================
// Constants
// =============================================================================

/** Default polling interval in milliseconds */
const DEFAULT_POLL_INTERVAL_MS = 500;

/** Minimum backoff delay in milliseconds */
const MIN_BACKOFF_MS = 100;

/** Maximum backoff delay in milliseconds */
const MAX_BACKOFF_MS = 30_000;

/** Maximum delivery attempts before giving up */
const DEFAULT_MAX_ATTEMPTS = 10;

/** Backoff multiplier for exponential backoff */
const BACKOFF_MULTIPLIER = 2;

/** Error message indicating SQLite busy */
const SQLITE_BUSY_MESSAGE = 'SQLITE_BUSY';

// =============================================================================
// Types
// =============================================================================

/**
 * Result of an inject attempt.
 */
export interface InjectAttemptResult {
	/** Whether the injection succeeded */
	success: boolean;
	/** Error message if failed */
	error?: string;
	/** Error code for classification */
	errorCode?: 'session_missing' | 'agent_inactive' | 'transport_error' | 'unknown';
	/** Whether to retry this delivery */
	shouldRetry?: boolean;
}

/**
 * Inject function signature.
 * Called by the delivery loop to inject a message into a session.
 */
export type InjectFunction = (params: {
	projectId: string;
	memberId: string;
	message: MessageRow;
	agent: AgentRow;
	delivery: DeliveryWithMessage;
}) => Promise<InjectAttemptResult>;

/**
 * Dependencies for DeliveryLoop.
 */
export interface DeliveryLoopDeps {
	/** Repository for agentchat data */
	agentchatRepo: IAgentchatRepository;
	/** Function to inject messages into sessions */
	inject: InjectFunction;
	/** Polling interval in milliseconds (default: 500) */
	pollIntervalMs?: number;
	/** Maximum delivery attempts (default: 10) */
	maxAttempts?: number;
	/** Optional logger */
	logger?: {
		debug: (msg: string, ...args: unknown[]) => void;
		info: (msg: string, ...args: unknown[]) => void;
		warn: (msg: string, ...args: unknown[]) => void;
		error: (msg: string, ...args: unknown[]) => void;
	};
}

/**
 * Statistics tracked by the delivery loop.
 */
export interface DeliveryLoopStats {
	/** Total number of poll cycles */
	pollCount: number;
	/** Total deliveries attempted */
	deliveriesAttempted: number;
	/** Total successful deliveries */
	deliveriesSucceeded: number;
	/** Total failed deliveries (final failure) */
	deliveriesFailed: number;
	/** Total retries scheduled */
	retriesScheduled: number;
	/** Current DB busy backoff level */
	dbBusyBackoffLevel: number;
	/** Whether the loop is currently running */
	running: boolean;
}

// =============================================================================
// DeliveryLoop Class
// =============================================================================

/**
 * Background delivery processor for agentchat messages.
 *
 * Usage:
 * ```typescript
 * const loop = new DeliveryLoop({
 *   agentchatRepo,
 *   inject: async (params) => {
 *     // Inject message into session
 *     return { success: true };
 *   },
 *   pollIntervalMs: 500,
 * });
 *
 * loop.start();
 * // ...later
 * loop.stop();
 * ```
 */
export class DeliveryLoop {
	private readonly agentchatRepo: IAgentchatRepository;
	private readonly inject: InjectFunction;
	private readonly pollIntervalMs: number;
	private readonly maxAttempts: number;
	private readonly logger?: DeliveryLoopDeps['logger'];

	private running = false;
	private pollTimer: ReturnType<typeof setTimeout> | null = null;
	private dbBusyBackoffLevel = 0;

	// Stats
	private stats: DeliveryLoopStats = {
		pollCount: 0,
		deliveriesAttempted: 0,
		deliveriesSucceeded: 0,
		deliveriesFailed: 0,
		retriesScheduled: 0,
		dbBusyBackoffLevel: 0,
		running: false,
	};

	constructor(deps: DeliveryLoopDeps) {
		this.agentchatRepo = deps.agentchatRepo;
		this.inject = deps.inject;
		this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
		this.maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
		this.logger = deps.logger;
	}

	// =========================================================================
	// Lifecycle
	// =========================================================================

	/**
	 * Start the delivery loop.
	 * No-op if already running.
	 */
	start(): void {
		if (this.running) {
			this.logger?.debug('[DeliveryLoop] Already running');
			return;
		}

		this.running = true;
		this.stats.running = true;
		this.logger?.info('[DeliveryLoop] Starting');
		this.schedulePoll();
	}

	/**
	 * Stop the delivery loop.
	 * No-op if not running.
	 */
	stop(): void {
		if (!this.running) {
			this.logger?.debug('[DeliveryLoop] Already stopped');
			return;
		}

		this.running = false;
		this.stats.running = false;

		if (this.pollTimer) {
			clearTimeout(this.pollTimer);
			this.pollTimer = null;
		}

		this.logger?.info('[DeliveryLoop] Stopped');
	}

	/**
	 * Check if the loop is running.
	 */
	isRunning(): boolean {
		return this.running;
	}

	/**
	 * Get current statistics.
	 */
	getStats(): Readonly<DeliveryLoopStats> {
		return { ...this.stats, dbBusyBackoffLevel: this.dbBusyBackoffLevel };
	}

	/**
	 * Force an immediate poll cycle.
	 * Useful for testing or when new messages are added.
	 * Returns promise that resolves when the poll cycle completes.
	 */
	async forcePoll(): Promise<void> {
		await this.poll(true);
	}

	// =========================================================================
	// Internal: Polling
	// =========================================================================

	/**
	 * Schedule the next poll cycle.
	 */
	private schedulePoll(): void {
		if (!this.running) return;

		// Calculate delay with DB busy backoff
		const backoffDelay = this.calculateBackoff(this.dbBusyBackoffLevel);
		const delay = Math.max(this.pollIntervalMs, backoffDelay);

		this.pollTimer = setTimeout(() => {
			this.poll()
				.catch((err) => {
					this.logger?.error('[DeliveryLoop] Poll error:', err);
				})
				.finally(() => {
					this.schedulePoll();
				});
		}, delay);
	}

	/**
	 * Execute a single poll cycle.
	 * @param force - If true, bypasses the running check (used by forcePoll).
	 */
	private async poll(force = false): Promise<void> {
		if (!force && !this.running) return;

		this.stats.pollCount++;

		try {
			// Get pending deliveries for active agents only
			// getPendingDeliveries returns DeliveryWithMessage[] (delivery + joined message)
			const deliveries = this.agentchatRepo.getPendingDeliveries({
				activeOnly: true,
			});

			if (deliveries.length > 0) {
				this.logger?.debug(`[DeliveryLoop] Processing ${deliveries.length} pending deliveries`);
			}

			// Process each delivery
			for (const delivery of deliveries) {
				if (!force && !this.running) break;
				await this.processDelivery(delivery);
			}

			// Reset DB busy backoff on successful poll
			if (this.dbBusyBackoffLevel > 0) {
				this.dbBusyBackoffLevel = Math.max(0, this.dbBusyBackoffLevel - 1);
			}
		} catch (err) {
			// Check for SQLite busy error
			if (this.isSqliteBusyError(err)) {
				this.dbBusyBackoffLevel = Math.min(10, this.dbBusyBackoffLevel + 1);
				this.logger?.warn(
					`[DeliveryLoop] DB busy, increasing backoff to level ${this.dbBusyBackoffLevel}`,
				);
			} else {
				throw err;
			}
		}
	}

	/**
	 * Process a single delivery.
	 * DeliveryWithMessage includes the joined message, so no separate getMessage call is needed.
	 */
	private async processDelivery(delivery: DeliveryWithMessage): Promise<void> {
		this.stats.deliveriesAttempted++;

		// The message is already joined on the delivery (DeliveryWithMessage)
		const message = delivery.message;
		if (!message) {
			this.logger?.warn(
				`[DeliveryLoop] Message ${delivery.message_id} not found on delivery, marking failed`,
			);
			this.markFailed(delivery, 'Message not found');
			return;
		}

		// Get the recipient agent
		const agent = this.agentchatRepo.getAgent(delivery.to_agent);
		if (!agent) {
			this.logger?.warn(`[DeliveryLoop] Agent ${delivery.to_agent} not found, marking failed`);
			this.markFailed(delivery, 'Agent not found');
			return;
		}

		// Parse agent target to get projectId/memberId
		const targetParts = parseAgentTarget(agent.target);
		if (!targetParts) {
			this.logger?.warn(`[DeliveryLoop] Invalid agent target ${agent.target}, marking failed`);
			this.markFailed(delivery, 'Invalid agent target');
			return;
		}

		const { projectId, memberId } = targetParts;

		// Attempt injection
		try {
			const result = await this.inject({
				projectId,
				memberId,
				message,
				agent,
				delivery,
			});

			if (result.success) {
				this.markDelivered(delivery);
			} else if (result.shouldRetry === false) {
				// Explicit no-retry
				this.markFailed(delivery, result.error ?? 'Injection failed');
			} else if (delivery.attempts + 1 >= this.maxAttempts) {
				// Max attempts reached
				this.markFailed(delivery, result.error ?? 'Max attempts reached');
			} else {
				// Schedule retry
				this.scheduleRetry(delivery, result.error);
			}
		} catch (err) {
			const errorMsg = err instanceof Error ? err.message : String(err);

			// Check for SQLite busy
			if (this.isSqliteBusyError(err)) {
				this.dbBusyBackoffLevel = Math.min(10, this.dbBusyBackoffLevel + 1);
				// Don't update delivery status, just let the next poll retry
				return;
			}

			// Check if we should retry
			if (delivery.attempts + 1 >= this.maxAttempts) {
				this.markFailed(delivery, errorMsg);
			} else {
				this.scheduleRetry(delivery, errorMsg);
			}
		}
	}

	// =========================================================================
	// Internal: Delivery Status Updates
	// =========================================================================

	/**
	 * Mark a delivery as successfully delivered.
	 * Uses composite key (message_id, channel, to_agent) instead of surrogate id.
	 */
	private markDelivered(delivery: DeliveryWithMessage): void {
		const deliveryKey = `${delivery.message_id}/${delivery.channel}/${delivery.to_agent}`;
		try {
			this.agentchatRepo.markDelivered(delivery.message_id, delivery.channel, delivery.to_agent);
			this.stats.deliveriesSucceeded++;
			this.logger?.debug(`[DeliveryLoop] Delivery ${deliveryKey} succeeded`);
		} catch (err) {
			if (this.isSqliteBusyError(err)) {
				this.dbBusyBackoffLevel = Math.min(10, this.dbBusyBackoffLevel + 1);
			}
			this.logger?.error(
				`[DeliveryLoop] Failed to mark delivery ${deliveryKey} as delivered:`,
				err,
			);
		}
	}

	/**
	 * Mark a delivery as failed (final failure).
	 * Uses composite key (message_id, channel, to_agent) instead of surrogate id.
	 */
	private markFailed(delivery: DeliveryWithMessage, error: string): void {
		const deliveryKey = `${delivery.message_id}/${delivery.channel}/${delivery.to_agent}`;
		try {
			this.agentchatRepo.updateDeliveryStatus(
				delivery.message_id,
				delivery.channel,
				delivery.to_agent,
				'failed',
				error,
			);
			this.stats.deliveriesFailed++;
			this.logger?.warn(`[DeliveryLoop] Delivery ${deliveryKey} failed permanently: ${error}`);
		} catch (err) {
			if (this.isSqliteBusyError(err)) {
				this.dbBusyBackoffLevel = Math.min(10, this.dbBusyBackoffLevel + 1);
			}
			this.logger?.error(`[DeliveryLoop] Failed to mark delivery ${deliveryKey} as failed:`, err);
		}
	}

	/**
	 * Schedule a delivery for retry.
	 * Uses composite key (message_id, channel, to_agent) instead of surrogate id.
	 */
	private scheduleRetry(delivery: DeliveryWithMessage, error?: string): void {
		const deliveryKey = `${delivery.message_id}/${delivery.channel}/${delivery.to_agent}`;
		try {
			// Update status to failed with error, but it will be retried
			// because status is 'failed' which getPendingDeliveries includes
			this.agentchatRepo.updateDeliveryStatus(
				delivery.message_id,
				delivery.channel,
				delivery.to_agent,
				'failed',
				error ?? 'Retry scheduled',
			);
			this.stats.retriesScheduled++;
			this.logger?.debug(
				`[DeliveryLoop] Delivery ${deliveryKey} scheduled for retry (attempt ${delivery.attempts + 1})`,
			);
		} catch (err) {
			if (this.isSqliteBusyError(err)) {
				this.dbBusyBackoffLevel = Math.min(10, this.dbBusyBackoffLevel + 1);
			}
			this.logger?.error(
				`[DeliveryLoop] Failed to schedule retry for delivery ${deliveryKey}:`,
				err,
			);
		}
	}

	// =========================================================================
	// Internal: Utilities
	// =========================================================================

	/**
	 * Calculate exponential backoff delay.
	 */
	private calculateBackoff(level: number): number {
		if (level === 0) return 0;
		const delay = MIN_BACKOFF_MS * BACKOFF_MULTIPLIER ** (level - 1);
		return Math.min(delay, MAX_BACKOFF_MS);
	}

	/**
	 * Check if an error is a SQLite busy error.
	 */
	private isSqliteBusyError(err: unknown): boolean {
		if (err instanceof Error) {
			return err.message.includes(SQLITE_BUSY_MESSAGE);
		}
		return false;
	}
}
