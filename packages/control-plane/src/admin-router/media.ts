import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Router } from 'express';
import { type AdminRouterDeps, log } from './shared.js';

export function registerAdminMediaRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/media', (req, res) => {
		if (!deps.mediaRepo) {
			return res.status(503).json({ error: 'media not available' });
		}

		const projectId = req.query.projectId as string | undefined;
		const runId = req.query.runId as string | undefined;
		const limit = req.query.limit ? Number.parseInt(req.query.limit as string, 10) : undefined;

		const media = deps.mediaRepo.listMedia({ projectId, runId, limit });
		return res.json({ media });
	});

	router.get('/media/:mediaId', (req, res) => {
		if (!deps.mediaRepo) {
			return res.status(503).json({ error: 'media not available' });
		}

		const { mediaId } = req.params;

		if (!/^[a-zA-Z0-9_-]+$/.test(mediaId)) {
			return res.status(400).json({ error: 'invalid media id format' });
		}

		const media = deps.mediaRepo.getMedia(mediaId);
		if (!media) return res.status(404).json({ error: 'media not found' });
		return res.json(media);
	});

	router.get('/media/:mediaId/content', (req, res) => {
		if (!deps.mediaRepo) {
			return res.status(503).json({ error: 'media not available' });
		}

		const { mediaId } = req.params;

		if (!/^[a-zA-Z0-9_-]+$/.test(mediaId)) {
			return res.status(400).json({ error: 'invalid media id format' });
		}

		const media = deps.mediaRepo.getMedia(mediaId);
		if (!media) {
			return res.status(404).json({ error: 'media not found' });
		}

		res.setHeader('Content-Type', media.mimeType ?? 'application/octet-stream');
		if (media.filename) {
			const safeFilename = media.filename.replace(/[^\w\s.-]/g, '_');
			res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
		}
		res.setHeader('Cache-Control', 'private');

		if (media.storageKind === 'db' && media.data) {
			return res.send(media.data);
		}

		if (media.storageKind === 'file' && media.dataPath) {
			const mediaBaseDir = join(deps.stateDir, 'media');

			try {
				if (!existsSync(media.dataPath)) {
					return res.status(404).json({
						error: 'media file not found',
						mediaId,
					});
				}

				const resolvedMediaPath = realpathSync(media.dataPath);
				const resolvedBaseDir = realpathSync(mediaBaseDir);

				if (!resolvedMediaPath.startsWith(resolvedBaseDir)) {
					log.warn('admin.media.path_traversal', {
						message: 'Path traversal attempt detected',
						data: { mediaId, dataPath: media.dataPath, resolvedMediaPath, resolvedBaseDir },
					});
					return res.status(403).json({ error: 'access denied' });
				}

				return res.sendFile(resolvedMediaPath);
			} catch (err) {
				log.error('admin.media.error', {
					message: 'Error streaming media file',
					data: { mediaId },
					err: { message: err instanceof Error ? err.message : String(err) },
				});
				return res.status(500).json({ error: 'failed to read media file' });
			}
		}

		return res.status(500).json({ error: 'media storage not available' });
	});
}
