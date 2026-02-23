import type { Router } from 'express';
import type { AdminRouterDeps } from './shared.js';

function missingRepo(
	res: Parameters<Router['get']>[1] extends (...args: infer A) => unknown ? A[1] : never,
) {
	return res.status(501).json({ error: 'system events repository is not enabled' });
}

function projectExists(deps: AdminRouterDeps, projectId: string): boolean {
	return Boolean(deps.registry.getProject(projectId));
}

function parseOptionalLimit(value: unknown): number | undefined {
	if (typeof value !== 'string' || !value.trim()) return undefined;
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
	return parsed;
}

export function registerAdminSystemEventsRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/projects/:projectId/sessions/:sessionId/system-events', (req, res) => {
		if (!deps.systemEventsRepo) return missingRepo(res);

		const { projectId, sessionId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}
		const session = deps.sessionRepo.getSession(sessionId);
		if (!session || session.projectId !== projectId) {
			return res.status(404).json({ error: 'session not found' });
		}

		const includeClaimed = req.query.includeClaimed === 'true';
		const limit = parseOptionalLimit(req.query.limit);
		const events = deps.systemEventsRepo.listEvents({
			projectId,
			sessionId,
			includeClaimed,
			...(limit ? { limit } : {}),
		});
		return res.json({ events });
	});

	router.delete('/projects/:projectId/sessions/:sessionId/system-events', (req, res) => {
		if (!deps.systemEventsRepo) return missingRepo(res);

		const { projectId, sessionId } = req.params;
		if (!projectExists(deps, projectId)) {
			return res.status(404).json({ error: 'project not found' });
		}
		const session = deps.sessionRepo.getSession(sessionId);
		if (!session || session.projectId !== projectId) {
			return res.status(404).json({ error: 'session not found' });
		}

		const cleared = deps.systemEventsRepo.clearSession(projectId, sessionId);
		return res.json({ cleared });
	});
}
