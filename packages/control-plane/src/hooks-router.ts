import { HookIngressBodySchema } from '@rex/protocol';
import type { HookPermissionResponse } from '@rex/shared';
import express from 'express';
import type { Ledger } from './ledger.js';
import type { PermissionManager } from './permission-manager.js';
import type { ProjectRegistry } from './registry.js';
import type { RunManager } from './run-manager.js';
import type { SessionObserver } from './session-observer.js';

function tokenOk(req: express.Request, expected: string): boolean {
	const token = req.header('x-rex-token');
	return Boolean(token && token === expected);
}

export function createHooksRouter(deps: {
	registry: ProjectRegistry;
	runs: RunManager;
	perms: PermissionManager;
	sessions: SessionObserver;
	ledger: Ledger;
	authToken: string;
}): express.Router {
	const router = express.Router();

	router.post('/event', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const body = HookIngressBodySchema.parse(req.body);
		const hook = body.hook;
		if (!hook || typeof hook !== 'object') return res.status(204).end();

		const payload = hook as Record<string, unknown>;
		const projectId =
			(typeof payload.cwd === 'string' && deps.registry.resolveProjectIdForPath(payload.cwd)) ||
			(typeof payload.transcript_path === 'string' &&
				deps.registry.resolveProjectIdForPath(payload.transcript_path)) ||
			(typeof payload.session_id === 'string' &&
				deps.sessions.resolveBySessionId(payload.session_id));

		if (!projectId) return res.status(204).end();
		const hookName =
			typeof payload.hook_event_name === 'string' ? payload.hook_event_name : 'unknown';
		const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id : undefined;
		const runId = deps.runs.getActiveRun(projectId)?.runId;
		deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			projectId,
			runId,
			hook: hookName,
			toolUseId,
		});
		deps.sessions.observe(projectId, hook);
		deps.runs.onHookEvent(projectId, payload);
		return res.status(204).end();
	});

	router.post('/permission', async (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const body = HookIngressBodySchema.parse(req.body);
		const hook = body.hook;

		// Allow pass-through for invalid payloads (log but don't block)
		if (!hook || typeof hook !== 'object') {
			console.log('[hooks] permission: invalid payload, allowing pass-through');
			const allow: HookPermissionResponse = { decision: 'allow' };
			return res.status(200).json(allow);
		}

		const payload = hook as Record<string, unknown>;
		const projectId =
			(typeof payload.cwd === 'string' && deps.registry.resolveProjectIdForPath(payload.cwd)) ||
			(typeof payload.transcript_path === 'string' &&
				deps.registry.resolveProjectIdForPath(payload.transcript_path)) ||
			(typeof payload.session_id === 'string' &&
				deps.sessions.resolveBySessionId(payload.session_id));

		const hookName =
			typeof payload.hook_event_name === 'string' ? payload.hook_event_name : 'unknown';
		const toolUseId = typeof payload.tool_use_id === 'string' ? payload.tool_use_id : undefined;
		const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : undefined;

		// Allow pass-through for unknown projects (log but don't block)
		if (!projectId) {
			console.log(`[hooks] permission: unknown project for ${toolName}, allowing pass-through`);
			const allow: HookPermissionResponse = { decision: 'allow' };
			return res.status(200).json(allow);
		}

		const runId = deps.runs.getActiveRun(projectId)?.runId;

		// Allow pass-through when no active run (log but don't block)
		if (!runId) {
			console.log(`[hooks] permission: no active run for ${projectId}/${toolName}, allowing pass-through`);
			deps.ledger.append({
				t: Date.now(),
				k: 'hook.event',
				projectId,
				runId: undefined,
				hook: hookName,
				toolUseId,
			});
			deps.sessions.observe(projectId, hook);
			const allow: HookPermissionResponse = { decision: 'allow' };
			return res.status(200).json(allow);
		}

		deps.ledger.append({
			t: Date.now(),
			k: 'hook.event',
			projectId,
			runId,
			hook: hookName,
			toolUseId,
		});
		deps.sessions.observe(projectId, hook);
		const decision = await deps.perms.requestDecision(projectId, payload);
		return res.status(200).json(decision);
	});

	return router;
}
