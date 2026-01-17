import { HookIngressBodySchema, type HookPermissionResponse, createLogger } from '@lherron/shared';
import express from 'express';
import type { HookEventBus } from './hook-event-bus.js';
import { requireAuth } from './middleware/auth.js';
import type { RecordingsManager } from './recordings/manager.js';

const log = createLogger({ component: 'control-plane' });

/**
 * HTTP adapter for external hook events.
 * This is a thin adapter that routes HTTP → HookEventBus.
 */
export function createHooksRouter(deps: {
	hookEventBus: HookEventBus;
	recordings: RecordingsManager;
	authToken: string;
}): express.Router {
	const router = express.Router();

	router.use(requireAuth(deps.authToken));

	router.post('/event', async (req, res) => {
		const parseResult = HookIngressBodySchema.safeParse(req.body);
		if (!parseResult.success) {
			log.warn('hook.event.validation-error', {
				message: 'Invalid hook event payload',
				data: { errors: parseResult.error.errors },
			});
			return res.status(400).json({
				error: 'Invalid hook event payload',
				details: parseResult.error.errors.map((e) => ({
					path: e.path.join('.'),
					message: e.message,
				})),
			});
		}
		const body = parseResult.data;
		const hook = body.hook;
		if (!hook || typeof hook !== 'object') return res.status(204).end();

		const payload = hook as Record<string, unknown>;
		const projectId = deps.hookEventBus.resolveProjectId(payload);

		if (!projectId) return res.status(204).end();
		if (!deps.hookEventBus.isHookAllowed(projectId, payload)) {
			log.warn('hook.event.disallowed', {
				message: 'Hook ignored (non-terminal/non-playback)',
				trace: { projectId },
			});
			return res.status(204).end();
		}

		deps.recordings.recordHookIngress(projectId, '/hooks/event', body.meta, hook);

		// Resolve or bind sessionId from hook payload for session-scoped routing
		const sessionId = deps.hookEventBus.resolveOrBindSessionId(projectId, payload);

		// Emit the hook event (non-blocking) with session context
		deps.hookEventBus.emitHook(projectId, payload, sessionId);
		return res.status(204).end();
	});

	router.post('/permission', async (req, res) => {
		const capturedAt = Date.now();
		const parseResult = HookIngressBodySchema.safeParse(req.body);
		if (!parseResult.success) {
			log.warn('hook.permission.validation-error', {
				message: 'Invalid permission request payload',
				data: { errors: parseResult.error.errors },
			});
			return res.status(400).json({
				error: 'Invalid permission request payload',
				details: parseResult.error.errors.map((e) => ({
					path: e.path.join('.'),
					message: e.message,
				})),
			});
		}
		const body = parseResult.data;
		const hook = body.hook;

		// Allow pass-through for invalid payloads (log but don't block)
		if (!hook || typeof hook !== 'object') {
			log.warn('hook.permission.passthrough', {
				message: 'Invalid payload, allowing pass-through',
			});
			const allow: HookPermissionResponse = { decision: 'allow' };
			return res.status(200).json(allow);
		}

		const payload = hook as Record<string, unknown>;
		const projectId = deps.hookEventBus.resolveProjectId(payload);
		const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : undefined;

		// Allow pass-through for unknown spaces (log but don't block)
		if (!projectId) {
			log.warn('hook.permission.passthrough', {
				message: 'Unknown space, allowing pass-through',
				data: { toolName },
			});
			const allow: HookPermissionResponse = { decision: 'allow' };
			return res.status(200).json(allow);
		}
		if (!deps.hookEventBus.isHookAllowed(projectId, payload)) {
			log.warn('hook.permission.passthrough', {
				message: 'Hooks disabled for non-terminal/non-playback',
				data: { toolName },
			});
			const allow: HookPermissionResponse = { decision: 'allow' };
			return res.status(200).json(allow);
		}

		// Resolve or bind sessionId from hook payload for session-scoped routing
		const sessionId = deps.hookEventBus.resolveOrBindSessionId(projectId, payload);
		let runId = deps.hookEventBus.getActiveRunIdForSession(projectId, sessionId);
		if (!runId && !sessionId) {
			runId = deps.hookEventBus.getActiveRunId(projectId);
		}

		// Allow pass-through when no active run (log but don't block)
		if (!runId) {
			log.warn('hook.permission.passthrough', {
				message: 'No active run, allowing pass-through',
				trace: { projectId, sessionId },
				data: { toolName },
			});
			// Still emit the hook for observability, even without an active run
			deps.hookEventBus.emitHook(projectId, payload, sessionId);
			const allow: HookPermissionResponse = { decision: 'allow' };
			deps.recordings.recordPermissionResponse(
				projectId,
				'/hooks/permission',
				body.meta,
				hook,
				allow,
				{
					capturedAt,
				},
			);
			return res.status(200).json(allow);
		}

		// Request permission decision (blocking) with session context
		const decision = await deps.hookEventBus.requestPermission(projectId, payload, sessionId);
		deps.recordings.recordPermissionResponse(
			projectId,
			'/hooks/permission',
			body.meta,
			hook,
			decision,
			{ capturedAt },
		);
		return res.status(200).json(decision);
	});

	return router;
}
