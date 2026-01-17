import { isAbsolute } from 'node:path';
import type { AspClientBackend, SpaceSpec } from '@lherron/session-agent-spaces';
import type { Router } from 'express';
import { z } from 'zod';
import type { AdminRouterDeps } from './shared.js';
import { handleValidationError } from './shared.js';

const SpaceSpecSchema = z.union([
	z.object({
		spaces: z.array(z.string()).min(1, 'spaces must include at least one entry'),
	}),
	z.object({
		target: z.object({
			targetName: z.string().min(1, 'targetName is required'),
			targetDir: z
				.string()
				.refine((value) => isAbsolute(value), 'targetDir must be an absolute path'),
		}),
	}),
]);

export const AspSpecSchema = z.object({
	spec: SpaceSpecSchema,
});

function isAspClientBackend(backend: unknown): backend is AspClientBackend {
	if (!backend || typeof backend !== 'object') return false;
	const candidate = backend as AspClientBackend;
	return (
		typeof candidate.getCapabilities === 'function' &&
		typeof candidate.resolveSpec === 'function' &&
		typeof candidate.describeSpec === 'function'
	);
}

function getAspBackend(deps: AdminRouterDeps): AspClientBackend | null {
	try {
		const backend = deps.sessionBackends.getBackendForKind('asp');
		return isAspClientBackend(backend) ? backend : null;
	} catch {
		return null;
	}
}

function specFromBody(
	body: unknown,
): { ok: true; spec: SpaceSpec } | { ok: false; error: z.ZodError } {
	const parseResult = AspSpecSchema.safeParse(body);
	if (!parseResult.success) {
		return { ok: false, error: parseResult.error };
	}
	return { ok: true, spec: parseResult.data.spec };
}

export function registerAdminAspRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/harness-capabilities', async (_req, res) => {
		const backend = getAspBackend(deps);
		if (!backend) {
			return res.status(500).json({ error: 'ASP backend not available' });
		}

		try {
			const capabilities = await backend.getCapabilities();
			return res.json(capabilities);
		} catch (error) {
			return res.status(500).json({
				error: 'Failed to fetch harness capabilities',
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});

	router.post('/asp/resolve', async (req, res) => {
		const specResult = specFromBody(req.body);
		if (!specResult.ok) {
			return handleValidationError(res, specResult.error);
		}

		const backend = getAspBackend(deps);
		if (!backend) {
			return res.status(500).json({ error: 'ASP backend not available' });
		}

		try {
			const result = await backend.resolveSpec(specResult.spec);
			return res.json(result);
		} catch (error) {
			return res.status(500).json({
				error: 'Failed to resolve spec',
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});

	router.post('/asp/describe', async (req, res) => {
		const specResult = specFromBody(req.body);
		if (!specResult.ok) {
			return handleValidationError(res, specResult.error);
		}

		const backend = getAspBackend(deps);
		if (!backend) {
			return res.status(500).json({ error: 'ASP backend not available' });
		}

		try {
			const result = await backend.describeSpec(specResult.spec);
			return res.json(result);
		} catch (error) {
			return res.status(500).json({
				error: 'Failed to describe spec',
				message: error instanceof Error ? error.message : String(error),
			});
		}
	});
}
