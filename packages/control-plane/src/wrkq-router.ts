/**
 * WRKQ Router
 *
 * Express router for WRKQ task management endpoints.
 * Mounted at /admin/wrkq in the control-plane.
 */
import { type NextFunction, type Request, type Response, Router } from 'express';
import { z } from 'zod';
import { requireAuth } from './middleware/auth.js';
import { registerWrkqActorRoutes } from './wrkq-router/actors.js';
import { registerWrkqCommentRoutes } from './wrkq-router/comments.js';
import { registerWrkqContainerRoutes } from './wrkq-router/containers.js';
import { registerWrkqCrossProjectRoutes } from './wrkq-router/cross-project.js';
import { registerWrkqMetricsRoutes } from './wrkq-router/metrics.js';
import { registerWrkqProjectRoutes } from './wrkq-router/projects.js';
import { registerWrkqRelationRoutes } from './wrkq-router/relations.js';
import {
	WrkqCliError,
	WrkqConflictError,
	WrkqDbUnavailableError,
	WrkqNotFoundError,
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	mapCliError,
	wrkqApiErrorSchema,
} from './wrkq-router/shared.js';
import { registerWrkqSyncRoutes } from './wrkq-router/sync.js';
import { registerWrkqTaskRoutes } from './wrkq-router/tasks.js';
import { registerWrkqTriageRoutes } from './wrkq-router/triage.js';

export type { WrkqRouterDeps };

export function createWrkqRouter(deps: WrkqRouterDeps): Router {
	const router = Router();
	const { authToken } = deps;

	router.use(requireAuth(authToken));

	registerWrkqProjectRoutes(router, deps);
	registerWrkqContainerRoutes(router, deps);
	registerWrkqTaskRoutes(router, deps);
	registerWrkqTriageRoutes(router, deps);
	registerWrkqCommentRoutes(router, deps);
	registerWrkqRelationRoutes(router, deps);
	registerWrkqActorRoutes(router, deps);
	registerWrkqSyncRoutes(router, deps);
	registerWrkqMetricsRoutes(router, deps);
	registerWrkqCrossProjectRoutes(router, deps);

	router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
		if (err instanceof WrkqCliError) {
			const mapped = mapCliError(err);
			if (mapped instanceof WrkqDbUnavailableError) {
				return res.status(503).json(wrkqApiErrorSchema.parse({ message: mapped.message }));
			}
			if (mapped instanceof WrkqNotFoundError) {
				return res.status(404).json(wrkqApiErrorSchema.parse({ message: mapped.message }));
			}
			if (mapped instanceof WrkqConflictError) {
				return res.status(409).json(wrkqApiErrorSchema.parse({ message: mapped.message }));
			}
		}

		if (err instanceof WrkqDbUnavailableError) {
			return res
				.status(503)
				.json(wrkqApiErrorSchema.parse({ message: err.message, details: err.cause?.message }));
		}

		if (err instanceof WrkqNotFoundError) {
			return res.status(404).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof WrkqConflictError) {
			return res.status(409).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof WrkqNotSupportedError) {
			return res.status(501).json(wrkqApiErrorSchema.parse({ message: err.message }));
		}

		if (err instanceof z.ZodError) {
			return res.status(400).json(
				wrkqApiErrorSchema.parse({
					message: 'Invalid request parameters',
					details: err.flatten(),
				}),
			);
		}

		console.error('Unhandled WRKQ API error', err);
		return res.status(500).json(wrkqApiErrorSchema.parse({ message: 'Unexpected server error' }));
	});

	return router;
}
