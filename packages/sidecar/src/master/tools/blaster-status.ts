import type { BlasterStatus } from '@lherron/shared';
import { Type } from '@sinclair/typebox';

/**
 * Callback to get Blaster status.
 */
export type GetBlasterStatusCallback = () => Promise<BlasterStatus>;

/**
 * Format duration in human-readable form.
 */
function formatDuration(ms: number): string {
	if (ms < 1000) return `${ms}ms`;
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;
	if (minutes < 60) {
		return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
	}
	const hours = Math.floor(minutes / 60);
	const remainingMinutes = minutes % 60;
	return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
}

/**
 * Format time ago in human-readable form.
 */
function formatTimeAgo(timestamp: number): string {
	const ago = Date.now() - timestamp;
	if (ago < 60000) return 'just now';
	if (ago < 3600000) return `${Math.floor(ago / 60000)} min ago`;
	if (ago < 86400000) return `${Math.floor(ago / 3600000)} hours ago`;
	return `${Math.floor(ago / 86400000)} days ago`;
}

/**
 * Format BlasterStatus into a readable string for Master.
 */
function formatStatus(status: BlasterStatus): string {
	const lines: string[] = [];

	// Session health
	lines.push(`Session: ${status.session.healthy ? 'healthy' : 'unhealthy'}`);

	// Active run
	if (status.activeRun) {
		const run = status.activeRun;
		lines.push('');
		lines.push('## Active Run');
		lines.push(`State: ${run.state}`);
		lines.push(`Task: "${run.prompt}"`);
		lines.push(`Duration: ${formatDuration(run.durationMs)}`);
		if (run.toolsUsed.length > 0) {
			lines.push(`Tools used: ${run.toolsUsed.join(', ')}`);
		}
		if (run.lastMessage) {
			const preview = run.lastMessage.slice(0, 100);
			lines.push(`Latest: "${preview}${run.lastMessage.length > 100 ? '...' : ''}"`);
		}
	} else {
		lines.push('');
		lines.push('No active run');
	}

	// Recent runs
	if (status.recentRuns.length > 0) {
		lines.push('');
		lines.push('## Recent Tasks');
		for (const run of status.recentRuns.slice(0, 3)) {
			const outcome = run.outcome === 'completed' ? '✓' : run.outcome === 'failed' ? '✗' : '○';
			lines.push(
				`${outcome} "${run.prompt}" (${formatTimeAgo(run.completedAt)}, took ${formatDuration(run.durationMs)})`,
			);
		}
	}

	return lines.join('\n');
}

/**
 * Creates the get_blaster_status tool for Master.
 *
 * This tool allows Master to check what Blaster is currently doing
 * or has recently done, enabling better answers to "what are you working on?"
 * questions.
 */
export function createBlasterStatusTool(getStatus: GetBlasterStatusCallback) {
	const schema = Type.Object({});

	return {
		name: 'get_blaster_status',
		label: 'Get Blaster Status',
		description: `Check what Blaster (the coding agent) is currently working on.

Use this tool when:
- User asks "what are you working on?"
- User asks "what did you just do?"
- User asks "is anything running?"
- User wants to know the current task status

Returns information about active runs and recent completions.`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			_params: Record<string, never>,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			const status = await getStatus();
			const formatted = formatStatus(status);

			return {
				content: [
					{
						type: 'text' as const,
						text: formatted,
					},
				],
				details: {
					hasActiveRun: !!status.activeRun,
					activeRunState: status.activeRun?.state,
					recentRunCount: status.recentRuns.length,
					sessionHealthy: status.session.healthy,
				},
			};
		},
	};
}
