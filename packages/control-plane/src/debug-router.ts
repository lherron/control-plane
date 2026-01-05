import { randomUUID } from 'node:crypto';
import type { NormalizedInput, UiHandle } from '@lherron/shared';
import express from 'express';
import type { GatewayServer } from './gateway-server.js';
import type { Ledger } from './ledger.js';
import type { RecordingsManager } from './recordings/manager.js';
import type { RunManager } from './run-manager.js';

function tokenOk(req: express.Request, expected: string): boolean {
	const token = req.header('x-cp-token');
	return Boolean(token && token === expected);
}

export function createDebugRouter(deps: {
	ledger: Ledger;
	recordings: RecordingsManager;
	stateDir: string;
	authToken: string;
	runs?: RunManager;
	gatewayServer?: GatewayServer;
}): express.Router {
	const router = express.Router();

	router.get('/ledger', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const tail = Number.parseInt(String(req.query.tail ?? '200'), 10) || 200;
		const entries = deps.ledger
			.tail(tail)
			.map((entry) =>
				entry.projectId && !entry.spaceId ? { ...entry, spaceId: entry.projectId } : entry,
			);
		return res.json(entries);
	});

	router.post('/ledger/dump', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const path = deps.ledger.dumpJsonl(deps.stateDir);
		return res.json({ path });
	});

	router.get('/recordings', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		return res.json(deps.recordings.list());
	});

	router.post('/recordings/start', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId, name } = req.body as { projectId?: string; name?: string };
		if (!projectId) return res.status(400).json({ error: 'projectId required' });
		if (!name) return res.status(400).json({ error: 'name required' });
		const started = deps.recordings.start(projectId, name);
		return res.json(started);
	});

	router.post('/recordings/stop', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		const { projectId, recordingId } = req.body as { projectId?: string; recordingId?: string };
		if (!projectId && !recordingId)
			return res.status(400).json({ error: 'projectId or recordingId required' });
		const stopped = deps.recordings.stop({ projectId, recordingId });
		return res.json(stopped);
	});

	// Inject a test run for e2e testing (creates an active run that can be completed by Stop hook)
	router.post('/inject-run', (req, res) => {
		if (!tokenOk(req, deps.authToken)) return res.status(401).json({ error: 'unauthorized' });
		if (!deps.runs || !deps.gatewayServer) {
			return res.status(500).json({ error: 'runs/gatewayServer not configured' });
		}

		const { projectId, gatewayId, channelId, content } = req.body as {
			projectId?: string;
			gatewayId?: string;
			channelId?: string;
			content?: string;
		};

		if (!projectId) return res.status(400).json({ error: 'projectId required' });
		if (!gatewayId) return res.status(400).json({ error: 'gatewayId required' });
		if (!channelId) return res.status(400).json({ error: 'channelId required' });

		const messageId = randomUUID().slice(0, 8);
		const ui: UiHandle = {
			gatewayId,
			kind: 'message',
			id: messageId,
			channelId,
		};

		const input: NormalizedInput = {
			gatewayId,
			conversation: {
				kind: 'discord',
				workspaceId: 'test-guild',
				channelId,
			},
			projectId,
			ui,
			content: content || 'Test message',
			inputKind: 'message',
			attachments: [],
			receivedAt: Date.now(),
		};

		// This creates a run and immediately marks it as running (skipping session start)
		const run = deps.runs.enqueue(input);

		return res.json({ runId: run.runId, projectId, ui });
	});

	return router;
}
