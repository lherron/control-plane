import type { RenderBlock, RenderFrame } from '@lherron/shared';
import { Box, Text, useStdout } from 'ink';
import type React from 'react';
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

function stableKey(base: string, counts: Map<string, number>): string {
	const seen = counts.get(base) ?? 0;
	counts.set(base, seen + 1);
	return seen === 0 ? base : `${base}#${seen}`;
}

function previewKey(text: string, limit: number): string {
	return text.length <= limit ? text : `${text.slice(0, limit)}…${text.length}`;
}

function blockKeyBase(block: RenderBlock): string {
	switch (block.t) {
		case 'markdown':
			return `md:${previewKey(block.md, 160)}:${block.md.length}`;
		case 'code':
			return `code:${block.lang ?? ''}:${previewKey(block.code, 160)}:${block.code.length}`;
		case 'image':
			return `image:${block.mimeType}:${block.data.length}`;
		case 'media_ref':
			return `media:${block.url}:${block.mimeType ?? ''}:${block.filename ?? ''}`;
		case 'kv':
			return `kv:${block.items.map((item) => `${item.k}=${previewKey(item.v, 80)}`).join('|')}`;
		case 'progress_list':
			return `progress:${block.items.map((item) => `${item.id}:${item.state}:${previewKey(item.text, 80)}`).join('|')}`;
		case 'tool':
			return `tool:${block.toolName}:${previewKey(block.summary, 160)}:${block.approved ?? 'u'}:${block.approvalSource ?? ''}:${block.output ? block.output.length : 0}`;
	}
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

	const keyCounts = new Map<string, number>();
	const blocksWithKeys = allBlocks.map((block) => ({
		block,
		key: stableKey(blockKeyBase(block), keyCounts),
	}));

	return (
		<Box flexDirection="column" paddingX={1} flexGrow={1}>
			{/* All content as blocks */}
			<Box flexDirection="column" flexGrow={1}>
				{blocksWithKeys.map(({ block, key }) => (
					<Box key={key} marginBottom={1}>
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
