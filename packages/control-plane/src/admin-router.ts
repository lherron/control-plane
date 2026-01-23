import { Router } from 'express';
import { registerAdminAgentchatRoutes } from './admin-router/agentchat.js';
import { registerAdminAspRoutes } from './admin-router/asp.js';
import { registerAdminBindingRoutes } from './admin-router/bindings.js';
import { registerAdminGatewayRoutes } from './admin-router/gateways.js';
import { registerAdminMaterializerRoutes } from './admin-router/materializer.js';
import { registerAdminMediaRoutes } from './admin-router/media.js';
import { registerAdminProjectCodeRoutes } from './admin-router/project-code.js';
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
	registerAdminProjectCodeRoutes(router, deps);
	registerAdminMaterializerRoutes(router, deps);
	registerAdminBindingRoutes(router, deps);
	registerAdminAspRoutes(router, deps);
	registerAdminSessionRoutes(router, deps);
	registerAdminGatewayRoutes(router, deps);
	registerAdminRunRoutes(router, deps);
	registerAdminStatusRoutes(router, deps);
	registerAdminRecordingRoutes(router, deps);
	registerAdminSessionOutputRoutes(router, deps);
	registerAdminMediaRoutes(router, deps);
	registerAdminWorkItemRoutes(router, deps);
	registerAdminAgentchatRoutes(router, deps);

	return router;
}
