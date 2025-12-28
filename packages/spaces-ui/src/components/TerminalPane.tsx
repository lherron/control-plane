import { useEffect, useRef } from 'react';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { WebLinksAddon } from 'xterm-addon-web-links';
import { terminalWebSocketUrl } from '@/lib/api-client';
import 'xterm/css/xterm.css';

export function TerminalPane({ sessionId }: { sessionId: string }) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const terminalRef = useRef<Terminal | null>(null);
	const fitRef = useRef<FitAddon | null>(null);
	const socketRef = useRef<WebSocket | null>(null);

	useEffect(() => {
		if (!containerRef.current) return;
		const terminal = new Terminal({
			fontFamily: 'JetBrains Mono, ui-monospace, monospace',
			fontSize: 12,
			theme: {
				background: '#0f1116',
				foreground: '#e6e2d8',
			},
		});
		const fitAddon = new FitAddon();
		terminal.loadAddon(fitAddon);
		terminal.loadAddon(new WebLinksAddon());
		terminal.open(containerRef.current);
		fitAddon.fit();
		terminalRef.current = terminal;
		fitRef.current = fitAddon;

		const socket = new WebSocket(terminalWebSocketUrl(sessionId));
		socketRef.current = socket;

		socket.addEventListener('open', () => {
			terminal.writeln('\u001b[1mConnected to spaces API terminal\u001b[0m');
		});

		socket.addEventListener('message', (event) => {
			try {
				const message = JSON.parse(event.data as string);
				if (message.type === 'output') {
					terminal.write(message.data);
				}
				if (message.type === 'exit') {
					terminal.writeln(`\r\n[process exited ${message.code}]`);
				}
			} catch {
				terminal.write(event.data as string);
			}
		});

		terminal.onData((data) => {
			socket.send(JSON.stringify({ type: 'input', data }));
		});

		const handleResize = () => {
			fitAddon.fit();
			socket.send(
				JSON.stringify({
					type: 'resize',
					cols: terminal.cols,
					rows: terminal.rows,
				})
			);
		};

		const resizeObserver = new ResizeObserver(handleResize);
		resizeObserver.observe(containerRef.current);

		return () => {
			resizeObserver.disconnect();
			socket.close();
			terminal.dispose();
		};
	}, [sessionId]);

	return <div ref={containerRef} className="h-full w-full rounded-lg border border-border bg-black/80" />;
}
