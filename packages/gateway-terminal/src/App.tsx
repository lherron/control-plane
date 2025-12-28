import { Box, Text, useApp, useInput, useStdout } from 'ink';
import React, { useState, useCallback, useMemo } from 'react';
import { ActionBar } from './components/ActionBar.js';
import { Header } from './components/Header.js';
import { InputArea } from './components/InputArea.js';
import { OutputArea } from './components/OutputArea.js';
import { StatusLine } from './components/StatusLine.js';
import { useSessionEventsConnection } from './hooks/useSessionEventsConnection.js';

// Thin separator line
function Separator(): React.ReactElement {
	const { stdout } = useStdout();
	const width = stdout?.columns ?? 80;
	return (
		<Box paddingX={1}>
			<Text dimColor>{'─'.repeat(Math.max(width - 2, 10))}</Text>
		</Box>
	);
}

export interface AppProps {
	projectId: string;
	mode: 'watch' | 'attach';
	runId?: string;
	wsUrl: string;
	authToken: string;
	gatewayId?: string;
}

type FocusArea = 'output' | 'input' | 'actions';

export function App({
	projectId,
	mode,
	runId,
	wsUrl,
	authToken,
	gatewayId,
}: AppProps): React.ReactElement {
	const { exit } = useApp();
	const { stdout } = useStdout();
	const termHeight = stdout?.rows ?? 24;

	// Use session events protocol for control plane communication
	const { status, frame, error, subscribed, focusedRunId, sendAction, sendInput } =
		useSessionEventsConnection({
			wsUrl,
			authToken,
			gatewayId,
			projectId,
			mode,
			runId,
		});

	const [focusArea, setFocusArea] = useState<FocusArea>('input');
	const [scrollOffset, setScrollOffset] = useState(0);
	const [expandToolOutputs, setExpandToolOutputs] = useState(false);
	const prevRunIdRef = React.useRef<string | undefined>(undefined);

	// Determine if we should show actions
	const hasActions = frame?.actions && frame.actions.length > 0;
	const showActions = hasActions && status === 'connected';

	// Determine if input should be disabled
	const inputDisabled = status !== 'connected' || frame?.phase === 'permission';
	const inputDisabledReason = useMemo(() => {
		if (status !== 'connected') {
			return status === 'connecting'
				? 'Connecting to control-plane...'
				: 'Disconnected from control-plane';
		}
		if (frame?.phase === 'permission') {
			return 'Respond to permission request first';
		}
		return undefined;
	}, [status, frame?.phase]);

	// Auto-focus actions when permission request arrives
	React.useEffect(() => {
		if (frame?.phase === 'permission' && hasActions) {
			setFocusArea('actions');
		} else if (frame?.phase !== 'permission' && focusArea === 'actions') {
			setFocusArea('input');
		}
	}, [frame?.phase, hasActions, focusArea]);

	// Reset scroll when frame changes
	React.useEffect(() => {
		const nextRunId = frame?.runId;
		if (prevRunIdRef.current !== nextRunId) {
			prevRunIdRef.current = nextRunId;
			setScrollOffset(0);
		}
	}, [frame?.runId]);

	// Handle action selection
	const handleActionSelect = useCallback(
		(actionId: string) => {
			if (frame && focusedRunId) {
				sendAction(actionId);
			}
		},
		[frame, focusedRunId, sendAction],
	);

	// Handle input submission
	const handleInputSubmit = useCallback(
		(content: string, isCommand: boolean, command?: { name: string; args?: string }) => {
			if (isCommand && command) {
				// Send as command
				sendInput(`/rex ${command.name}${command.args ? ` ${command.args}` : ''}`);
			} else {
				// Send as regular message
				sendInput(content);
			}
		},
		[sendInput],
	);

	// Global key bindings - always active for Tab and Ctrl+C
	useInput((input, key) => {
		// Exit on Ctrl+C
		if (input === 'c' && key.ctrl) {
			exit();
			return;
		}

		// Toggle tool output expansion on Ctrl+O
		if (input === 'o' && key.ctrl) {
			setExpandToolOutputs((prev) => !prev);
			return;
		}

		// Tab to cycle focus areas (always works)
		if (key.tab) {
			setFocusArea((current) => {
				if (current === 'output') {
					return showActions ? 'actions' : 'input';
				}
				if (current === 'input') {
					return 'output';
				}
				if (current === 'actions') {
					return 'input';
				}
				return 'input';
			});
			return;
		}
	});

	// Output area key bindings - only when output is focused
	useInput(
		(input, key) => {
			if (key.upArrow) {
				setScrollOffset((s) => Math.max(0, s - 1));
			} else if (key.downArrow) {
				setScrollOffset((s) => s + 1);
			} else if (key.pageUp) {
				setScrollOffset((s) => Math.max(0, s - 10));
			} else if (key.pageDown) {
				setScrollOffset((s) => s + 10);
			} else if (input === 'g') {
				// Home
				setScrollOffset(0);
			} else if (input === 'G') {
				// End - scroll to bottom (handled by total lines)
				setScrollOffset(999);
			}
		},
		{ isActive: focusArea === 'output' },
	);

	// Build hints for status line
	const hints: string[] = [];
	if (subscribed) {
		hints.push('Subscribed');
	} else if (status === 'connected') {
		hints.push('Subscribing...');
	} else {
		hints.push(status);
	}

	if (focusArea === 'output') {
		hints.push('↑/↓ scroll');
	}
	if (showActions) {
		hints.push('Tab: actions');
	} else {
		hints.push('Tab: switch focus');
	}
	hints.push('/quit or Ctrl+C: exit');

	// Calculate total lines for scroll indicator
	const totalLines = frame?.blocks.length ?? 0;

	return (
		<Box flexDirection="column" height="100%">
			{/* Header - minimal: connection dot, project, run, phase */}
			<Header
				projectId={projectId}
				mode={mode}
				runId={focusedRunId ?? undefined}
				phase={frame?.phase}
				status={status}
				subscribed={subscribed}
			/>

			<Separator />

			{/* Output Area - main content, no border */}
			<Box flexGrow={1} flexDirection="column">
				<OutputArea
					frame={frame}
					scrollOffset={scrollOffset}
					focusArea={focusArea}
					totalLines={totalLines}
					expandToolOutputs={expandToolOutputs}
				/>
			</Box>

			<Separator />

			{/* Action Bar (when permission request) */}
			{showActions && frame?.actions && (
				<ActionBar
					actions={frame.actions}
					onActionSelect={handleActionSelect}
					disabled={status !== 'connected'}
					focused={focusArea === 'actions'}
				/>
			)}

			{/* Input Area - Claude Code style */}
			{!showActions && (
				<InputArea
					onSubmit={handleInputSubmit}
					onQuit={exit}
					disabled={inputDisabled}
					disabledReason={inputDisabledReason}
					focused={focusArea === 'input'}
				/>
			)}

			{/* Status Line - minimal hints */}
			<StatusLine hints={hints} error={error ?? undefined} />
		</Box>
	);
}
