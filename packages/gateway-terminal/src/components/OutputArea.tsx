import { Box, Text, useStdout } from 'ink';
import React from 'react';
import type { RenderBlock, RenderFrame } from '@rex/shared';
import { BlockRenderer } from './BlockRenderer.js';
import { ShimmerText } from './ShimmerText.js';

export interface OutputAreaProps {
	frame: RenderFrame | null;
	scrollOffset: number;
	focusArea: 'output' | 'input' | 'actions';
	totalLines?: number;
	onScrollChange?: (offset: number) => void;
	expandToolOutputs?: boolean;
}

// Minimal empty state - just centered text, no box
function EmptyState(): React.ReactElement {
	return (
		<Box
			flexDirection="column"
			alignItems="center"
			justifyContent="center"
			flexGrow={1}
			padding={2}
		>
			<Text dimColor>Waiting for activity...</Text>
			<Text dimColor>Send a message to start</Text>
		</Box>
	);
}

export function OutputArea({
	frame,
	scrollOffset,
	focusArea,
	totalLines,
	expandToolOutputs,
}: OutputAreaProps): React.ReactElement {
	const { stdout } = useStdout();
	const terminalHeight = stdout?.rows ?? 24;
	const availableHeight = Math.max(terminalHeight - 6, 5);

	if (!frame) {
		return <EmptyState />;
	}

	// Build all content as markdown blocks
	const allBlocks: RenderBlock[] = [];

	// Add title as markdown if present
	if (frame.title) {
		allBlocks.push({ t: 'markdown', md: frame.title });
	}

	// Add status line as markdown if present
	if (frame.statusLine) {
		allBlocks.push({ t: 'markdown', md: `*${frame.statusLine}*` });
	}

	// Add all frame blocks
	allBlocks.push(...frame.blocks);

	return (
		<Box
			flexDirection="column"
			paddingX={1}
			flexGrow={1}
		>
			{/* All content as blocks */}
			<Box flexDirection="column" flexGrow={1}>
				{allBlocks.map((block, i) => (
					<Box key={i} marginBottom={1}>
						<BlockRenderer block={block} expandToolOutputs={expandToolOutputs} />
					</Box>
				))}
				{/* Thinking indicator when in progress */}
				{frame.phase === 'progress' && (
					<Box marginTop={1}>
						<ShimmerText text="Thinking" speed={100} />
					</Box>
				)}
			</Box>

			{/* Scroll hint when scrollable */}
			{totalLines !== undefined && totalLines > availableHeight && focusArea === 'output' && (
				<Box justifyContent="flex-end">
					<Text dimColor>↑↓ scroll</Text>
				</Box>
			)}
		</Box>
	);
}
