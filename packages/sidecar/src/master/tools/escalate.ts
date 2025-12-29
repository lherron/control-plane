import { Type } from '@sinclair/typebox';

/**
 * Parameters for the escalate_to_blaster tool.
 */
export interface EscalateParams {
	refined_prompt: string;
	context?: string;
}

/**
 * Callback invoked when escalation happens.
 */
export type EscalationCallback = (params: EscalateParams) => void;

/**
 * Creates the escalate_to_blaster tool for Master.
 *
 * When executed, this tool:
 * 1. Calls the provided callback with the escalation params
 * 2. Returns a message indicating handoff to Blaster
 *
 * The callback allows the MasterSession to detect escalation and
 * trigger the appropriate run enqueue.
 *
 * Returns a tool definition compatible with pi-coding-agent's customTools option.
 */
export function createEscalateTool(onEscalate: EscalationCallback) {
	const schema = Type.Object({
		refined_prompt: Type.String({
			description:
				"A clear, refined version of the user's request for Blaster. Include any clarifications gathered from conversation.",
		}),
		context: Type.Optional(
			Type.String({
				description:
					'Optional additional context to pass to Blaster (e.g., preferences learned, constraints mentioned).',
			}),
		),
	});

	return {
		name: 'escalate_to_blaster',
		label: 'Escalate to Blaster',
		description: `Route this request to Blaster (the full coding agent) because it requires:
- File reading, writing, or editing
- Running commands or tests
- Multi-step reasoning or investigation
- Code changes or debugging

Use this when the user's request is beyond simple Q&A.`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			params: EscalateParams,
			_signal?: AbortSignal,
			_onUpdate?: unknown,
		) => {
			// Notify the session that escalation is happening
			onEscalate(params);

			// Return confirmation message
			return {
				content: [
					{
						type: 'text' as const,
						text: `Escalating to Blaster: "${params.refined_prompt}"${params.context ? `\nContext: ${params.context}` : ''}`,
					},
				],
				details: {
					escalated: true,
					refinedPrompt: params.refined_prompt,
					context: params.context,
				},
			};
		},
	};
}
