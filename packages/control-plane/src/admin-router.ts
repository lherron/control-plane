import { randomUUID } from 'node:crypto';
import { BindingSchema } from '@lherron/protocol';
import type { Binding, ProjectConfig } from '@lherron/shared';
import express from 'express';
import type { GatewayServer } from './gateway-server.js';
import type { Ledger } from './ledger.js';
import type { ProjectRegistry } from './registry.js';
import type { RunManager } from './run-manager.js';
import type { SessionRepository } from './session-repository.js';

function tokenOk(req: express.Request, expected: string): boolean {
	const token = req.header('x-rex-token');
	return Boolean(token && token === expected);
}

export function createAdminRouter(deps: {
	registry: ProjectRegistry;
	runs: RunManager;
	ledger: Ledger;
	authToken: string;
	stateDir: string;
	gatewayServer: GatewayServer;
	sessionRepo: SessionRepository;
}): express.Router {
	const router = express.Router();

	router.get('/projects', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.registry.listProjects());
	});

	router.post('/projects', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId, rootDir, sessionBackend, permissionPolicy } = (req.body ??
			{}) as Partial<ProjectConfig> & {
			rootDir?: string;
		};
		if (!rootDir) return res.status(400).json({ error: 'rootDir required' });
		const project = deps.registry.upsertProject({
			projectId,
			rootDir,
			sessionBackend,
			permissionPolicy,
		});
		return res.json(project);
	});

	router.delete('/projects/:projectId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const ok = deps.registry.removeProject(req.params.projectId);
		return res.status(ok ? 204 : 404).end();
	});

	router.get('/bindings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.registry.listBindings());
	});

	router.post('/bindings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { binding } = (req.body ?? {}) as { binding?: Partial<Binding> };
		const withDefaults = {
			bindingId: randomUUID(),
			createdAt: Date.now(),
			...binding,
		};
		const parsed = BindingSchema.parse(withDefaults);
		const stored = deps.registry.upsertBinding(parsed);
		return res.json(stored);
	});

	router.delete('/bindings/:bindingId', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const ok = deps.registry.removeBinding(req.params.bindingId);
		return res.status(ok ? 204 : 404).end();
	});

	router.get('/sessions', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId } = req.query as { projectId?: string };
		const sessions = projectId
			? deps.sessionRepo.listSessionsForProject(projectId)
			: deps.sessionRepo.listSessions();
		return res.json(sessions);
	});

	router.get('/status', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const projects = deps.registry.listProjects().map((p) => ({
			projectId: p.projectId,
			rootDir: p.rootDir,
			activeRun: deps.runs.getActiveRun(p.projectId) ?? null,
		}));
		return res.json({ serverTime: Date.now(), projects });
	});

	router.post('/send', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { gatewayId, channelId, threadId, content } = req.body as {
			gatewayId?: string;
			channelId?: string;
			threadId?: string;
			content?: string;
		};
		if (!gatewayId) return res.status(400).json({ error: 'gatewayId required' });
		if (!channelId) return res.status(400).json({ error: 'channelId required' });
		if (!content) return res.status(400).json({ error: 'content required' });

		const sent = deps.gatewayServer.sendMessage(gatewayId, channelId, content, threadId);
		if (!sent) {
			return res.status(404).json({ error: 'gateway not connected' });
		}
		return res.json({ ok: true });
	});

	return router;
}
