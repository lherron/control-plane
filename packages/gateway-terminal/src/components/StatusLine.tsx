import { Box, Text } from 'ink';
import type React from 'react';

export interface StatusLineProps {
	hints: string[];
	error?: string;
	focusArea?: 'output' | 'input' | 'actions';
}

export function StatusLine({ hints, error }: StatusLineProps): React.ReactElement {
	// Error state - red text, no box
	if (error) {
		return (
			<Box paddingX={1}>
				<Text color="red">✗ {error}</Text>
			</Box>
		);
	}

	// Minimal status - just keyboard hints
	return (
		<Box paddingX={1} justifyContent="flex-end">
			<Text dimColor>
				{hints.filter((h) => h.includes('Ctrl') || h.includes('Tab')).join('  ')}
			</Text>
		</Box>
	);
}
