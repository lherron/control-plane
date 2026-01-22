import type { Router } from 'express';
import { validateTarget } from 'spaces-config';
import { getCanonicalWrkqDbPath } from '../services/wrkq-utils.js';
import {
	type AdminRouterDeps,
	CreateSpaceSchema,
	UpdateSpaceSchema,
	handleValidationError,
	normalizeSpaceBody,
	withSpaceId,
} from './shared.js';

class AspTargetValidationError extends Error {
	availableTargets?: string[];
	constructor(message: string, availableTargets?: string[]) {
		super(message);
		this.name = 'AspTargetValidationError';
		this.availableTargets = availableTargets;
	}
}

async function validateAspTarget(rootDir: string, targetName: string): Promise<void> {
	const result = await validateTarget(rootDir, targetName);
	if (!result.valid) {
		throw new AspTargetValidationError(
			result.error ?? `Invalid ASP target: ${targetName}`,
			result.availableTargets,
		);
	}
}

export function registerAdminProjectRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/projects', (_req, res) => {
		return res.json(deps.registry.listProjects().map(withSpaceId));
	});

	router.get('/projects/wrkq', (_req, res) => {
		const canonicalDbPath = getCanonicalWrkqDbPath();
		const wrkqProjects = deps.registry
			.listProjects()
			.filter((p) => p.wrkqEnabled !== false && (canonicalDbPath || p.wrkqDbPath));
		const workspaces = wrkqProjects.map((p) => ({
			id: p.projectId,
			name: p.wrkqDisplayName || p.projectId,
			root: p.rootDir,
			dbPath: canonicalDbPath ?? p.wrkqDbPath ?? '',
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
			agentSpaces,
			aspTarget,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;

		// Validate ASP target if provided
		if (aspTarget?.targetName) {
			try {
				await validateAspTarget(rootDir, aspTarget.targetName);
			} catch (error) {
				if (error instanceof AspTargetValidationError) {
					return res.status(400).json({
						error: error.message,
						availableTargets: error.availableTargets,
					});
				}
				throw error;
			}
		}

		const space = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
			agentSpaces,
			aspTarget,
			personas,
			sidecar,
			wrkqDbPath,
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
			agentSpaces,
			aspTarget,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;

		// Validate ASP target if provided
		if (aspTarget?.targetName) {
			try {
				await validateAspTarget(rootDir, aspTarget.targetName);
			} catch (error) {
				if (error instanceof AspTargetValidationError) {
					return res.status(400).json({
						error: error.message,
						availableTargets: error.availableTargets,
					});
				}
				throw error;
			}
		}

		const space = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
			agentSpaces,
			aspTarget,
			personas,
			sidecar,
			wrkqDbPath,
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
		const {
			rootDir,
			sessionBackend,
			permissionPolicy,
			agentSpaces,
			aspTarget,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;

		// Validate ASP target if provided
		if (aspTarget?.targetName) {
			const effectiveRootDir = rootDir ?? existing.rootDir;
			try {
				await validateAspTarget(effectiveRootDir, aspTarget.targetName);
			} catch (error) {
				if (error instanceof AspTargetValidationError) {
					return res.status(400).json({
						error: error.message,
						availableTargets: error.availableTargets,
					});
				}
				throw error;
			}
		}

		try {
			const updated = deps.registry.updateProject(spaceId, {
				...(rootDir ? { rootDir } : {}),
				...(sessionBackend ? { sessionBackend } : {}),
				...(permissionPolicy ? { permissionPolicy } : {}),
				...(agentSpaces ? { agentSpaces } : {}),
				...(aspTarget ? { aspTarget } : {}),
				...(personas ? { personas } : {}),
				...(sidecar ? { sidecar } : {}),
				...(wrkqDbPath !== undefined ? { wrkqDbPath } : {}),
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

	router.get('/projects/:projectId/integrity', async (req, res) => {
		try {
			const result = await deps.integrityChecker.checkProject(req.params.projectId);
			return res.json(result);
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to check integrity';
			return res.status(400).json({ error: message });
		}
	});

	router.patch('/projects/:projectId', async (req, res) => {
		const { projectId } = req.params;
		const existing = deps.registry.getProject(projectId);
		if (!existing) return res.status(404).json({ error: 'space not found' });

		const parseResult = UpdateSpaceSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const {
			rootDir,
			sessionBackend,
			permissionPolicy,
			agentSpaces,
			aspTarget,
			personas,
			sidecar,
			wrkqDbPath,
			wrkqEnabled,
			wrkqDisplayName,
		} = parseResult.data;

		// Validate ASP target if provided
		if (aspTarget?.targetName) {
			const effectiveRootDir = rootDir ?? existing.rootDir;
			try {
				await validateAspTarget(effectiveRootDir, aspTarget.targetName);
			} catch (error) {
				if (error instanceof AspTargetValidationError) {
					return res.status(400).json({
						error: error.message,
						availableTargets: error.availableTargets,
					});
				}
				throw error;
			}
		}

		try {
			const updated = deps.registry.updateProject(projectId, {
				...(rootDir ? { rootDir } : {}),
				...(sessionBackend ? { sessionBackend } : {}),
				...(permissionPolicy ? { permissionPolicy } : {}),
				...(agentSpaces ? { agentSpaces } : {}),
				...(aspTarget ? { aspTarget } : {}),
				...(personas ? { personas } : {}),
				...(sidecar ? { sidecar } : {}),
				...(wrkqDbPath !== undefined ? { wrkqDbPath } : {}),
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
