import { existsSync, readFileSync } from 'node:fs';
import type { ControlPlaneSessionEvent, ReplayEntry, SessionId } from '@lherron/shared';
import type { Request, Response } from 'express';
import type { EventHub } from './event-hub.js';
import { authorizeRequest } from './middleware/auth.js';
import type { ISessionOutputsRepository, ISessionRepository } from './repository-interfaces.js';

export interface SessionEventsStreamDeps {
	authToken: string;
	eventHub: EventHub;
	sessionRepo: ISessionRepository;
	sessionOutputsRepo?: ISessionOutputsRepository;
}

/**
 * Read session events from disk using session_outputs lookup and convert to ReplayEntry format.
 */
function readReplayFromOutput(
	sessionOutputsRepo: ISessionOutputsRepository | undefined,
	sessionId: SessionId,
): ReplayEntry[] {
	if (!sessionOutputsRepo) return [];

	const output = sessionOutputsRepo.getOutputByKind(sessionId, 'session_log');
	if (!output?.resolvedPath) return [];

	if (!existsSync(output.resolvedPath)) return [];

	try {
		const content = readFileSync(output.resolvedPath, 'utf-8');
		return content
			.split('\n')
			.filter(Boolean)
			.map((line) => {
				const parsed = JSON.parse(line);
				return {
					seq: parsed.seq ?? 0,
					runId: parsed.runId ?? '',
					event: {
						kind: parsed.kind,
						ts: parsed.ts,
						...parsed.data,
					},
				};
			});
	} catch {
		return [];
	}
}

export function handleSessionEventsStream(
	req: Request,
	res: Response,
	deps: SessionEventsStreamDeps,
): void {
	if (!authorizeRequest(req, res, deps.authToken, { allowQueryToken: true })) {
		return;
	}

	const sessionId = Array.isArray(req.params.sessionId)
		? req.params.sessionId[0]
		: req.params.sessionId;
	if (!sessionId) {
		res.status(404).json({ error: 'session not found' });
		return;
	}

	const session = deps.sessionRepo.getSession(sessionId);
	if (!session) {
		res.status(404).json({ error: 'session not found' });
		return;
	}

	res.setHeader('Content-Type', 'text/event-stream');
	res.setHeader('Cache-Control', 'no-cache');
	res.setHeader('Connection', 'keep-alive');
	res.setHeader('X-Accel-Buffering', 'no');
	res.flushHeaders();

	const projectId = session.projectId;
	const streamId = sessionId;
	const modeParam = typeof req.query.mode === 'string' ? req.query.mode : undefined;
	const mode: 'watch' | 'attach' = modeParam === 'attach' ? 'attach' : 'watch';
	const runId = typeof req.query.runId === 'string' ? req.query.runId : undefined;

	const pending: ControlPlaneSessionEvent[] = [];
	let ackSent = false;

	const { subscriptionId, ack } = deps.eventHub.subscribeExternal(
		{
			projectId,
			mode,
			runId,
			streamId,
			wantSnapshot: true,
		},
		(payload) => {
			if (!ackSent) {
				pending.push(payload);
				return;
			}
			res.write(`data: ${JSON.stringify(payload)}\n\n`);
		},
	);

	// Augment snapshot with disk events if memory cache is empty
	if (ack.snapshot && (!ack.snapshot.replay || ack.snapshot.replay.length === 0)) {
		const diskReplay = readReplayFromOutput(deps.sessionOutputsRepo, sessionId as SessionId);
		if (diskReplay.length > 0) {
			ack.snapshot.replay = diskReplay;
			ack.snapshot.seq = Math.max(ack.snapshot.seq, ...diskReplay.map((r) => r.seq));
			ack.snapshot.replayInfo = {
				truncated: false,
				oldestSeq: diskReplay[0]?.seq,
			};
		}
	}

	res.write(`event: ack\ndata: ${JSON.stringify(ack)}\n\n`);
	ackSent = true;
	for (const payload of pending) {
		res.write(`data: ${JSON.stringify(payload)}\n\n`);
	}

	const keepaliveInterval = setInterval(() => {
		res.write(': keepalive\n\n');
	}, 30000);

	req.on('close', () => {
		clearInterval(keepaliveInterval);
		deps.eventHub.unsubscribe(subscriptionId, projectId);
	});
}
