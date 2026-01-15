import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Router } from 'express';
import { type AdminRouterDeps, log } from './shared.js';

export function registerAdminRecordingRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/recordings', (_req, res) => {
		if (!deps.recordingsRepo) {
			return res.status(503).json({ error: 'recordings not available' });
		}
		return res.json({ recordings: deps.recordingsRepo.list() });
	});

	router.get('/recordings/:recordingId', (req, res) => {
		if (!deps.recordingsRepo) {
			return res.status(503).json({ error: 'recordings not available' });
		}
		const recording = deps.recordingsRepo.get(req.params.recordingId);
		if (!recording) return res.status(404).json({ error: 'recording not found' });
		return res.json(recording);
	});

	router.get('/recordings/:recordingId/events', (req, res) => {
		if (!deps.recordingsRepo) {
			return res.status(503).json({ error: 'recordings not available' });
		}

		const { recordingId } = req.params;

		if (!/^[a-zA-Z0-9_-]+$/.test(recordingId)) {
			return res.status(400).json({ error: 'invalid recording id format' });
		}

		const recording = deps.recordingsRepo.get(recordingId);
		if (!recording) {
			return res.status(404).json({ error: 'recording not found' });
		}

		const eventsPath = deps.recordingsRepo.eventsPath(recordingId);
		const recordingsBaseDir = join(deps.stateDir, 'recordings');
		try {
			if (!existsSync(eventsPath)) {
				return res.status(404).json({
					error: 'events file not found',
					recordingId,
					status: recording.status,
				});
			}

			const resolvedEventsPath = realpathSync(eventsPath);
			const resolvedBaseDir = realpathSync(recordingsBaseDir);

			if (!resolvedEventsPath.startsWith(resolvedBaseDir)) {
				log.warn('admin.recordings.events.path_traversal', {
					message: 'Path traversal attempt detected',
					data: { recordingId, eventsPath, resolvedEventsPath, resolvedBaseDir },
				});
				return res.status(403).json({ error: 'access denied' });
			}

			res.setHeader('Content-Type', 'application/x-ndjson');
			res.setHeader('Cache-Control', 'private');
			return res.sendFile(resolvedEventsPath);
		} catch (err) {
			log.error('admin.recordings.events.error', {
				message: 'Error streaming events file',
				data: { recordingId },
				err: { message: err instanceof Error ? err.message : String(err) },
			});
			return res.status(500).json({ error: 'failed to read events file' });
		}
	});
}
