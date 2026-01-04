import type { Envelope } from '../types.js';
import { z } from 'zod';

export const GatewayCapabilitiesSchema = z.object({
	supportsEdits: z.boolean(),
	supportsButtons: z.boolean(),
	supportsReactions: z.boolean(),
	maxMessageChars: z.number().int().positive(),
});

export const ConversationRefSchema = z.object({
	kind: z.enum(['discord', 'slack', 'terminal', 'macos']),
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

export const PersonaSchema = z.object({
	id: z.string(),
	displayName: z.string(),
	avatarUrl: z.string().optional(),
});

export const RenderActionSchema = z.object({
	id: z.string(),
	kind: z.enum(['approve', 'deny', 'always_allow']),
	label: z.string(),
	style: z.enum(['primary', 'danger']).optional(),
});

export const SessionBackendConfigSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('agent-sdk'),
		model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5', 'inherit']).optional(),
		allowedTools: z.array(z.string()).optional(),
		cwdMode: z.enum(['space_root', 'rex_state_dir']).optional(),
	}),
	z.object({
		kind: z.literal('agent-sdk-session'),
		model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5', 'inherit']).optional(),
		allowedTools: z.array(z.string()).optional(),
		cwdMode: z.enum(['space_root', 'rex_state_dir']).optional(),
	}),
	z.object({ kind: z.literal('mock') }),
	z.object({
		kind: z.literal('playback'),
		recordingId: z.string(),
		speed: z.number().optional(),
		maxDelayMs: z.number().optional(),
		loop: z.boolean().optional(),
	}),
	z.object({
		kind: z.literal('pi'),
		model: z.string().optional(),
		provider: z.string().optional(),
		thinkingLevel: z.enum(['none', 'low', 'medium', 'high']).optional(),
		additionalTools: z.array(z.string()).optional(),
		persistSessions: z.boolean().optional(),
		systemPrompt: z.string().optional(),
		codeSource: z.enum(['injected', 'materialized']).optional(),
		materializedDir: z.string().optional(),
		materializedCwd: z.enum(['project', 'materialized']).optional(),
	}),
]);

export const BindingSchema = z.object({
	bindingId: z.string(),
	gatewayId: z.string(),
	conversation: ConversationRefSchema,
	/** Project this binding routes to. Required. */
	projectId: z.string(),
	/** Session backend configuration. Overrides project-level defaults. */
	sessionBackend: SessionBackendConfigSchema.optional(),
	/** Optional sessionId for threaded sessions. */
	sessionId: z.string().optional(),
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
	kind: z.enum(['discord', 'slack', 'terminal', 'macos']),
	capabilities: GatewayCapabilitiesSchema,
	authToken: z.string().optional(),
});

export const BindingUpsertSchema = z.object({ binding: BindingSchema });
export const BindingListSchema = z.object({}).strict();

export const ControlPlaneHelloSchema = z.object({
	serverId: z.string(),
	protocolVersion: z.literal(2),
	features: z.object({ hooksHttp: z.boolean(), sidecar: z.boolean() }),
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

export const ControlPlaneSidecarResponseSchema = z.object({
	projectId: z.string(),
	ui: UiHandleSchema,
	content: z.string(),
	persona: PersonaSchema,
	actions: z.array(RenderActionSchema).optional(),
	inReplyTo: z.string().optional(),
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

export const ControlPlaneErrorSchema = z.object({
	code: z.string(),
	message: z.string(),
	detail: z.unknown().optional(),
});

export function parseEnvelope(data: unknown): Envelope {
	return EnvelopeSchema.parse(data) as Envelope;
}
