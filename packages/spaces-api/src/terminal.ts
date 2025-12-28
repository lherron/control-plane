import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { resolve } from 'node:path';
import { assertWithinRoots } from './paths.js';

type PtySpawn = (file: string, args: string[], options: {
	name: string;
	cols: number;
	rows: number;
	cwd: string;
	env: Record<string, string>;
}) => {
	onData: (cb: (data: string) => void) => void;
	onExit: (cb: (event: { exitCode: number; signal?: number }) => void) => void;
	write: (data: string) => void;
	resize: (cols: number, rows: number) => void;
	kill: () => void;
};

interface TerminalSession {
	id: string;
	pty: ReturnType<PtySpawn>;
	createdAt: number;
}

export class TerminalManager {
	private sessions = new Map<string, TerminalSession>();

	constructor(private readonly roots: string[]) {}

	async startSession(options: {
		command: string;
		args?: string[];
		cwd: string;
		env?: Record<string, string>;
		cols?: number;
		rows?: number;
	}): Promise<{ id: string }> {
		const cwd = resolve(options.cwd);
		assertWithinRoots(cwd, this.roots);

		const ptyModule = await import('node-pty');
		const spawn = (ptyModule as unknown as { spawn: PtySpawn }).spawn;
		const id = randomUUID();

		const ptyProcess = spawn(options.command, options.args ?? [], {
			name: 'xterm-color',
			cols: options.cols ?? 120,
			rows: options.rows ?? 32,
			cwd,
			env: {
				...process.env,
				...(options.env ?? {}),
			} as Record<string, string>,
		});

		this.sessions.set(id, { id, pty: ptyProcess, createdAt: Date.now() });

		ptyProcess.onExit(() => {
			this.sessions.delete(id);
		});

		return { id };
	}

	hasSession(id: string): boolean {
		return this.sessions.has(id);
	}

	attach(server: Server): void {
		const wss = new WebSocketServer({ server, path: '/api/terminal/ws' });

		wss.on('connection', (ws, req) => {
			const sessionId = this.getSessionId(req);
			const session = sessionId ? this.sessions.get(sessionId) : undefined;
			if (!session) {
				ws.close(1008, 'Invalid session');
				return;
			}

			session.pty.onData((data) => {
				this.safeSend(ws, JSON.stringify({ type: 'output', data }));
			});

			session.pty.onExit((event) => {
				this.safeSend(ws, JSON.stringify({ type: 'exit', code: event.exitCode, signal: event.signal }));
				ws.close();
			});

			ws.on('message', (raw) => {
				try {
					const message = JSON.parse(raw.toString());
					if (message.type === 'input' && typeof message.data === 'string') {
						session.pty.write(message.data);
					}
					if (message.type === 'resize') {
						const cols = Number(message.cols ?? 120);
						const rows = Number(message.rows ?? 32);
						session.pty.resize(cols, rows);
					}
				} catch {
					// ignore malformed messages
				}
			});

			ws.on('close', () => {
				// noop - session continues unless process exits
			});
		});

		wss.on('error', () => {
			// noop
		});
	}

	private safeSend(ws: WebSocket, data: string): void {
		if (ws.readyState === ws.OPEN) {
			ws.send(data);
		}
	}

	private getSessionId(req: IncomingMessage): string | null {
		const url = new URL(req.url ?? '', 'http://localhost');
		return url.searchParams.get('sessionId');
	}
}

export function isTerminalWebSocketUpgrade(request: IncomingMessage): boolean {
	return request.url?.startsWith('/api/terminal/ws') ?? false;
}

export type TerminalWebSocket = WebSocket;
export type TerminalWebSocketStream = Duplex;
