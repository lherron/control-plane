export const DEFAULT_CRON_POLL_INTERVAL_MS = 1000;
export const DEFAULT_CRON_DUE_LIMIT = 20;
export const DEFAULT_CRON_JOB_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_CRON_STUCK_RUN_MS = 2 * 60 * 60 * 1000;
export const DEFAULT_CRON_MAX_SCHEDULE_ERRORS = 3;
export const DEFAULT_CRON_ERROR_BACKOFF_BASE_MS = 5000;
export const DEFAULT_CRON_ERROR_BACKOFF_MAX_MS = 5 * 60 * 1000;
export const DEFAULT_CRON_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_CRON_REAPER_MIN_INTERVAL_MS = 5 * 60 * 1000;

export const DEFAULT_HEARTBEAT_EVERY = '30m';
export const DEFAULT_HEARTBEAT_ACK_MAX_CHARS = 300;
export const DEFAULT_HEARTBEAT_BUSY_RETRY_DELAY_MS = 2000;
export const DEFAULT_HEARTBEAT_WAKE_NOW_BUSY_MAX_WAIT_MS = 30_000;

export const DEFAULT_HEARTBEAT_PROMPT = [
	'Read HEARTBEAT.md if it exists and triage anything that needs attention.',
	'If nothing needs attention, reply with HEARTBEAT_OK.',
].join(' ');

export function computeErrorBackoffMs(
	consecutiveErrors: number,
	options?: { baseMs?: number; maxMs?: number },
): number {
	if (!Number.isFinite(consecutiveErrors) || consecutiveErrors <= 0) {
		return 0;
	}

	const baseMs = Math.max(1, options?.baseMs ?? DEFAULT_CRON_ERROR_BACKOFF_BASE_MS);
	const maxMs = Math.max(baseMs, options?.maxMs ?? DEFAULT_CRON_ERROR_BACKOFF_MAX_MS);
	const exponent = Math.max(0, Math.floor(consecutiveErrors) - 1);
	const value = baseMs * 2 ** exponent;
	return Math.min(value, maxMs);
}
