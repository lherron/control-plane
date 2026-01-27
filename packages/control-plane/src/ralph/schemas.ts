import { z } from 'zod';

export const RalphConfigSchema = z
	.object({
		v: z.literal(1),
		enabled: z.boolean().default(true),
		plannerRoleName: z.string().min(1),
		builderRoleName: z.string().min(1),
		sessionPolicy: z.enum(['resume-or-new', 'new']).default('resume-or-new'),
		maxPlanIterations: z.number().int().nonnegative().default(10),
		maxBuildIterations: z.number().int().nonnegative().default(25),
		maxConsecutiveFailures: z.number().int().positive().default(3),
		tickIntervalMs: z.number().int().positive().default(1500),
		report: z
			.object({
				tag: z.string().min(1).default('RALPH_REPORT'),
			})
			.default({ tag: 'RALPH_REPORT' }),
		spec: z
			.object({
				materialize: z.boolean().default(true),
				dir: z.string().min(1).default('specs'),
			})
			.default({ materialize: true, dir: 'specs' }),
		artifacts: z
			.object({
				implementationPlanPath: z.string().min(1).default('IMPLEMENTATION_PLAN.md'),
				agentsMdPath: z.string().min(1).default('AGENTS.md'),
			})
			.default({ implementationPlanPath: 'IMPLEMENTATION_PLAN.md', agentsMdPath: 'AGENTS.md' }),
		prompts: z.object({
			plan: z.string().min(1),
			build: z.string().min(1),
		}),
	})
	.passthrough();

export type RalphConfig = z.infer<typeof RalphConfigSchema>;

export const RalphRunStateSchema = z
	.object({
		v: z.literal(1),
		nextIterationIndex: z.number().int().nonnegative(),
		nextStepKind: z.enum(['plan', 'build']),
		activeChildRunId: z.string().nullable(),
		activeStepKind: z.enum(['plan', 'build']).nullable().optional(),
		planIterationCount: z.number().int().nonnegative().default(0),
		buildIterationCount: z.number().int().nonnegative().default(0),
		consecutiveFailures: z.number().int().nonnegative(),
		lastError: z.string().optional(),
		lastReportDone: z.boolean().optional(),
	})
	.passthrough();

export type RalphRunState = z.infer<typeof RalphRunStateSchema>;

export const RalphReportSchema = z
	.object({
		done: z.boolean(),
		summary: z.string().optional(),
		completed: z.array(z.string()).optional(),
		remaining: z.array(z.string()).optional(),
		tests: z
			.object({
				ran: z.array(z.string()).optional(),
				pass: z.boolean().optional(),
				notes: z.string().optional(),
			})
			.optional(),
	})
	.passthrough();

export type RalphReport = z.infer<typeof RalphReportSchema>;
