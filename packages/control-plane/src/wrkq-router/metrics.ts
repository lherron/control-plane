import type { Router } from 'express';
import {
	type WrkqRouterDeps,
	asyncHandler,
	getCanonicalWrkqDbPath,
	getWrkqEnabledProjects,
	resolveWrkqDbPath,
} from './shared.js';

export function registerWrkqMetricsRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { registry, wrkqCli, index } = deps;

	router.get(
		'/metrics',
		asyncHandler(async (_req, res) => {
			const projects = getWrkqEnabledProjects(registry);
			const canonicalDbPath = getCanonicalWrkqDbPath();
			let health: Array<Record<string, unknown>>;

			if (canonicalDbPath) {
				let doctor: unknown;
				let error: string | null = null;
				try {
					doctor = await wrkqCli.runAdmJson(['doctor'], { dbPath: canonicalDbPath });
				} catch (err) {
					error = err instanceof Error ? err.message : 'unknown error';
				}
				health = projects.map((project) => ({
					projectId: project.projectId,
					projectName: project.wrkqDisplayName || project.projectId,
					dbPath: canonicalDbPath,
					...(error ? { error } : { doctor }),
				}));
			} else {
				health = await Promise.all(
					projects.map(async (project) => {
						const dbPath = resolveWrkqDbPath(project);
						try {
							const doctor = await wrkqCli.runAdmJson(['doctor'], { dbPath });
							return {
								projectId: project.projectId,
								projectName: project.wrkqDisplayName || project.projectId,
								dbPath,
								doctor,
							};
						} catch (err) {
							return {
								projectId: project.projectId,
								projectName: project.wrkqDisplayName || project.projectId,
								dbPath,
								error: err instanceof Error ? err.message : 'unknown error',
							};
						}
					}),
				);
			}

			res.json({
				cli: wrkqCli.getMetrics(),
				index: index?.getStatus() ?? null,
				projects: health,
			});
		}),
	);
}
