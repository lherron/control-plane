import type { Router } from 'express';
import type { AdminRouterDeps } from './shared.js';

export function registerAdminGatewayRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/gateways', (_req, res) => {
		const gateways = deps.getConnectedGateways().map((conn) => ({
			gatewayId: conn.gatewayId,
			kind: conn.kind,
			status: 'online' as const,
			capabilities: [],
			lastSeen: new Date().toISOString(),
		}));
		return res.json({ gateways });
	});
}
