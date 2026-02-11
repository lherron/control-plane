/**
 * Zod schemas for ProjectConfig JSON columns.
 *
 * These validate the canonical (stored) shape of each JSON field
 * in the projects table. Used on the DB-read path to catch corruption.
 */
import { z } from 'zod';
import { PersonaSchema } from './ws.js';

export const PermissionPolicySchema = z.object({
	alwaysAllowTools: z.array(z.string()).optional(),
});

export const PersonaConfigSchema = z.object({
	master: PersonaSchema.optional(),
	blaster: PersonaSchema.optional(),
});

const MasterConfigSchema = z.object({
	model: z.string().optional(),
	provider: z.string().optional(),
	maxTokens: z.number().optional(),
	systemPrompt: z.string().optional(),
});

export const SidecarConfigSchema = z.object({
	enabled: z.boolean(),
	mode: z.enum(['rules', 'llm', 'hybrid']),
	triageModel: z.string().optional(),
	alwaysHandlePatterns: z.array(z.string()).optional(),
	neverHandlePatterns: z.array(z.string()).optional(),
	master: MasterConfigSchema.optional(),
});

export const AspTargetSchema = z.object({
	targetName: z.string(),
});
