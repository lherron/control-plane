import { isValidMediaId, readMediaRecord } from '@lherron/shared';
import express from 'express';
import { requireAuth } from './middleware/auth.js';

function safeFilename(filename: string): string {
	return filename.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function createMediaRouter(deps: { authToken: string; stateDir: string }): express.Router {
	const router = express.Router();

	router.use(requireAuth(deps.authToken));

	router.get('/media/:id', (req, res) => {
		const id = req.params.id;
		if (!isValidMediaId(id)) return res.status(400).json({ error: 'invalid media id' });

		const record = readMediaRecord(id, deps.stateDir);
		if (!record) return res.status(404).json({ error: 'not found' });

		res.setHeader('Content-Type', record.mimeType ?? 'application/octet-stream');
		if (record.filename) {
			res.setHeader('Content-Disposition', `inline; filename="${safeFilename(record.filename)}"`);
		}

		return res.sendFile(record.dataPath);
	});

	return router;
}
