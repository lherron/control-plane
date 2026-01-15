import type { Response, Router } from 'express';
import type { AdminRouterDeps } from './shared.js';

export function registerAdminProjectCodeRoutes(router: Router, deps: AdminRouterDeps): void {
	const handleProjectCodeError = (res: Response, error: unknown) => {
		const message = error instanceof Error ? error.message : 'Failed to update space code';
		const status = message.includes('not found') ? 404 : 400;
		return res.status(status).json({ error: message });
	};

	router.post('/projects/:projectId/code', async (req, res) => {
		try {
			const result = await deps.projectCodeStore.create(req.params.projectId, req.body);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'create',
				codeId: result.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.get('/projects/:projectId/code', (req, res) => {
		try {
			return res.json(deps.projectCodeStore.list(req.params.projectId));
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.get('/projects/:projectId/code/:codeId', (req, res) => {
		try {
			const code = deps.projectCodeStore.get(req.params.projectId, req.params.codeId);
			if (!code) return res.status(404).json({ error: 'code not found' });
			return res.json(code);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.put('/projects/:projectId/code/:codeId', async (req, res) => {
		try {
			const result = await deps.projectCodeStore.update(
				req.params.projectId,
				req.params.codeId,
				req.body,
			);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'update',
				codeId: result.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.delete('/projects/:projectId/code/:codeId', (req, res) => {
		try {
			const result = deps.projectCodeStore.delete(req.params.projectId, req.params.codeId);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'delete',
				codeId: req.params.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.post('/projects/:projectId/code/:codeId/enable', (req, res) => {
		try {
			const result = deps.projectCodeStore.setEnabled(
				req.params.projectId,
				req.params.codeId,
				true,
			);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'enable',
				codeId: req.params.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});

	router.post('/projects/:projectId/code/:codeId/disable', (req, res) => {
		try {
			const result = deps.projectCodeStore.setEnabled(
				req.params.projectId,
				req.params.codeId,
				false,
			);
			deps.ledger.append({
				t: Date.now(),
				k: 'project.code',
				projectId: req.params.projectId,
				action: 'disable',
				codeId: req.params.codeId,
			});
			return res.json(result);
		} catch (error) {
			return handleProjectCodeError(res, error);
		}
	});
}
