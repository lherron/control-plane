import type { RunId } from '@lherron/shared';
import { Type } from '@sinclair/typebox';

/**
 * Result of a cancel operation.
 */
export interface CancelResult {
	success: boolean;
	runId?: RunId;
	message: string;
}

/**
 * Parameters for cancel_run tool.
 */
export interface CancelParams {
	run_id?: string;
	reason?: string;
}

/**
 * Callback to cancel the active run.
 */
export type CancelRunCallback = (runId?: RunId) => Promise<CancelResult>;

/**
 * Creates the cancel_run tool for Master.
 *
 * This tool allows Master to cancel Blaster's active run when requested.
 */
export function createCancelRunTool(cancelRun: CancelRunCallback) {
	const schema = Type.Object({
		run_id: Type.Optional(
			Type.String({
				description:
					'Specific run ID to cancel. If not provided, cancels the currently active run.',
			}),
		),
		reason: Type.Optional(
			Type.String({
				description: 'Reason for cancellation (optional, for logging).',
			}),
		),
	});

	return {
		name: 'cancel_run',
		label: 'Cancel Run',
		description: `Cancel Blaster's current or queued run.

Use this tool when:
- User says "cancel that"
- User says "stop what you're doing"
- User says "nevermind" or "abort"
- User wants to cancel a specific task

If no run_id is provided, cancels the currently active run.`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			params: CancelParams,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			const result = await cancelRun(params.run_id as RunId | undefined);

			return {
				content: [
					{
						type: 'text' as const,
						text: result.message,
					},
				],
				details: {
					success: result.success,
					runId: result.runId,
					reason: params.reason,
				},
			};
		},
	};
}
