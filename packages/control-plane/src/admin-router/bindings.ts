import { randomUUID } from 'node:crypto';
import type { Router } from 'express';
import {
	type AdminRouterDeps,
	BindingSchema,
	CreateBindingSchema,
	handleValidationError,
	log,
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

		// Push updated bindings snapshot to the affected gateway so it picks up
		// changes (e.g. verbose flag) without requiring a restart.
		if (deps.gatewayServer.isConnected(stored.gatewayId)) {
			deps.gatewayServer.sendHello(stored.gatewayId);
			log.info('admin.bindings.push', {
				message: `Pushed bindings snapshot to gateway ${stored.gatewayId}`,
				trace: { gatewayId: stored.gatewayId },
				data: { bindingId: stored.bindingId },
			});
		}

		return res.json(withSpaceId(stored));
	});

	router.delete('/bindings/:bindingId', (req, res) => {
		// Look up the binding before deleting so we know which gateway to notify
		const binding = deps.registry.listBindings().find((b) => b.bindingId === req.params.bindingId);
		const ok = deps.registry.removeBinding(req.params.bindingId);

		// Push updated snapshot to the affected gateway after deletion
		if (ok && binding && deps.gatewayServer.isConnected(binding.gatewayId)) {
			deps.gatewayServer.sendHello(binding.gatewayId);
			log.info('admin.bindings.push', {
				message: `Pushed bindings snapshot to gateway ${binding.gatewayId} after binding removal`,
				trace: { gatewayId: binding.gatewayId },
				data: { bindingId: req.params.bindingId },
			});
		}

		return res.status(ok ? 204 : 404).end();
	});
}
