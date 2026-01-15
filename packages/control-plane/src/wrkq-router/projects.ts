import type { Router } from 'express';
import {
	type WrkqRouterDeps,
	asyncHandler,
	ensureProjectRoot,
	fetchContainers,
	getWrkqEnabledProjects,
	projectRootPath,
	resolveWrkqDbPath,
	taskProjectsResponseSchema,
} from './shared.js';

export function registerWrkqProjectRoutes(router: Router, deps: WrkqRouterDeps): void {
	const { registry, wrkqCli, actorDirectory } = deps;

	router.get(
		'/projects',
		asyncHandler(async (_req, res) => {
			const projects = getWrkqEnabledProjects(registry);
			const results = await Promise.all(
				projects.map(async (project) => {
					const dbPath = resolveWrkqDbPath(project);
					await ensureProjectRoot(wrkqCli, actorDirectory, dbPath, project.projectId);
					const rootPath = projectRootPath(project.projectId);
					let root;
					try {
						const containers = await fetchContainers(wrkqCli, dbPath, rootPath);
						root = containers.find((entry) => entry.path === rootPath);
					} catch {
						root = undefined;
					}
					return {
						id: project.projectId,
						uuid: root?.uuid ?? project.projectId,
						slug: root?.slug ?? project.projectId,
						title: root?.title ?? project.wrkqDisplayName ?? project.projectId,
						path: root?.path ?? rootPath,
						enabled: project.wrkqEnabled ?? true,
					};
				}),
			);
			res.json(taskProjectsResponseSchema.parse({ projects: results }));
		}),
	);
}
