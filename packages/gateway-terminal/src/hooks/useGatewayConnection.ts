import { randomUUID } from 'node:crypto';
import { useEffect, useState, useCallback, useRef } from 'react';
import { GatewayWsClient } from '@rex/gateway-core';
import type { ControlPlaneSubscribeAck, Envelope, RenderFrame } from '@rex/shared';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting';

// Reconnection constants
const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30000;
const BACKOFF_MULTIPLIER = 2;

export interface UseGatewayConnectionOptions {
	wsUrl: string;
	authToken: string;
	gatewayId?: string;
	projectId: string;
	mode: 'watch' | 'attach';
	runId?: string;
	streamId?: string;
}

export interface UseGatewayConnectionResult {
	status: ConnectionStatus;
	frame: RenderFrame | null;
	error: string | null;
	subscribed: boolean;
	focusedRunId: string | null;
	sendAction: (actionId: string) => void;
	sendInput: (content: string) => void;
}

export function useGatewayConnection(opts: UseGatewayConnectionOptions): UseGatewayConnectionResult {
	const [status, setStatus] = useState<ConnectionStatus>('connecting');
	const [frame, setFrame] = useState<RenderFrame | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [subscribed, setSubscribed] = useState(false);
	const [focusedRunId, setFocusedRunId] = useState<string | null>(opts.runId ?? null);

	const clientRef = useRef<GatewayWsClient | null>(null);
	const gatewayIdRef = useRef<string>(opts.gatewayId ?? `terminal-${randomUUID().slice(0, 8)}`);
	const backoffRef = useRef<number>(INITIAL_BACKOFF_MS);
	const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mountedRef = useRef<boolean>(true);

	useEffect(() => {
		mountedRef.current = true;
		const gatewayId = gatewayIdRef.current;
		const streamId = opts.streamId ?? 'main';

		const connect = () => {
			if (!mountedRef.current) return;

			const client = new GatewayWsClient({
				url: opts.wsUrl,
				hello: {
					gatewayId,
					kind: 'terminal',
					capabilities: {
						supportsEdits: true,
						supportsButtons: true,
						supportsReactions: false,
						maxMessageChars: 100000,
					},
					authToken: opts.authToken,
				},
			});

			clientRef.current = client;

			client.on('open', () => {
				if (mountedRef.current) {
					setStatus('connecting');
				}
			});

			client.on('cp.hello', () => {
				if (!mountedRef.current) return;
				setStatus('connected');
				setError(null);
				// Reset backoff on successful connection
				backoffRef.current = INITIAL_BACKOFF_MS;
				// Subscribe to the project
				client.send('gateway.subscribe', {
					projectId: opts.projectId,
					mode: opts.mode,
					runId: opts.runId,
					streamId,
					wantSnapshot: true,
				});
			});

			client.on('cp.subscribe.ack', (env: Envelope) => {
				if (!mountedRef.current) return;
				const ack = env.payload as ControlPlaneSubscribeAck;
				setSubscribed(true);
				if (ack.snapshot) {
					setFrame(ack.snapshot);
					setFocusedRunId(ack.snapshot.runId);
				}
				if (ack.runId) {
					setFocusedRunId(ack.runId);
				}
			});

			client.on('cp.render', (env: Envelope) => {
				if (!mountedRef.current) return;
				const payload = env.payload as { frame: RenderFrame; mustAck?: boolean };

				// Don't let progress frames overwrite permission frames - the user needs to respond first
				setFrame((currentFrame) => {
					if (currentFrame?.phase === 'permission' && payload.frame.phase === 'progress') {
						return currentFrame;
					}
					return payload.frame;
				});
				setFocusedRunId(payload.frame.runId);

				// Send ack if required
				if (payload.mustAck) {
					client.send('cp.ack', { ackOf: env.id });
				}
			});

			client.on('close', () => {
				if (!mountedRef.current) return;
				setSubscribed(false);
				scheduleReconnect();
			});

			client.on('error', (err: Error) => {
				if (!mountedRef.current) return;
				setError(err.message);
				scheduleReconnect();
			});

			client.connect().catch((err) => {
				if (!mountedRef.current) return;
				setError(err instanceof Error ? err.message : String(err));
				scheduleReconnect();
			});
		};

		const scheduleReconnect = () => {
			if (!mountedRef.current) return;

			// Close existing client
			if (clientRef.current) {
				clientRef.current.close();
				clientRef.current = null;
			}

			setStatus('reconnecting');
			const delay = backoffRef.current;
			backoffRef.current = Math.min(backoffRef.current * BACKOFF_MULTIPLIER, MAX_BACKOFF_MS);

			// Clear any existing timer
			if (reconnectTimerRef.current) {
				clearTimeout(reconnectTimerRef.current);
			}

			reconnectTimerRef.current = setTimeout(() => {
				if (mountedRef.current) {
					setStatus('connecting');
					connect();
				}
			}, delay);
		};

		// Initial connection
		connect();

		return () => {
			mountedRef.current = false;
			if (reconnectTimerRef.current) {
				clearTimeout(reconnectTimerRef.current);
				reconnectTimerRef.current = null;
			}
			if (clientRef.current) {
				clientRef.current.close();
				clientRef.current = null;
			}
		};
	}, [opts.wsUrl, opts.authToken, opts.projectId, opts.mode, opts.runId, opts.gatewayId, opts.streamId]);

	const sendAction = useCallback(
		(actionId: string) => {
			const client = clientRef.current;
			if (!client || !frame || !focusedRunId) return;

			client.send('gateway.action', {
				gatewayId: gatewayIdRef.current,
				projectId: opts.projectId,
				runId: focusedRunId,
				ui: { gatewayId: gatewayIdRef.current, kind: 'stream', id: opts.streamId ?? 'main' },
				actionId,
				at: Date.now(),
			});

			// Optimistically clear actions to dismiss the dialog immediately
			setFrame((currentFrame) => {
				if (!currentFrame) return currentFrame;
				return { ...currentFrame, actions: [], phase: 'progress' };
			});
		},
		[frame, focusedRunId, opts.projectId, opts.streamId],
	);

	const sendInput = useCallback(
		(content: string) => {
			const client = clientRef.current;
			if (!client) return;

			// Parse /rex commands
			const trimmed = content.trim();
			let inputKind: 'message' | 'command' = 'message';
			let command: { name: string; args?: string } | undefined;

			if (trimmed.startsWith('/rex ') || trimmed === '/rex') {
				inputKind = 'command';
				const rest = trimmed.slice(5).trim();
				const parts = rest.split(/\s+/);
				command = {
					name: parts[0] ?? '',
					args: parts.slice(1).join(' ') || undefined,
				};
			}

			client.send('gateway.input', {
				input: {
					gatewayId: gatewayIdRef.current,
					conversation: { kind: 'terminal' },
					projectId: opts.projectId,
					ui: { gatewayId: gatewayIdRef.current, kind: 'stream', id: opts.streamId ?? 'main' },
					content,
					receivedAt: Date.now(),
					inputKind,
					command,
				},
			});
		},
		[opts.projectId, opts.streamId],
	);

	return { status, frame, error, subscribed, focusedRunId, sendAction, sendInput };
}
