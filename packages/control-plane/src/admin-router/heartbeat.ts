import type { Router } from 'express';
import { z } from 'zod';
import type { AdminRouterDeps } from './shared.js';
import { handleValidationError } from './shared.js';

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

const HeartbeatActiveHoursSchema = z.object({
	timezone: z.string().min(1),
	start: z.string().min(1),
	end: z.string().min(1),
});

const PutHeartbeatSchema = z.object({
	enabled: z.boolean().optional(),
	sessionId: z.string().nullable().optional(),
	every: z.string().min(1).nullable().optional(),
	prompt: z.string().nullable().optional(),
	ackMaxChars: z.number().int().positive().nullable().optional(),
	activeHours: HeartbeatActiveHoursSchema.nullable().optional(),
	target: DeliveryTargetSchema.nullable().optional(),
	model: z.string().nullable().optional(),
	harness: z.string().nullable().optional(),
});

const WakeHeartbeatSchema = z.object({
	sessionId: z.string().optional(),
	reason: z.string().optional(),
});

const RunHeartbeatSchema = z.object({
	sessionId: z.string().optional(),
	reasons: z.array(z.string()).optional(),
	waitForBusyMs: z.number().int().nonnegative().optional(),
	force: z.boolean().optional(),
});

function missingDeps(
	res: Parameters<Router['get']>[1] extends (...args: infer A) => unknown ? A[1] : never,
) {
	return res.status(501).json({ error: 'heartbeat service is not enabled' });
}

function projectExists(deps: AdminRouterDeps, projectId: string): boolean {
	return Boolean(deps.registry.getProject(projectId));
}

export function registerAdminHeartbeatRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/projects/:projectId/heartbeat', (req, res) => {
		if (!deps.heartbeatConfigRepo) return missingDeps(res);

		const { projectId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}

		return res.json({
			config: deps.heartbeatConfigRepo.getConfig(projectId),
		});
	});

	router.put('/projects/:projectId/heartbeat', (req, res) => {
		if (!deps.heartbeatConfigRepo) return missingDeps(res);

		const { projectId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}

		const parseResult = PutHeartbeatSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const patch = parseResult.data;
		const config = deps.heartbeatConfigRepo.upsertConfig(projectId, {
			...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
			...(patch.sessionId !== undefined ? { sessionId: patch.sessionId } : {}),
			...(patch.every !== undefined ? { every: patch.every } : {}),
			...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
			...(patch.ackMaxChars !== undefined ? { ackMaxChars: patch.ackMaxChars } : {}),
			...(patch.activeHours !== undefined ? { activeHours: patch.activeHours } : {}),
			...(patch.target !== undefined ? { target: patch.target } : {}),
			...(patch.model !== undefined ? { model: patch.model } : {}),
			...(patch.harness !== undefined ? { harness: patch.harness } : {}),
		});
		return res.json({ config });
	});

	router.post('/projects/:projectId/heartbeat/wake', (req, res) => {
		if (!deps.heartbeatService) return missingDeps(res);

		const { projectId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}

		const parseResult = WakeHeartbeatSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const payload = parseResult.data;
		try {
			deps.heartbeatService.requestHeartbeatNow({
				projectId,
				sessionId: payload.sessionId,
				reason: payload.reason?.trim() || 'manual',
			});
			return res.json({ ok: true });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return res.status(400).json({ error: message });
		}
	});

	router.post('/projects/:projectId/heartbeat/runOnce', async (req, res) => {
		if (!deps.heartbeatService) return missingDeps(res);

		const { projectId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}

		const parseResult = RunHeartbeatSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const payload = parseResult.data;
		try {
			const result = await deps.heartbeatService.runOnce({
				projectId,
				sessionId: payload.sessionId,
				reasons:
					payload.reasons && payload.reasons.length > 0
						? payload.reasons
						: ['manual:admin-runOnce'],
				waitForBusyMs: payload.waitForBusyMs,
				force: payload.force,
			});
			return res.json({ result });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return res.status(400).json({ error: message });
		}
	});
}
