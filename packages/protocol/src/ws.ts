import type { Envelope } from '@rex/shared';
import { z } from 'zod';

export const GatewayCapabilitiesSchema = z.object({
	supportsEdits: z.boolean(),
	supportsButtons: z.boolean(),
	supportsReactions: z.boolean(),
	maxMessageChars: z.number().int().positive(),
});

export const ConversationRefSchema = z.object({
	kind: z.enum(['discord', 'slack', 'terminal']),
	workspaceId: z.string().optional(),
	channelId: z.string().optional(),
	threadId: z.string().optional(),
	userId: z.string().optional(),
});

export const AttachmentRefSchema = z.object({
	kind: z.enum(['url', 'file']),
	url: z.string().url().optional(),
	filename: z.string().optional(),
	contentType: z.string().optional(),
	sizeBytes: z.number().int().nonnegative().optional(),
	sha256: z.string().optional(),
});

export const UiHandleSchema = z.discriminatedUnion('kind', [
	z.object({
		gatewayId: z.string(),
		kind: z.literal('message'),
		id: z.string(),
		channelId: z.string().optional(),
		threadId: z.string().optional(),
	}),
	z.object({
		gatewayId: z.string(),
		kind: z.literal('thread'),
		id: z.string(),
		channelId: z.string(),
	}),
	z.object({
		gatewayId: z.string(),
		kind: z.literal('stream'),
		id: z.string(),
	}),
]);

export const NormalizedInputSchema = z.object({
	gatewayId: z.string(),
	conversation: ConversationRefSchema,
	projectId: z.string(),
	ui: UiHandleSchema,
	content: z.string(),
	attachments: z.array(AttachmentRefSchema).optional(),
	metadata: z.record(z.string()).optional(),
	receivedAt: z.number(),
	inputKind: z.enum(['message', 'command']).optional(),
	command: z
		.object({
			name: z.string(),
			args: z.string().optional(),
		})
		.optional(),
});

export const RenderBlockSchema = z.discriminatedUnion('t', [
	z.object({ t: z.literal('markdown'), md: z.string() }),
	z.object({ t: z.literal('code'), lang: z.string().optional(), code: z.string() }),
	z.object({
		t: z.literal('kv'),
		items: z.array(z.object({ k: z.string(), v: z.string() })),
	}),
	z.object({
		t: z.literal('progress_list'),
		items: z.array(
			z.object({
				id: z.string(),
				text: z.string(),
				state: z.enum(['running', 'done', 'fail']),
			}),
		),
	}),
	z.object({
		t: z.literal('tool'),
		toolName: z.string(),
		summary: z.string(),
		output: z.string().optional(),
		approved: z.boolean().optional(),
		approvalSource: z.string().optional(),
	}),
]);

export const RenderActionSchema = z.discriminatedUnion('kind', [
	z.object({
		id: z.string(),
		kind: z.literal('approve'),
		label: z.string(),
		style: z.enum(['primary', 'danger']).optional(),
	}),
	z.object({
		id: z.string(),
		kind: z.literal('deny'),
		label: z.string(),
		style: z.enum(['primary', 'danger']).optional(),
	}),
	z.object({
		id: z.string(),
		kind: z.literal('always_allow'),
		label: z.string(),
		style: z.enum(['primary', 'danger']).optional(),
	}),
]);

export const RenderFrameSchema = z.object({
	runId: z.string(),
	projectId: z.string(),
	phase: z.enum(['queued', 'progress', 'permission', 'final', 'error']),
	title: z.string().optional(),
	blocks: z.array(RenderBlockSchema),
	actions: z.array(RenderActionSchema).optional(),
	statusLine: z.string().optional(),
	updatedAt: z.number(),
});

export const BindingSchema = z.object({
	bindingId: z.string(),
	gatewayId: z.string(),
	conversation: ConversationRefSchema,
	projectId: z.string(),
	createdAt: z.number(),
});

export const EnvelopeSchema = z.object({
	v: z.literal(1),
	id: z.string(),
	ts: z.number(),
	type: z.string(),
	trace: z
		.object({
			gatewayId: z.string().optional(),
			projectId: z.string().optional(),
			runId: z.string().optional(),
			sessionId: z.string().optional(),
		})
		.optional(),
	payload: z.unknown(),
});

export const GatewayHelloSchema = z.object({
	gatewayId: z.string(),
	kind: z.enum(['discord', 'slack', 'terminal']),
	capabilities: GatewayCapabilitiesSchema,
	authToken: z.string().optional(),
});

export const GatewayInputSchema = z.object({ input: NormalizedInputSchema });

export const GatewayActionSchema = z.object({
	gatewayId: z.string(),
	projectId: z.string(),
	runId: z.string(),
	ui: UiHandleSchema,
	actionId: z.string(),
	actor: z.object({ userId: z.string().optional(), display: z.string().optional() }).optional(),
	at: z.number(),
	payload: z.unknown().optional(),
});

export const BindingUpsertSchema = z.object({ binding: BindingSchema });
export const BindingListSchema = z.object({}).strict();

export const GatewaySubscribeSchema = z.object({
	projectId: z.string(),
	mode: z.enum(['watch', 'attach']),
	runId: z.string().optional(),
	streamId: z.string().optional(),
	wantSnapshot: z.boolean().optional(),
});

export const ControlPlaneSubscribeAckSchema = z.object({
	projectId: z.string(),
	mode: z.enum(['watch', 'attach']),
	runId: z.string().optional(),
	streamId: z.string(),
	snapshot: RenderFrameSchema.optional(),
});

export const ControlPlaneHelloSchema = z.object({
	serverId: z.string(),
	protocolVersion: z.literal(1),
	features: z.object({ hooksHttp: z.boolean(), sidecar: z.boolean() }),
});

export const ControlPlaneRenderSchema = z.object({
	ui: UiHandleSchema,
	frame: RenderFrameSchema,
	mustAck: z.boolean().optional(),
});

export const ControlPlaneSendSchema = z.object({
	gatewayId: z.string(),
	channelId: z.string(),
	threadId: z.string().optional(),
	content: z.string(),
});

export const ControlPlaneDeleteSchema = z.object({
	ui: UiHandleSchema,
});

export const ControlPlaneToastSchema = z.object({
	ui: UiHandleSchema.optional(),
	projectId: z.string().optional(),
	level: z.enum(['info', 'warn', 'error']),
	message: z.string(),
});

export const BindingsSnapshotSchema = z.object({
	bindings: z.array(BindingSchema),
});

export const AckSchema = z.object({ ackOf: z.string() });

export const ControlPlaneErrorSchema = z.object({
	code: z.string(),
	message: z.string(),
	detail: z.unknown().optional(),
});

export function parseEnvelope(data: unknown): Envelope {
	return EnvelopeSchema.parse(data) as Envelope;
}
