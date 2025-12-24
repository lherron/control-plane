import type { RenderBlock } from '@lherron/shared';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import React from 'react';

export interface BlockRendererProps {
	block: RenderBlock;
	expandToolOutputs?: boolean;
}

function stableKey(base: string, counts: Map<string, number>): string {
	const seen = counts.get(base) ?? 0;
	counts.set(base, seen + 1);
	return seen === 0 ? base : `${base}#${seen}`;
}

// Simple syntax highlighting for code blocks
function highlightCode(code: string, lang?: string): React.ReactElement[] {
	const lines = code.split('\n');
	const lineKeyCounts = new Map<string, number>();

	return lines.map((line) => {
		const tokens: React.ReactElement[] = [];
		let remaining = line;
		let key = 0;

		while (remaining.length > 0) {
			// Comments (# or //)
			const commentMatch = remaining.match(/^(#.*|\/\/.*)$/);
			if (commentMatch) {
				tokens.push(
					<Text key={key++} color="gray">
						{commentMatch[0]}
					</Text>,
				);
				remaining = '';
				continue;
			}

			// Strings
			const stringMatch = remaining.match(/^("[^"]*"|'[^']*')/);
			if (stringMatch) {
				tokens.push(
					<Text key={key++} color="green">
						{stringMatch[0]}
					</Text>,
				);
				remaining = remaining.slice(stringMatch[0].length);
				continue;
			}

			// Keywords
			const keywordMatch = remaining.match(
				/^(const|let|var|function|return|if|else|for|while|import|export|from|class|extends|new|this|async|await|try|catch|throw|typeof|instanceof|in|of|true|false|null|undefined|npm|node|npx|git|cd|mkdir|rm|cp|mv|echo|cat|grep|curl|sudo)\b/,
			);
			if (keywordMatch) {
				tokens.push(
					<Text key={key++} color="magenta">
						{keywordMatch[0]}
					</Text>,
				);
				remaining = remaining.slice(keywordMatch[0].length);
				continue;
			}

			// Numbers
			const numMatch = remaining.match(/^(\d+\.?\d*)/);
			if (numMatch) {
				tokens.push(
					<Text key={key++} color="yellow">
						{numMatch[0]}
					</Text>,
				);
				remaining = remaining.slice(numMatch[0].length);
				continue;
			}

			// Environment variables
			const envMatch = remaining.match(/^(\$\w+|\w+(?==))/);
			if (envMatch) {
				tokens.push(
					<Text key={key++} color="cyan">
						{envMatch[0]}
					</Text>,
				);
				remaining = remaining.slice(envMatch[0].length);
				continue;
			}

			// Flags
			const flagMatch = remaining.match(/^(--?\w[\w-]*)/);
			if (flagMatch) {
				tokens.push(
					<Text key={key++} color="blue">
						{flagMatch[0]}
					</Text>,
				);
				remaining = remaining.slice(flagMatch[0].length);
				continue;
			}

			// Default
			tokens.push(<Text key={key++}>{remaining[0]}</Text>);
			remaining = remaining.slice(1);
		}

		const lineKey = stableKey(`code-line:${line}`, lineKeyCounts);
		return <Box key={lineKey}>{tokens.length > 0 ? tokens : <Text> </Text>}</Box>;
	});
}

// Check if a line is part of a table
function isTableLine(line: string): boolean {
	const trimmed = line.trim();
	return trimmed.startsWith('|') && trimmed.endsWith('|');
}

// Strip inline markdown syntax, returning plain text
function stripInlineMarkdown(text: string): string {
	return text
		.replace(/\*\*([^*]+)\*\*/g, '$1') // bold
		.replace(/\*([^*]+)\*/g, '$1') // italic
		.replace(/`([^`]+)`/g, '$1'); // inline code
}

// Parse markdown content, extracting fenced code blocks
function parseMarkdownWithCodeBlocks(
	md: string,
): Array<{ type: 'text' | 'code'; content: string; lang?: string }> {
	const parts: Array<{ type: 'text' | 'code'; content: string; lang?: string }> = [];
	const codeBlockRegex = /```(\w*)\n([\s\S]*?)```/g;

	let lastIndex = 0;
	let match: RegExpExecArray | null;

	while (true) {
		match = codeBlockRegex.exec(md);
		if (!match) break;
		// Add text before this code block
		if (match.index > lastIndex) {
			const text = md.slice(lastIndex, match.index).trim();
			if (text) {
				parts.push({ type: 'text', content: text });
			}
		}

		// Add the code block
		parts.push({
			type: 'code',
			content: match[2].trim(),
			lang: match[1] || undefined,
		});

		lastIndex = match.index + match[0].length;
	}

	// Add remaining text
	if (lastIndex < md.length) {
		const text = md.slice(lastIndex).trim();
		if (text) {
			parts.push({ type: 'text', content: text });
		}
	}

	return parts;
}

// Parse inline markdown (bold, italic, inline code) - returns a single Text element
function formatInlineMarkdown(text: string): React.ReactElement {
	const elements: React.ReactNode[] = [];
	const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
	let lastIndex = 0;
	let match: RegExpExecArray | null;
	let key = 0;

	while (true) {
		match = regex.exec(text);
		if (!match) break;
		if (match.index > lastIndex) {
			elements.push(text.slice(lastIndex, match.index));
		}

		const token = match[0];
		if (token.startsWith('**') && token.endsWith('**')) {
			elements.push(
				<Text key={key++} bold>
					{token.slice(2, -2)}
				</Text>,
			);
		} else if (token.startsWith('*') && token.endsWith('*')) {
			elements.push(
				<Text key={key++} italic>
					{token.slice(1, -1)}
				</Text>,
			);
		} else if (token.startsWith('`') && token.endsWith('`')) {
			elements.push(
				<Text key={key++} color="yellow">
					{token.slice(1, -1)}
				</Text>,
			);
		}

		lastIndex = match.index + token.length;
	}

	if (lastIndex < text.length) {
		elements.push(text.slice(lastIndex));
	}

	if (elements.length === 0) {
		return <Text>{text}</Text>;
	}

	return <Text>{elements}</Text>;
}

// Parse a table row into cells (trimmed)
function parseTableCells(line: string): string[] {
	const trimmed = line.trim();
	// Remove leading/trailing pipe, then split by |
	return trimmed.slice(1, -1).split('|');
}

// Check if a line is a table separator (e.g., |---|---|)
function isTableSeparator(line: string): boolean {
	const trimmed = line.trim();
	return /^\|[-:| ]+\|$/.test(trimmed);
}

// Render a complete table with proper column alignment
function renderTable(lines: string[], startKey: number): React.ReactElement[] {
	// First pass: parse all rows and calculate max visual width per column
	const parsedRows: Array<{ cells: string[]; isSeparator: boolean; originalLine: string }> = [];
	const columnWidths: number[] = [];
	const rowKeyCounts = new Map<string, number>();
	const tablePrefix = `table:${startKey}`;

	for (const line of lines) {
		if (isTableSeparator(line)) {
			parsedRows.push({ cells: [], isSeparator: true, originalLine: line });
		} else {
			const cells = parseTableCells(line);
			parsedRows.push({ cells, isSeparator: false, originalLine: line });

			// Update column widths based on visual width (after stripping markdown)
			for (const [colIdx, cell] of cells.entries()) {
				const visualWidth = stripInlineMarkdown(cell.trim()).length;
				if (!columnWidths[colIdx] || visualWidth > columnWidths[colIdx]) {
					columnWidths[colIdx] = visualWidth;
				}
			}
		}
	}

	// Second pass: render rows with proper padding
	const elements: React.ReactElement[] = [];

	for (const row of parsedRows) {
		const rowBase = `${tablePrefix}:${row.isSeparator ? 'sep' : 'row'}:${row.originalLine}`;
		const rowKey = stableKey(rowBase, rowKeyCounts);

		if (row.isSeparator) {
			// Render separator with correct widths
			const sepParts = columnWidths.map((w) => '-'.repeat(w + 2));
			elements.push(
				<Text key={rowKey} dimColor>
					|{sepParts.join('|')}|
				</Text>,
			);
		} else {
			// Render data row with padded cells
			const cellKeyCounts = new Map<string, number>();
			elements.push(
				<Box key={rowKey}>
					<Text>|</Text>
					{row.cells.map((cell, colIdx) => {
						const trimmedCell = cell.trim();
						const visualWidth = stripInlineMarkdown(trimmedCell).length;
						const targetWidth = columnWidths[colIdx] || visualWidth;
						const paddingNeeded = Math.max(0, targetWidth - visualWidth);
						const cellKey = stableKey(`${rowBase}:cell:${trimmedCell}`, cellKeyCounts);

						return (
							<React.Fragment key={cellKey}>
								<Text> </Text>
								{formatInlineMarkdown(trimmedCell)}
								<Text>{' '.repeat(paddingNeeded + 1)}</Text>
								<Text>|</Text>
							</React.Fragment>
						);
					})}
				</Box>,
			);
		}
	}

	return elements;
}

// Render a single markdown line (non-table)
function renderMarkdownLine(line: string, key: number): React.ReactElement {
	const trimmed = line.trim();

	// Empty lines - preserve as spacing
	if (trimmed === '') {
		return <Box key={key} height={1} />;
	}

	// Headers
	if (trimmed.startsWith('### ')) {
		return (
			<Text key={key} color="cyan">
				{trimmed.slice(4)}
			</Text>
		);
	}
	if (trimmed.startsWith('## ')) {
		return (
			<Text key={key} bold>
				{trimmed.slice(3)}
			</Text>
		);
	}
	if (trimmed.startsWith('# ')) {
		return (
			<Text key={key} bold underline>
				{trimmed.slice(2)}
			</Text>
		);
	}

	// Bullet points
	if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
		return (
			<Box key={key}>
				<Text dimColor> • </Text>
				{formatInlineMarkdown(trimmed.slice(2))}
			</Box>
		);
	}

	// Numbered lists
	const numberedMatch = trimmed.match(/^(\d+)\.\s+(.+)/);
	if (numberedMatch) {
		return (
			<Box key={key}>
				<Text dimColor> {numberedMatch[1]}. </Text>
				{formatInlineMarkdown(numberedMatch[2])}
			</Box>
		);
	}

	// Blockquotes
	if (trimmed.startsWith('> ')) {
		return (
			<Box key={key}>
				<Text dimColor> │ </Text>
				<Text italic dimColor wrap="wrap">
					{trimmed.slice(2)}
				</Text>
			</Box>
		);
	}

	// Regular text
	return <Box key={key}>{formatInlineMarkdown(line)}</Box>;
}

// Render plain markdown text (no code blocks)
function renderMarkdownText(text: string): React.ReactElement {
	const lines = text.split('\n');
	const elements: React.ReactElement[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];

		// Check if this starts a table block
		if (isTableLine(line)) {
			// Collect consecutive table lines
			const tableLines: string[] = [];
			while (i < lines.length && isTableLine(lines[i])) {
				tableLines.push(lines[i]);
				i++;
			}
			// Render the entire table with proper alignment
			const tableElements = renderTable(tableLines, elements.length);
			elements.push(...tableElements);
		} else {
			// Render regular line
			elements.push(renderMarkdownLine(line, elements.length));
			i++;
		}
	}

	return <Box flexDirection="column">{elements}</Box>;
}

// Markdown Block - parses fenced code blocks, renders markdown formatting
function MarkdownBlock({ md }: { md: string }): React.ReactElement {
	const parts = parseMarkdownWithCodeBlocks(md);
	const partKeyCounts = new Map<string, number>();

	// If no code blocks found, just render as text
	if (parts.length === 0) {
		return renderMarkdownText(md);
	}

	return (
		<Box flexDirection="column">
			{parts.map((part) => {
				const partKey = stableKey(
					`md-part:${part.type}:${part.lang ?? ''}:${part.content}`,
					partKeyCounts,
				);
				return (
					<Box key={partKey} marginBottom={1} flexDirection="column">
						{part.type === 'code' ? (
							<CodeBlock code={part.content} lang={part.lang} />
						) : (
							renderMarkdownText(part.content)
						)}
					</Box>
				);
			})}
		</Box>
	);
}

// Code Block - with syntax highlighting
function CodeBlock({ code, lang }: { code: string; lang?: string }): React.ReactElement {
	return (
		<Box flexDirection="column" marginLeft={2}>
			{lang && (
				<Text dimColor italic>
					{lang}
				</Text>
			)}
			<Box flexDirection="column">{highlightCode(code, lang)}</Box>
		</Box>
	);
}

// KV Block
function KvBlock({ items }: { items: Array<{ k: string; v: string }> }): React.ReactElement {
	const maxKeyLen = Math.max(...items.map((item) => item.k.length), 8);
	const itemKeyCounts = new Map<string, number>();

	return (
		<Box flexDirection="column">
			{items.map((item) => {
				const itemKey = stableKey(`kv:${item.k}`, itemKeyCounts);
				return (
					<Box key={itemKey}>
						<Text color="cyan">{item.k.padEnd(maxKeyLen)}</Text>
						<Text dimColor> </Text>
						<Text wrap="truncate-end">{item.v}</Text>
					</Box>
				);
			})}
		</Box>
	);
}

// Progress List
function ProgressListBlock({
	items,
}: {
	items: Array<{ id: string; text: string; state: 'running' | 'done' | 'fail' }>;
}): React.ReactElement {
	return (
		<Box flexDirection="column">
			{items.map((item) => {
				let icon: React.ReactElement;
				let textColor: string;

				switch (item.state) {
					case 'running':
						icon = (
							<Text color="cyan">
								<Spinner type="dots" />
							</Text>
						);
						textColor = 'white';
						break;
					case 'done':
						icon = <Text color="green">✓</Text>;
						textColor = 'gray';
						break;
					case 'fail':
						icon = <Text color="red">✗</Text>;
						textColor = 'red';
						break;
				}

				return (
					<Box key={item.id}>
						{icon}
						<Text> </Text>
						<Text color={textColor} dimColor={item.state === 'done'}>
							{item.text}
						</Text>
					</Box>
				);
			})}
		</Box>
	);
}

// Tool Block - displays tool invocation with output and approval status
function ToolBlock({
	toolName,
	summary,
	output,
	approved,
	approvalSource,
	expanded,
}: {
	toolName: string;
	summary: string;
	output?: string;
	approved?: boolean;
	approvalSource?: string;
	expanded?: boolean;
}): React.ReactElement {
	// Determine icon based on approval status
	const icon =
		approved === false ? (
			<Text color="red">✗</Text>
		) : approved === true ? (
			<Text color="green">✓</Text>
		) : (
			<Text color="yellow">●</Text>
		);

	// Display name: Edit -> Update
	const displayName = toolName === 'Edit' ? 'Update' : toolName;

	// Truncate summary for display (keep first 60 chars)
	const truncatedSummary = summary.length > 60 ? `${summary.slice(0, 60)}...` : summary;

	// Split output into lines for tree-style rendering
	const outputLines = output?.split('\n') ?? [];
	const maxOutputLines = expanded ? outputLines.length : 15;
	const hasMoreLines = !expanded && outputLines.length > maxOutputLines;
	const displayLines = expanded ? outputLines : outputLines.slice(0, maxOutputLines);
	const lineKeyCounts = new Map<string, number>();

	// Check if this is a diff-style output (Edit tool)
	const isDiff = toolName === 'Edit';

	return (
		<Box flexDirection="column">
			{/* Tool header: ✓ Bash(command...) */}
			<Box>
				{icon}
				<Text> </Text>
				<Text bold color="cyan">
					{displayName}
				</Text>
				<Text dimColor>(</Text>
				<Text>{truncatedSummary}</Text>
				<Text dimColor>)</Text>
			</Box>

			{/* Tool output with tree characters - rendered verbatim */}
			{displayLines.map((line, i) => {
				const isLast = i === displayLines.length - 1 && !hasMoreLines && !approvalSource;
				const treeChar = isLast ? '└' : '├';
				const lineKey = stableKey(`tool-line:${line}`, lineKeyCounts);

				// For diff output, parse lineNum|type|content format
				let lineContent: React.ReactElement;
				if (isDiff && line.includes('|')) {
					const parts = line.split('|');
					if (parts.length >= 3) {
						const lineNum = parts[0];
						const changeType = parts[1];
						const content = parts.slice(2).join('|'); // Rejoin in case content has |

						// Pad line number for alignment
						const paddedNum = lineNum.padStart(4, ' ');

						if (changeType === '+') {
							// Added line: muted green background (#2ea043)
							lineContent = (
								<Text>
									<Text dimColor>{paddedNum} </Text>
									<Text backgroundColor="#2e5a3a">
										<Text color="green">+</Text>
										<Text> {content}</Text>
									</Text>
								</Text>
							);
						} else if (changeType === '-') {
							// Removed line: muted red background
							lineContent = (
								<Text>
									<Text dimColor>{paddedNum} </Text>
									<Text backgroundColor="#5a2e2e">
										<Text color="red">-</Text>
										<Text> {content}</Text>
									</Text>
								</Text>
							);
						} else if (changeType === 'c') {
							// Context line: dim, no +/- marker
							lineContent = (
								<Text dimColor>
									{paddedNum} {content}
								</Text>
							);
						} else {
							lineContent = <Text>{line}</Text>;
						}
					} else {
						lineContent = <Text>{line}</Text>;
					}
				} else {
					lineContent = <Text>{line}</Text>;
				}

				return (
					<Box key={lineKey}>
						<Text dimColor>{treeChar} </Text>
						{lineContent}
					</Box>
				);
			})}

			{/* Show truncation indicator or collapse hint */}
			{hasMoreLines && (
				<Box>
					<Text dimColor>{approvalSource ? '├' : '└'} </Text>
					<Text dimColor italic>
						… +{outputLines.length - maxOutputLines} lines (ctrl+o to expand)
					</Text>
				</Box>
			)}

			{/* Approval source */}
			{approvalSource && (
				<Box>
					<Text dimColor>└ </Text>
					<Text dimColor italic>
						Allowed by{' '}
					</Text>
					<Text color="blue">{approvalSource}</Text>
				</Box>
			)}
		</Box>
	);
}

export function BlockRenderer({
	block,
	expandToolOutputs,
}: BlockRendererProps): React.ReactElement {
	switch (block.t) {
		case 'markdown':
			return <MarkdownBlock md={block.md} />;
		case 'code':
			return <CodeBlock code={block.code} lang={block.lang} />;
		case 'image':
			// Terminal can't display images inline, show a placeholder
			return (
				<Text color="gray" italic>
					[Image: {block.mimeType}, {Math.round(block.data.length / 1024)}KB]
				</Text>
			);
		case 'media_ref':
			return (
				<Text color="gray" italic>
					[Media: {block.filename ?? block.mimeType ?? 'unknown'}]
				</Text>
			);
		case 'kv':
			return <KvBlock items={block.items} />;
		case 'progress_list':
			return <ProgressListBlock items={block.items} />;
		case 'tool':
			return (
				<ToolBlock
					toolName={block.toolName}
					summary={block.summary}
					output={block.output}
					approved={block.approved}
					approvalSource={block.approvalSource}
					expanded={expandToolOutputs}
				/>
			);
		default:
			return <Text color="red">Unknown block type</Text>;
	}
}
