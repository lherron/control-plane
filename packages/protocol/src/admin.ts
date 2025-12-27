import { z } from 'zod';

export const ProjectCodeBaseSchema = z.object({
	codeId: z.string(),
	name: z.string(),
	contentHash: z.string(),
	enabled: z.boolean(),
	priority: z.number(),
	createdAt: z.number(),
	createdBy: z.string(),
	updatedAt: z.number(),
	updatedBy: z.string(),
});

export const ProjectSkillFrontmatterSchema = z.object({
	license: z.string().optional(),
	compatibility: z.string().optional(),
	metadata: z.record(z.string(), z.string()).optional(),
	allowedTools: z.array(z.string()).optional(),
});

export const ProjectSkillResourceSchema = z.object({
	path: z.string(),
	contentHash: z.string(),
	sizeBytes: z.number(),
	mimeType: z.string().optional(),
	lastUpdatedAt: z.number(),
});

export const ProjectSkillCodeSchema = ProjectCodeBaseSchema.extend({
	kind: z.literal('skill'),
	description: z.string(),
	markdown: z.string(),
	skillId: z.string().optional(),
	frontmatter: ProjectSkillFrontmatterSchema.optional(),
	resources: z.array(ProjectSkillResourceSchema).optional(),
});

export const ProjectHookCodeSchema = ProjectCodeBaseSchema.extend({
	kind: z.literal('hook'),
	events: z.array(z.string()),
	typescript: z.string(),
	hookId: z.string().optional(),
});

export const ProjectToolCodeSchema = ProjectCodeBaseSchema.extend({
	kind: z.literal('tool'),
	description: z.string(),
	schema: z.record(z.string(), z.unknown()),
	typescript: z.string(),
	toolId: z.string().optional(),
});

export const ProjectCodeSchema = z.discriminatedUnion('kind', [
	ProjectSkillCodeSchema,
	ProjectHookCodeSchema,
	ProjectToolCodeSchema,
]);

export const ProjectCodeCreateSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('skill'),
		name: z.string(),
		description: z.string(),
		markdown: z.string(),
		skillId: z.string().optional(),
		enabled: z.boolean().optional(),
		priority: z.number().optional(),
		actor: z.string().optional(),
	}),
	z.object({
		kind: z.literal('hook'),
		name: z.string(),
		events: z.array(z.string()),
		typescript: z.string(),
		hookId: z.string().optional(),
		enabled: z.boolean().optional(),
		priority: z.number().optional(),
		actor: z.string().optional(),
	}),
	z.object({
		kind: z.literal('tool'),
		name: z.string(),
		description: z.string(),
		schema: z.record(z.string(), z.unknown()),
		typescript: z.string(),
		toolId: z.string().optional(),
		enabled: z.boolean().optional(),
		priority: z.number().optional(),
		actor: z.string().optional(),
	}),
]);

export const ProjectCodeUpdateSchema = z.object({
	name: z.string().optional(),
	description: z.string().optional(),
	markdown: z.string().optional(),
	events: z.array(z.string()).optional(),
	typescript: z.string().optional(),
	schema: z.record(z.string(), z.unknown()).optional(),
	skillId: z.string().optional(),
	hookId: z.string().optional(),
	toolId: z.string().optional(),
	enabled: z.boolean().optional(),
	priority: z.number().optional(),
	actor: z.string().optional(),
});

export const PromptPatchSchema = z.object({
	type: z.enum(['append', 'prepend', 'replace', 'section-replace', 'regex']),
	target: z.enum(['basePrompt', 'contextFiles', 'skills', 'composedPrompt', 'userPrompt']).optional(),
	content: z.string().optional(),
	pattern: z.string().optional(),
	replacement: z.string().optional(),
	section: z.string().optional(),
	scope: z.enum(['run', 'session']),
	ttl: z.number().optional(),
	reason: z.string(),
	actor: z.string(),
	userPrompt: z.string().optional(),
});

export const InjectionCreateSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('skill'),
		name: z.string(),
		description: z.string(),
		markdown: z.string(),
		scope: z.enum(['run', 'session']),
		ttl: z.number().optional(),
		reason: z.string(),
		actor: z.string(),
	}),
	z.object({
		kind: z.literal('hook'),
		name: z.string(),
		events: z.array(z.string()),
		typescript: z.string(),
		scope: z.enum(['run', 'session']),
		ttl: z.number().optional(),
		reason: z.string(),
		actor: z.string(),
	}),
	z.object({
		kind: z.literal('tool'),
		name: z.string(),
		description: z.string(),
		schema: z.record(z.string(), z.unknown()),
		typescript: z.string(),
		scope: z.enum(['run', 'session']),
		ttl: z.number().optional(),
		reason: z.string(),
		actor: z.string(),
	}),
]);
