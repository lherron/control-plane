import { randomUUID } from 'node:crypto';
import type { NormalizedInput, UiHandle } from '@lherron/shared';
import express from 'express';
import type { AgentchatBridge } from './agentchat/bridge.js';
import type { GatewayServer } from './gateway-server.js';
import type { Ledger } from './ledger.js';
import { requireAuth } from './middleware/auth.js';
import type { RecordingsManager } from './recordings/manager.js';
import type { RunManager } from './run-manager.js';

export function createDebugRouter(deps: {
	ledger: Ledger;
	recordings: RecordingsManager;
	stateDir: string;
	authToken: string;
	runs?: RunManager;
	gatewayServer?: GatewayServer;
	agentchatBridge?: AgentchatBridge;
}): express.Router {
	const router = express.Router();

	router.use(requireAuth(deps.authToken));

	router.get('/ledger', (req, res) => {
		const tail = Number.parseInt(String(req.query.tail ?? '200'), 10) || 200;
		const entries = deps.ledger.tail(tail);
		return res.json(entries);
	});

	router.post('/ledger/dump', async (req, res) => {
		const path = await deps.ledger.dumpJsonl(deps.stateDir);
		return res.json({ path });
	});

	router.get('/recordings', (req, res) => {
		return res.json(deps.recordings.list());
	});

	router.post('/recordings/start', (req, res) => {
		const { projectId, name } = req.body as { projectId?: string; name?: string };
		if (!projectId) return res.status(400).json({ error: 'projectId required' });
		if (!name) return res.status(400).json({ error: 'name required' });
		const started = deps.recordings.start(projectId, name);
		return res.json(started);
	});

	router.post('/recordings/stop', (req, res) => {
		const { projectId, recordingId } = req.body as { projectId?: string; recordingId?: string };
		if (!projectId && !recordingId)
			return res.status(400).json({ error: 'projectId or recordingId required' });
		const stopped = deps.recordings.stop({ projectId, recordingId });
		return res.json(stopped);
	});

	// Inject a test run for e2e testing (creates an active run that can be completed by Stop hook)
	router.post('/inject-run', (req, res) => {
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

	// Mirror inbound Discord message to agentchat (for e2e testing)
	router.post('/mirror-inbound', (req, res) => {
		if (!deps.agentchatBridge) {
			return res.status(500).json({ error: 'agentchatBridge not configured' });
		}

		const { projectId, content, source } = req.body as {
			projectId?: string;
			content?: string;
			source?: { kind: 'discord'; userId?: string; channelId?: string };
		};

		if (!projectId) return res.status(400).json({ error: 'projectId required' });
		if (!content) return res.status(400).json({ error: 'content required' });
		if (!source) return res.status(400).json({ error: 'source required' });

		const result = deps.agentchatBridge.mirrorInbound({
			projectId,
			content,
			source,
		});

		return res.json(result);
	});

	// Mirror outbound agent message to agentchat (for e2e testing)
	router.post('/mirror-outbound', (req, res) => {
		if (!deps.agentchatBridge) {
			return res.status(500).json({ error: 'agentchatBridge not configured' });
		}

		const { projectId, content, runId, agentId, sessionId } = req.body as {
			projectId?: string;
			content?: string;
			runId?: string;
			agentId?: string;
			sessionId?: string;
		};

		if (!projectId) return res.status(400).json({ error: 'projectId required' });
		if (!content) return res.status(400).json({ error: 'content required' });
		if (!runId) return res.status(400).json({ error: 'runId required' });
		if (!agentId) return res.status(400).json({ error: 'agentId required' });

		const result = deps.agentchatBridge.mirrorOutbound({
			projectId,
			content,
			runId,
			agentId,
			sessionId,
		});

		return res.json(result);
	});

	// Create a test agent for e2e testing (bypasses roster sync)
	router.post('/create-test-agent', (req, res) => {
		if (!deps.agentchatBridge) {
			return res.status(500).json({ error: 'agentchatBridge not configured' });
		}

		const { projectId, agentId, persona, active } = req.body as {
			projectId?: string;
			agentId?: string;
			persona?: string;
			active?: boolean;
		};

		if (!projectId) return res.status(400).json({ error: 'projectId required' });
		if (!agentId) return res.status(400).json({ error: 'agentId required' });

		// Use the bridge's internal agent creation (normally done via roster sync)
		// This is a debug-only shortcut for testing
		const channel = `project:${projectId}`;
		// biome-ignore lint/suspicious/noExplicitAny: debug-only endpoint accessing internal repo
		const agent = (deps.agentchatBridge as any).agentchatRepo.upsertAgent({
			id: agentId,
			channel,
			transport: 'control-plane-session',
			target: `${projectId}/${agentId}`,
			active: active !== false,
			guardPrefix: '# [agentchat] ',
			enterPolicy: 'never',
			metadata: {
				projectId,
				persona: persona ?? agentId,
			},
		});

		return res.json({ agent });
	});

	return router;
}
