import { z } from 'zod';

export const HookIngressMetaSchema = z.object({
	hookRunId: z.string(),
	pid: z.number().int(),
	ts: z.number(),
	host: z.string().optional(),
});

export const HookIngressBodySchema = z.object({
	hook: z.unknown(),
	meta: HookIngressMetaSchema,
});

export const HookPermissionResponseSchema = z.object({
	decision: z.enum(['allow', 'deny']),
	updatedInput: z.unknown().optional(),
	message: z.string().optional(),
	interrupt: z.boolean().optional(),
});

export const HookStdinBaseSchema = z
	.object({
		hook_event_name: z.string(),
		session_id: z.string().optional(),
		transcript_path: z.string().optional(),
		cwd: z.string().optional(),
		permission_mode: z.string().optional(),
	})
	.passthrough();
