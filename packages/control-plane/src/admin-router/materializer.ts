import type { Router } from 'express';
import {
	type AdminRouterDeps,
	DematerializeSchema,
	MaterializeSchema,
	handleValidationError,
} from './shared.js';

export function registerAdminMaterializerRoutes(router: Router, deps: AdminRouterDeps): void {
	router.post('/projects/:projectId/materialize', async (req, res) => {
		const parseResult = MaterializeSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		try {
			const manifest = await deps.projectMaterializer.materialize(req.params.projectId, {
				outputDir: parseResult.data.outputDir,
			});
			return res.json({ manifest });
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to materialize space',
			});
		}
	});

	router.post('/projects/:projectId/dematerialize', async (req, res) => {
		const parseResult = DematerializeSchema.safeParse(req.body ?? {});
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		try {
			const result = await deps.projectMaterializer.dematerialize(req.params.projectId, {
				inputDir: parseResult.data.inputDir,
				deleteMissing: parseResult.data.deleteMissing,
				actor: parseResult.data.actor,
			});
			return res.json(result);
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to dematerialize space',
			});
		}
	});
}
