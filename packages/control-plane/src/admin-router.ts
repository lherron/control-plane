import type { NextFunction, Request, Response } from 'express';
import { Router } from 'express';
import { registerAdminAgentchatRoutes } from './admin-router/agentchat.js';
import { registerAdminAspRoutes } from './admin-router/asp.js';
import { registerAdminBindingRoutes } from './admin-router/bindings.js';
import { registerAdminCronRoutes } from './admin-router/cron.js';
import { registerAdminGatewayRoutes } from './admin-router/gateways.js';
import { registerAdminHeartbeatRoutes } from './admin-router/heartbeat.js';
import { registerAdminMediaRoutes } from './admin-router/media.js';
import { registerAdminProjectRosterRoutes } from './admin-router/project-rosters.js';
import { registerAdminProjectRoutes } from './admin-router/projects.js';
import { registerAdminRalphRoutes } from './admin-router/ralph.js';
import { registerAdminRecordingRoutes } from './admin-router/recordings.js';
import { registerAdminRunRoutes } from './admin-router/runs.js';
import { registerAdminSessionOutputRoutes } from './admin-router/session-outputs.js';
import { registerAdminSessionRoutes } from './admin-router/sessions.js';
import type { AdminRouterDeps } from './admin-router/shared.js';
import { registerAdminSpecsRoutes } from './admin-router/specs.js';
import { registerAdminStatusRoutes } from './admin-router/status.js';
import { registerAdminSystemEventsRoutes } from './admin-router/system-events.js';
import { registerAdminWorkItemRoutes } from './admin-router/work-items.js';
import { requireAuth } from './middleware/auth.js';

export type { AdminRouterDeps };

export function createAdminRouter(deps: AdminRouterDeps): Router {
	const router = Router();

	router.use(requireAuth(deps.authToken, { allowQueryToken: true }));

	registerAdminProjectRoutes(router, deps);
	registerAdminProjectRosterRoutes(router, deps);
	registerAdminSpecsRoutes(router, deps);
	registerAdminRalphRoutes(router, deps);
	registerAdminBindingRoutes(router, deps);
	registerAdminAspRoutes(router, deps);
	registerAdminCronRoutes(router, deps);
	registerAdminHeartbeatRoutes(router, deps);
	registerAdminSystemEventsRoutes(router, deps);
	registerAdminSessionRoutes(router, deps);
	registerAdminGatewayRoutes(router, deps);
	registerAdminRunRoutes(router, deps);
	registerAdminStatusRoutes(router, deps);
	registerAdminRecordingRoutes(router, deps);
	registerAdminSessionOutputRoutes(router, deps);
	registerAdminMediaRoutes(router, deps);
	registerAdminWorkItemRoutes(router, deps);
	registerAdminAgentchatRoutes(router, deps);

	// Catch-all 404 handler with helpful JSON responses
	router.use((req: Request, res: Response, next: NextFunction) => {
		const path = req.path;
		const method = req.method;

		// Skip catch-all for paths that are handled by separately mounted routers
		// (e.g., /admin/wrkq and /admin/tasks are mounted separately after this router)
		if (path.startsWith('/wrkq') || path.startsWith('/tasks')) {
			return next();
		}

		// Build context-aware hints based on the path
		const hints: string[] = [];

		if (path.includes('/specs')) {
			hints.push(
				'Spec routes: GET/POST /projects/:projectId/specs, ' +
					'GET/PUT/DELETE /projects/:projectId/specs/:slug, ' +
					'PATCH /projects/:projectId/specs/:slug/mutations, ' +
					'GET /projects/:projectId/specs/:slug/markdown',
			);
		} else if (path.includes('/roster')) {
			hints.push(
				'Roster routes: GET/PUT /projects/:projectId/roster, ' +
					'GET/PUT/DELETE /projects/:projectId/roster/members/:memberId',
			);
		} else if (path.includes('/runs')) {
			hints.push(
				'Run routes: GET/POST /projects/:projectId/runs, ' +
					'GET /projects/:projectId/runs/:runId, ' +
					'POST /projects/:projectId/runs/:runId/cancel',
			);
		} else if (path.includes('/projects')) {
			hints.push('Project routes: GET/POST /projects, GET/PUT/DELETE /projects/:projectId');
		}

		// Always add general hint
		hints.push('Use GET /status for API health check');

		res.status(404).json({
			error: 'Route not found',
			method,
			path: `/admin${path}`,
			hints,
		});
	});

	return router;
}
