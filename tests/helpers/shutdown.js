/**
 * Shared shutdown utility for integration tests.
 *
 * This helper provides graceful process shutdown with configurable timeouts
 * to standardize shutdown handling across all integration tests.
 */
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * Gracefully shut down a child process with timeout.
 *
 * Sends SIGTERM and waits for the process to exit. If it doesn't exit
 * within the timeout, sends SIGKILL to force termination.
 *
 * @param {import('node:child_process').ChildProcess} proc - The process to shut down
 * @param {number} [timeoutMs=5000] - Maximum time to wait for graceful shutdown
 * @returns {Promise<void>}
 *
 * @example
 * // In afterEach or after hook:
 * await gracefulShutdown(cpProc);
 *
 * // With custom timeout:
 * await gracefulShutdown(cpProc, 10_000);
 */
export async function gracefulShutdown(proc, timeoutMs = 5000) {
	if (!proc || proc.killed) return;

	proc.kill('SIGTERM');

	await Promise.race([
		once(proc, 'exit'),
		delay(timeoutMs).then(() => {
			if (!proc.killed) {
				proc.kill('SIGKILL');
			}
		}),
	]);
}

/**
 * Default shutdown timeout in milliseconds.
 * Can be overridden via CP_SHUTDOWN_TIMEOUT_MS environment variable.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = Number(process.env.CP_SHUTDOWN_TIMEOUT_MS) || 5000;
