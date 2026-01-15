import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Router } from 'express';
import { resolveStorageRoot } from '../db/index.js';
import { type AdminRouterDeps, log } from './shared.js';

export function registerAdminSessionOutputRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/session-outputs', (req, res) => {
		if (!deps.sessionOutputsRepo) {
			return res.status(503).json({ error: 'session outputs not available' });
		}

		const sessionId = req.query.sessionId as string | undefined;
		const kind = req.query.kind as string | undefined;
		const limit = req.query.limit ? Number.parseInt(req.query.limit as string, 10) : undefined;

		const outputs = deps.sessionOutputsRepo.listOutputs({ sessionId, kind, limit });
		return res.json({ outputs });
	});

	router.get('/session-outputs/:outputId', (req, res) => {
		if (!deps.sessionOutputsRepo) {
			return res.status(503).json({ error: 'session outputs not available' });
		}

		const { outputId } = req.params;

		if (!/^[a-zA-Z0-9_-]+$/.test(outputId)) {
			return res.status(400).json({ error: 'invalid output id format' });
		}

		const output = deps.sessionOutputsRepo.getOutput(outputId);
		if (!output) return res.status(404).json({ error: 'session output not found' });
		return res.json(output);
	});

	router.get('/session-outputs/:outputId/content', (req, res) => {
		if (!deps.sessionOutputsRepo) {
			return res.status(503).json({ error: 'session outputs not available' });
		}

		const { outputId } = req.params;

		if (!/^[a-zA-Z0-9_-]+$/.test(outputId)) {
			return res.status(400).json({ error: 'invalid output id format' });
		}

		const output = deps.sessionOutputsRepo.getOutput(outputId);
		if (!output) {
			return res.status(404).json({ error: 'session output not found' });
		}

		const rootDir = resolveStorageRoot(output.storageRootKind, deps.stateDir);
		if (!rootDir) {
			log.warn('admin.session_outputs.unknown_root', {
				message: 'Unknown storage root kind',
				data: { outputId, storageRootKind: output.storageRootKind },
			});
			return res.status(500).json({ error: 'unknown storage root' });
		}

		const filePath = join(rootDir, output.relativePath);

		try {
			if (!existsSync(filePath)) {
				return res.status(404).json({
					error: 'output file not found',
					outputId,
					kind: output.kind,
				});
			}

			const resolvedFilePath = realpathSync(filePath);
			const resolvedRootDir = realpathSync(rootDir);

			if (!resolvedFilePath.startsWith(resolvedRootDir)) {
				log.warn('admin.session_outputs.path_traversal', {
					message: 'Path traversal attempt detected',
					data: { outputId, filePath, resolvedFilePath, resolvedRootDir },
				});
				return res.status(403).json({ error: 'access denied' });
			}

			let contentType = 'application/octet-stream';
			if (output.kind === 'transcript' || output.relativePath.endsWith('.jsonl')) {
				contentType = 'application/x-ndjson';
			} else if (output.relativePath.endsWith('.json')) {
				contentType = 'application/json';
			}

			res.setHeader('Content-Type', contentType);
			res.setHeader('Cache-Control', 'private');
			if (output.contentHash) {
				res.setHeader('ETag', output.contentHash);
			}

			return res.sendFile(resolvedFilePath);
		} catch (err) {
			log.error('admin.session_outputs.error', {
				message: 'Error streaming output file',
				data: { outputId },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
			return res.status(500).json({ error: 'failed to read output file' });
		}
	});
}
