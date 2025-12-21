import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import type React from 'react';
import type { ConnectionStatus } from '../hooks/useSessionEventsConnection.js';

export interface HeaderProps {
	projectId: string;
	mode: 'watch' | 'attach';
	runId?: string;
	phase?: string;
	status: ConnectionStatus;
	subscribed: boolean;
	updatedAt?: number;
}

// Minimal phase indicator
function PhaseIndicator({ phase }: { phase: string }): React.ReactElement {
	const config: Record<string, { icon: string; color: string }> = {
		queued: { icon: '○', color: 'gray' },
		progress: { icon: '●', color: 'cyan' },
		permission: { icon: '!', color: 'yellow' },
		final: { icon: '✓', color: 'green' },
		error: { icon: '✗', color: 'red' },
	};

	const { icon, color } = config[phase] ?? { icon: '?', color: 'gray' };

	return (
		<Text color={color}>
			{icon} {phase}
		</Text>
	);
}

// Connection dot
function ConnectionDot({ status }: { status: ConnectionStatus }): React.ReactElement {
	switch (status) {
		case 'connected':
			return <Text color="green">●</Text>;
		case 'connecting':
		case 'reconnecting':
			return (
				<Text color="yellow">
					<Spinner type="dots" />
				</Text>
			);
		case 'disconnected':
		default:
			return <Text color="red">○</Text>;
	}
}

export function Header({ projectId, runId, phase, status }: HeaderProps): React.ReactElement {
	return (
		<Box paddingX={1} paddingY={0}>
			<Box flexGrow={1}>
				{/* Connection + Project */}
				<ConnectionDot status={status} />
				<Text> </Text>
				<Text bold>{projectId}</Text>

				{/* Run ID if present */}
				{runId && (
					<>
						<Text dimColor> / </Text>
						<Text dimColor>{runId.slice(0, 8)}</Text>
					</>
				)}

				{/* Phase if present */}
				{phase && (
					<>
						<Text dimColor> </Text>
						<PhaseIndicator phase={phase} />
					</>
				)}
			</Box>
		</Box>
	);
}
