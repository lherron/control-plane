import type { CronDelivery, CronJob, CronJobState } from '@lherron/shared';
import type { Router } from 'express';
import { z } from 'zod';
import { computeJobNextRunAtMs } from '../scheduler/time.js';
import type { AdminRouterDeps } from './shared.js';
import { handleValidationError } from './shared.js';

const CronScheduleSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('every'),
		every: z.string().min(1),
		anchorMs: z.number().int().positive().optional(),
	}),
	z.object({
		kind: z.literal('cron'),
		expr: z.string().min(1),
		timezone: z.string().min(1).optional(),
		staggerMs: z.number().int().positive().optional(),
	}),
	z.object({
		kind: z.literal('at'),
		at: z.string().min(1),
	}),
]);

const CronPayloadSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('systemEvent'),
		text: z.string(),
	}),
	z.object({
		kind: z.literal('agentTurn'),
		message: z.string(),
		model: z.string().optional(),
		harness: z.string().optional(),
		timeoutSeconds: z.number().int().positive().optional(),
	}),
]);

const ConversationRefSchema = z.object({
	kind: z.enum(['discord', 'slack', 'terminal', 'macos']),
	workspaceId: z.string().optional(),
	channelId: z.string().optional(),
	threadId: z.string().optional(),
	userId: z.string().optional(),
});

const DeliveryTargetSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('none'),
	}),
	z.object({
		kind: z.literal('last'),
	}),
	z.object({
		kind: z.literal('binding'),
		bindingId: z.string().min(1),
	}),
	z.object({
		kind: z.literal('conversation'),
		gatewayId: z.string().min(1),
		conversation: ConversationRefSchema,
	}),
]);

const CronDeliverySchema = z.discriminatedUnion('mode', [
	z.object({
		mode: z.literal('none'),
	}),
	z.object({
		mode: z.literal('announce'),
		target: DeliveryTargetSchema,
		bestEffort: z.boolean().optional(),
	}),
	z.object({
		mode: z.literal('webhook'),
		to: z.string().url(),
		token: z.string().optional(),
		bestEffort: z.boolean().optional(),
	}),
]);

const CreateCronJobSchema = z.object({
	name: z.string().min(1),
	enabled: z.boolean().optional(),
	sessionTarget: z.enum(['main', 'isolated']).optional(),
	sessionId: z.string().optional(),
	wakeMode: z.enum(['now', 'next-heartbeat']).optional(),
	deleteAfterRun: z.boolean().optional(),
	schedule: CronScheduleSchema,
	payload: CronPayloadSchema,
	delivery: CronDeliverySchema.optional(),
});

const PatchCronJobSchema = z
	.object({
		name: z.string().min(1).optional(),
		enabled: z.boolean().optional(),
		sessionTarget: z.enum(['main', 'isolated']).optional(),
		sessionId: z.string().nullable().optional(),
		wakeMode: z.enum(['now', 'next-heartbeat']).optional(),
		deleteAfterRun: z.boolean().optional(),
		schedule: CronScheduleSchema.optional(),
		payload: CronPayloadSchema.optional(),
		delivery: CronDeliverySchema.nullable().optional(),
	})
	.refine((value) => Object.keys(value).length > 0, {
		message: 'At least one field must be provided',
	});

function missingRepo(
	res: Parameters<Router['get']>[1] extends (...args: infer A) => unknown ? A[1] : never,
) {
	return res.status(501).json({ error: 'cron jobs are not enabled' });
}

function projectExists(deps: AdminRouterDeps, projectId: string): boolean {
	return Boolean(deps.registry.getProject(projectId));
}

function computeNextRunAtOrError(
	job: CronJob,
	nowMs: number,
): { ok: true; nextRunAtMs: number | undefined } | { ok: false; message: string } {
	if (!job.enabled) {
		return { ok: true, nextRunAtMs: undefined };
	}
	try {
		return {
			ok: true,
			nextRunAtMs: computeJobNextRunAtMs(job, nowMs),
		};
	} catch (error) {
		return {
			ok: false,
			message: error instanceof Error ? error.message : String(error),
		};
	}
}

function validateJobShape(
	job: Pick<CronJob, 'sessionTarget' | 'sessionId' | 'payload' | 'delivery'>,
): string | undefined {
	if (job.sessionTarget === 'main' && job.payload.kind !== 'systemEvent') {
		return 'main sessionTarget requires payload.kind=systemEvent';
	}
	if (job.sessionTarget === 'isolated' && job.payload.kind !== 'agentTurn') {
		return 'isolated sessionTarget requires payload.kind=agentTurn';
	}
	if (job.sessionTarget === 'isolated' && job.sessionId) {
		return 'isolated sessionTarget does not support sessionId';
	}
	if (job.delivery?.mode === 'announce' && job.sessionTarget !== 'isolated') {
		return 'delivery.mode=announce is only allowed when sessionTarget=isolated';
	}
	return undefined;
}

export function registerAdminCronRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/projects/:projectId/cron/jobs', (req, res) => {
		if (!deps.cronJobsRepo) return missingRepo(res);

		const { projectId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}

		const jobs = deps.cronJobsRepo.listJobs({ projectId });
		return res.json({ jobs });
	});

	router.get('/projects/:projectId/cron/jobs/:jobId', (req, res) => {
		if (!deps.cronJobsRepo) return missingRepo(res);

		const { projectId, jobId } = req.params;
		const job = deps.cronJobsRepo.getJob(jobId);
		if (!job || job.projectId !== projectId) {
			return res.status(404).json({ error: 'cron job not found' });
		}
		return res.json({ job });
	});

	router.post('/projects/:projectId/cron/jobs', (req, res) => {
		if (!deps.cronJobsRepo) return missingRepo(res);

		const { projectId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}

		const parseResult = CreateCronJobSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const now = Date.now();
		const payload = parseResult.data;
		const preview: CronJob = {
			jobId: 'preview',
			projectId,
			name: payload.name,
			enabled: payload.enabled ?? true,
			createdAt: now,
			updatedAt: now,
			sessionTarget: payload.sessionTarget ?? 'main',
			sessionId: payload.sessionId,
			wakeMode: payload.wakeMode ?? 'next-heartbeat',
			deleteAfterRun: payload.deleteAfterRun,
			schedule: payload.schedule,
			payload: payload.payload,
			delivery: payload.delivery as CronDelivery | undefined,
			state: {},
		};

		const shapeError = validateJobShape(preview);
		if (shapeError) {
			return res.status(400).json({
				error: 'Invalid job shape',
				details: shapeError,
			});
		}

		const nextRunProbe = computeNextRunAtOrError(preview, now);
		if (!nextRunProbe.ok) {
			return res.status(400).json({
				error: 'Invalid schedule',
				details: nextRunProbe.message,
			});
		}

		const created = deps.cronJobsRepo.createJob({
			projectId,
			name: payload.name,
			enabled: preview.enabled,
			sessionTarget: preview.sessionTarget,
			sessionId: preview.sessionId,
			wakeMode: preview.wakeMode,
			deleteAfterRun: preview.deleteAfterRun,
			schedule: preview.schedule,
			payload: preview.payload,
			delivery: preview.delivery,
			state: {
				nextRunAtMs: nextRunProbe.nextRunAtMs,
			},
		});

		return res.status(201).json({ job: created });
	});

	router.patch('/projects/:projectId/cron/jobs/:jobId', (req, res) => {
		if (!deps.cronJobsRepo) return missingRepo(res);

		const { projectId, jobId } = req.params;
		const existing = deps.cronJobsRepo.getJob(jobId);
		if (!existing || existing.projectId !== projectId) {
			return res.status(404).json({ error: 'cron job not found' });
		}

		const parseResult = PatchCronJobSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const patch = parseResult.data;
		const now = Date.now();
		const merged: CronJob = {
			...existing,
			...(patch.name !== undefined ? { name: patch.name } : {}),
			...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
			...(patch.sessionTarget !== undefined ? { sessionTarget: patch.sessionTarget } : {}),
			...(patch.sessionId !== undefined ? { sessionId: patch.sessionId ?? undefined } : {}),
			...(patch.wakeMode !== undefined ? { wakeMode: patch.wakeMode } : {}),
			...(patch.deleteAfterRun !== undefined ? { deleteAfterRun: patch.deleteAfterRun } : {}),
			...(patch.schedule !== undefined ? { schedule: patch.schedule } : {}),
			...(patch.payload !== undefined ? { payload: patch.payload } : {}),
			...(patch.delivery !== undefined
				? { delivery: (patch.delivery ?? undefined) as CronDelivery | undefined }
				: {}),
			state: { ...existing.state },
		};

		const shapeError = validateJobShape(merged);
		if (shapeError) {
			return res.status(400).json({
				error: 'Invalid job shape',
				details: shapeError,
			});
		}

		const statePatch: Partial<CronJobState> = {};
		if (patch.schedule !== undefined) {
			statePatch.scheduleError = undefined;
			statePatch.scheduleErrorCount = 0;
		}

		const resetAtStatus =
			merged.schedule.kind === 'at' &&
			(patch.schedule !== undefined || patch.enabled === true || existing.enabled === false);
		if (resetAtStatus) {
			statePatch.lastStatus = undefined;
			statePatch.lastRunAtMs = undefined;
			statePatch.lastDurationMs = undefined;
			statePatch.lastError = undefined;
			merged.state = {
				...merged.state,
				lastStatus: undefined,
			};
		}

		const nextRunProbe = computeNextRunAtOrError(merged, now);
		if (!nextRunProbe.ok) {
			return res.status(400).json({
				error: 'Invalid schedule',
				details: nextRunProbe.message,
			});
		}
		statePatch.nextRunAtMs = nextRunProbe.nextRunAtMs;

		const updated = deps.cronJobsRepo.updateJob(jobId, {
			...(patch.name !== undefined ? { name: patch.name } : {}),
			...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
			...(patch.sessionTarget !== undefined ? { sessionTarget: patch.sessionTarget } : {}),
			...(patch.sessionId !== undefined ? { sessionId: patch.sessionId } : {}),
			...(patch.wakeMode !== undefined ? { wakeMode: patch.wakeMode } : {}),
			...(patch.deleteAfterRun !== undefined ? { deleteAfterRun: patch.deleteAfterRun } : {}),
			...(patch.schedule !== undefined ? { schedule: patch.schedule } : {}),
			...(patch.payload !== undefined ? { payload: patch.payload } : {}),
			...(patch.delivery !== undefined
				? { delivery: (patch.delivery ?? null) as CronDelivery | null }
				: {}),
			state: statePatch,
		});

		return res.json({ job: updated });
	});

	router.delete('/projects/:projectId/cron/jobs/:jobId', (req, res) => {
		if (!deps.cronJobsRepo) return missingRepo(res);

		const { projectId, jobId } = req.params;
		const existing = deps.cronJobsRepo.getJob(jobId);
		if (!existing || existing.projectId !== projectId) {
			return res.status(404).json({ error: 'cron job not found' });
		}

		deps.cronJobsRepo.deleteJob(jobId);
		return res.status(204).send();
	});

	router.post('/projects/:projectId/cron/jobs/:jobId/run', async (req, res) => {
		if (!deps.cronJobsRepo || !deps.cronScheduler) return missingRepo(res);

		const { projectId, jobId } = req.params;
		const existing = deps.cronJobsRepo.getJob(jobId);
		if (!existing || existing.projectId !== projectId) {
			return res.status(404).json({ error: 'cron job not found' });
		}

		await deps.cronScheduler.runJobNow(jobId);
		const updated = deps.cronJobsRepo.getJob(jobId);
		return res.json({ job: updated ?? null });
	});
}
