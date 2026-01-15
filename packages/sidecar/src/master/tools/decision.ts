import type { MasterDecision } from '@lherron/shared';
import { Type } from '@sinclair/typebox';

export type DecisionCallback = (decision: MasterDecision) => void;

export function parseDecision(input: unknown): MasterDecision {
	const params = input as Record<string, unknown>;
	const action = params.action as MasterDecision['action'];
	const message = params.message as string;
	const blasterPrompt = params.blaster_prompt as string | undefined;
	const conversationContext = params.conversation_context as string | undefined;
	const handledIndices = Array.isArray(params.handled_indices)
		? (params.handled_indices as number[])
		: undefined;

	return {
		action,
		message,
		escalation: blasterPrompt
			? {
					prompt: blasterPrompt,
					conversationContext,
				}
			: undefined,
		handledIndices,
	};
}

export function createDecisionTool(onDecision: DecisionCallback) {
	const schema = Type.Object({
		action: Type.Union([Type.Literal('respond'), Type.Literal('escalate'), Type.Literal('mixed')]),
		message: Type.String({
			description: 'Message to show the user.',
		}),
		blaster_prompt: Type.Optional(
			Type.String({
				description: 'For escalate/mixed: task for Blaster.',
			}),
		),
		conversation_context: Type.Optional(
			Type.String({
				description: 'For escalate/mixed: relevant context from conversation.',
			}),
		),
		handled_indices: Type.Optional(
			Type.Array(Type.Number({ description: 'For mixed: handled message indices.' })),
		),
	});

	return {
		name: 'make_decision',
		label: 'Make decision',
		description: `Return a structured decision for routing.

- respond: handle directly
- escalate: send to Blaster
- mixed: batch mode with some handled locally

When in doubt, escalate.`,
		parameters: schema,
		execute: async (
			_toolCallId: string,
			params: Record<string, unknown>,
			_onUpdate?: unknown,
			_ctx?: unknown,
			_signal?: AbortSignal,
		) => {
			const decision = parseDecision(params);
			onDecision(decision);

			return {
				content: [
					{
						type: 'text' as const,
						text: 'Decision recorded.',
					},
				],
				details: { decision },
			};
		},
	};
}
