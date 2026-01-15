import type { Router } from 'express';
import {
	WrkqNotSupportedError,
	type WrkqRouterDeps,
	asyncHandler,
	createWrkqActorRequestSchema,
	getParam,
	updateWrkqActorRequestSchema,
	wrkqActorResponseSchema,
	wrkqActorsResponseSchema,
} from './shared.js';

export function registerWrkqActorRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { actorDirectory } = deps;

	router.get(
		'/actors',
		asyncHandler(async (_req, res) => {
			if (!actorDirectory) throw new WrkqNotSupportedError('Actor directory not configured');
			const actors = actorDirectory.list();
			res.json(wrkqActorsResponseSchema.parse({ actors }));
		}),
	);

	router.post(
		'/actors',
		asyncHandler(async (req, res) => {
			if (!actorDirectory) throw new WrkqNotSupportedError('Actor directory not configured');
			const data = createWrkqActorRequestSchema.parse(req.body);
			const actor = actorDirectory.create({
				slug: data.slug,
				display_name: data.display_name,
				role: data.role,
				meta: data.meta,
			});
			res.status(201).json(wrkqActorResponseSchema.parse({ actor }));
		}),
	);

	router.patch(
		'/actors/:actorId',
		asyncHandler(async (req, res) => {
			if (!actorDirectory) throw new WrkqNotSupportedError('Actor directory not configured');
			const data = updateWrkqActorRequestSchema.parse(req.body);
			const actor = actorDirectory.update(getParam(req, 'actorId'), data);
			res.json(wrkqActorResponseSchema.parse({ actor }));
		}),
	);
}
