import type { Router } from 'express';
import { getCanonicalWrkqDbPath } from '../services/wrkq-utils.js';
import {
	type AdminRouterDeps,
	CreateSpaceSchema,
	UpdateSpaceSchema,
	handleValidationError,
	normalizeSpaceBody,
	withSpaceId,
} from './shared.js';

export function registerAdminProjectRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/projects', (_req, res) => {
		return res.json(deps.registry.listProjects().map(withSpaceId));
	});

	router.get('/projects/wrkq', (_req, res) => {
		const canonicalDbPath = getCanonicalWrkqDbPath();
		if (!canonicalDbPath) {
			return res.json({ workspaces: [] });
		}
		const wrkqProjects = deps.registry.listProjects().filter((p) => p.wrkqEnabled !== false);
		const workspaces = wrkqProjects.map((p) => ({
			id: p.projectId,
			name: p.wrkqDisplayName || p.projectId,
			root: p.rootDir,
			dbPath: canonicalDbPath,
			enabled: p.wrkqEnabled ?? true,
		}));
		return res.json({ workspaces });
	});

	router.post('/projects', async (req, res) => {
		const parseResult = CreateSpaceSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const {
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
			persona,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;

		const space = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
			persona,
			wrkqEnabled,
			wrkqDisplayName,
		});
		if (deps.wrkqIndex && projectId) {
			try {
				await deps.wrkqIndex.upsertProject(projectId);
			} catch (err) {
				console.warn(`[WrkqIndex] Failed to index project ${projectId}:`, err);
			}
		}
		return res.json(withSpaceId(space));
	});

	router.delete('/projects/:projectId', async (req, res) => {
		const ok = deps.registry.removeProject(req.params.projectId);
		if (ok && deps.wrkqIndex) {
			deps.wrkqIndex.removeProject(req.params.projectId);
		}
		return res.status(ok ? 204 : 404).end();
	});

	router.get('/projects/:projectId', (req, res) => {
		const space = deps.registry.getProject(req.params.projectId);
		if (!space) return res.status(404).json({ error: 'space not found' });
		return res.json(withSpaceId(space));
	});

	router.get('/spaces', (_req, res) => {
		return res.json(deps.registry.listProjects().map(withSpaceId));
	});

	router.post('/spaces', async (req, res) => {
		const body = normalizeSpaceBody(req.body ?? {});
		const parseResult = CreateSpaceSchema.safeParse(body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const {
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
			persona,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;

		const space = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
			persona,
			wrkqEnabled,
			wrkqDisplayName,
		});
		if (deps.wrkqIndex && projectId) {
			try {
				await deps.wrkqIndex.upsertProject(projectId);
			} catch (err) {
				console.warn(`[WrkqIndex] Failed to index project ${projectId}:`, err);
			}
		}
		return res.json(withSpaceId(space));
	});

	router.get('/spaces/:spaceId', (req, res) => {
		const space = deps.registry.getProject(req.params.spaceId);
		if (!space) return res.status(404).json({ error: 'space not found' });
		return res.json(withSpaceId(space));
	});

	router.patch('/spaces/:spaceId', async (req, res) => {
		const { spaceId } = req.params;
		const existing = deps.registry.getProject(spaceId);
		if (!existing) return res.status(404).json({ error: 'space not found' });

		const parseResult = UpdateSpaceSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const { rootDir, sessionBackend, permissionPolicy, persona, wrkqEnabled, wrkqDisplayName } =
			parseResult.data;

		try {
			const updated = deps.registry.updateProject(spaceId, {
				...(rootDir ? { rootDir } : {}),
				...(sessionBackend ? { sessionBackend } : {}),
				...(permissionPolicy ? { permissionPolicy } : {}),
				...(persona ? { persona } : {}),
				...(wrkqEnabled !== undefined ? { wrkqEnabled } : {}),
				...(wrkqDisplayName !== undefined ? { wrkqDisplayName } : {}),
			});
			if (deps.wrkqIndex) {
				try {
					await deps.wrkqIndex.upsertProject(spaceId);
				} catch (err) {
					console.warn(`[WrkqIndex] Failed to index project ${spaceId}:`, err);
				}
			}
			return res.json(withSpaceId(updated));
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to update space',
			});
		}
	});

	router.delete('/spaces/:spaceId', (req, res) => {
		const ok = deps.registry.removeProject(req.params.spaceId);
		if (ok && deps.wrkqIndex) {
			deps.wrkqIndex.removeProject(req.params.spaceId);
		}
		return res.status(ok ? 204 : 404).end();
	});

	router.patch('/projects/:projectId', async (req, res) => {
		const { projectId } = req.params;
		const existing = deps.registry.getProject(projectId);
		if (!existing) return res.status(404).json({ error: 'space not found' });

		const parseResult = UpdateSpaceSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const { rootDir, sessionBackend, permissionPolicy, persona, wrkqEnabled, wrkqDisplayName } =
			parseResult.data;

		try {
			const updated = deps.registry.updateProject(projectId, {
				...(rootDir ? { rootDir } : {}),
				...(sessionBackend ? { sessionBackend } : {}),
				...(permissionPolicy ? { permissionPolicy } : {}),
				...(persona ? { persona } : {}),
				...(wrkqEnabled !== undefined ? { wrkqEnabled } : {}),
				...(wrkqDisplayName !== undefined ? { wrkqDisplayName } : {}),
			});
			if (deps.wrkqIndex) {
				try {
					await deps.wrkqIndex.upsertProject(projectId);
				} catch (err) {
					console.warn(`[WrkqIndex] Failed to index project ${projectId}:`, err);
				}
			}
			return res.json(withSpaceId(updated));
		} catch (error) {
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to update space',
			});
		}
	});
}
