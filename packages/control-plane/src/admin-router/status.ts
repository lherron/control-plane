import type { Router } from 'express';
import {
	type AdminRouterDeps,
	SendMessageSchema,
	handleValidationError,
	withSpaceId,
} from './shared.js';

export function registerAdminStatusRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/status', (_req, res) => {
		const serverTime = new Date().toISOString();
		const uptime = process.uptime();
		const version = process.env.CP_VERSION ?? process.env.npm_package_version;
		const projects = deps.registry.listProjects().map((project) => ({
			projectId: project.projectId,
			rootDir: project.rootDir,
			activeRun: deps.runs.getActiveRun(project.projectId) ?? null,
		}));
		return res.json({
			serverTime,
			uptime,
			stateDir: deps.stateDir,
			version,
			projects,
			spaces: projects.map(withSpaceId),
		});
	});

	router.post('/send', (req, res) => {
		const parseResult = SendMessageSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}
		const { gatewayId, channelId, threadId, content } = parseResult.data;

		const sent = deps.gatewayServer.sendMessage(gatewayId, channelId, content, threadId);
		if (!sent) {
			return res.status(404).json({ error: 'gateway not connected' });
		}
		return res.json({ ok: true });
	});
}
