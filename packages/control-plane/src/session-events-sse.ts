import type { ControlPlaneSessionEvent } from '@lherron/shared';
import type { Request, Response } from 'express';
import type { EventHub } from './event-hub.js';
import type { ISessionRepository } from './repository-interfaces.js';

export interface SessionEventsStreamDeps {
	authToken: string;
	eventHub: EventHub;
	sessionRepo: ISessionRepository;
}

function tokenOk(req: Request, expected: string): boolean {
	const token = req.header('x-cp-token');
	return Boolean(token && token === expected);
}

export function handleSessionEventsStream(
	req: Request,
	res: Response,
	deps: SessionEventsStreamDeps,
): void {
	const token = typeof req.query.token === 'string' ? req.query.token : undefined;
	if (token !== deps.authToken && !tokenOk(req, deps.authToken)) {
		res.status(401).json({ error: 'unauthorized' });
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
