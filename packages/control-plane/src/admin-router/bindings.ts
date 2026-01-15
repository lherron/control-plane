import { randomUUID } from 'node:crypto';
import type { Router } from 'express';
import {
	type AdminRouterDeps,
	BindingSchema,
	CreateBindingSchema,
	handleValidationError,
	normalizeSpaceBody,
	withSpaceId,
} from './shared.js';

export function registerAdminBindingRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/bindings', (_req, res) => {
		return res.json(deps.registry.listBindings().map(withSpaceId));
	});

	router.post('/bindings', (req, res) => {
		const bodyResult = CreateBindingSchema.safeParse(req.body);
		if (!bodyResult.success) {
			return handleValidationError(res, bodyResult.error);
		}
		const { binding } = bodyResult.data;
		const normalized = normalizeSpaceBody(binding as Record<string, unknown>);
		const withDefaults = {
			bindingId: binding.bindingId ?? randomUUID(),
			createdAt: binding.createdAt ?? Date.now(),
			...normalized,
		};
		const parseResult = BindingSchema.safeParse(withDefaults);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const stored = deps.registry.upsertBinding(parseResult.data);
		return res.json(withSpaceId(stored));
	});

	router.delete('/bindings/:bindingId', (req, res) => {
		const ok = deps.registry.removeBinding(req.params.bindingId);
		return res.status(ok ? 204 : 404).end();
	});
}
