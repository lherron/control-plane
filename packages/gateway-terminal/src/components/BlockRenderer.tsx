import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import React from 'react';
import type { RenderBlock } from '@rex/shared';

export interface BlockRendererProps {
	block: RenderBlock;
}

// Simple syntax highlighting for common patterns
function highlightCode(code: string, lang?: string): React.ReactElement[] {
	const lines = code.split('\n');

	return lines.map((line, lineIdx) => {
		// Simple token-based highlighting
		const tokens: React.ReactElement[] = [];
		let remaining = line;
		let key = 0;

		while (remaining.length > 0) {
			// Comments (# or //)
			const commentMatch = remaining.match(/^(#.*|\/\/.*)$/);
			if (commentMatch) {
				tokens.push(<Text key={key++} color="gray">{commentMatch[0]}</Text>);
				remaining = '';
				continue;
			}

			// Strings (double or single quotes)
			const stringMatch = remaining.match(/^("[^"]*"|'[^']*')/);
			if (stringMatch) {
				tokens.push(<Text key={key++} color="green">{stringMatch[0]}</Text>);
				remaining = remaining.slice(stringMatch[0].length);
				continue;
			}

			// Keywords
			const keywordMatch = remaining.match(/^(const|let|var|function|return|if|else|for|while|import|export|from|class|extends|new|this|async|await|try|catch|throw|typeof|instanceof|in|of|true|false|null|undefined|npm|node|npx|git|cd|mkdir|rm|cp|mv|echo|cat|grep|curl|sudo)\b/);
			if (keywordMatch) {
				tokens.push(<Text key={key++} color="magenta">{keywordMatch[0]}</Text>);
				remaining = remaining.slice(keywordMatch[0].length);
				continue;
			}

			// Numbers
			const numMatch = remaining.match(/^(\d+\.?\d*)/);
			if (numMatch) {
				tokens.push(<Text key={key++} color="yellow">{numMatch[0]}</Text>);
				remaining = remaining.slice(numMatch[0].length);
				continue;
			}

			// Environment variables
			const envMatch = remaining.match(/^(\$\w+|\w+(?==))/);
			if (envMatch) {
				tokens.push(<Text key={key++} color="cyan">{envMatch[0]}</Text>);
				remaining = remaining.slice(envMatch[0].length);
				continue;
			}

			// Flags (--something or -x)
			const flagMatch = remaining.match(/^(--?\w[\w-]*)/);
			if (flagMatch) {
				tokens.push(<Text key={key++} color="blue">{flagMatch[0]}</Text>);
				remaining = remaining.slice(flagMatch[0].length);
				continue;
			}

			// Default: take one character
			tokens.push(<Text key={key++}>{remaining[0]}</Text>);
			remaining = remaining.slice(1);
		}

		return (
			<Box key={lineIdx}>
				{tokens.length > 0 ? tokens : <Text> </Text>}
			</Box>
		);
	});
}

// Parse markdown content, extracting fenced code blocks
function parseMarkdownWithCodeBlocks(md: string): Array<{ type: 'text' | 'code'; content: string; lang?: string }> {
	const parts: Array<{ type: 'text' | 'code'; content: string; lang?: string }> = [];
	const codeBlockRegex = /```(\w*)\n([\s\S]*?)```/g;

	let lastIndex = 0;
	let match;

	while ((match = codeBlockRegex.exec(md)) !== null) {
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

// Check if a line is part of a table
function isTableLine(line: string): boolean {
	const trimmed = line.trim();
	return trimmed.startsWith('|') && trimmed.endsWith('|');
}

// Render a single markdown line
function renderMarkdownLine(line: string, key: number): React.ReactElement {
	const trimmed = line.trim();

	// Table lines
	if (isTableLine(line)) {
		const isSeparator = /^\|[-:| ]+\|$/.test(trimmed);
		return <Text key={key} dimColor={isSeparator}>{line}</Text>;
	}

	// Headers
	if (trimmed.startsWith('### ')) {
		return <Text key={key} color="cyan">{trimmed.slice(4)}</Text>;
	}
	if (trimmed.startsWith('## ')) {
		return <Text key={key} bold>{trimmed.slice(3)}</Text>;
	}
	if (trimmed.startsWith('# ')) {
		return <Text key={key} bold underline>{trimmed.slice(2)}</Text>;
	}

	// Bullet points
	if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
		return (
			<Box key={key}>
				<Text dimColor>  • </Text>
				<Text wrap="wrap">{formatInlineText(trimmed.slice(2))}</Text>
			</Box>
		);
	}

	// Numbered lists
	const numberedMatch = trimmed.match(/^(\d+)\.\s+(.+)/);
	if (numberedMatch) {
		return (
			<Box key={key}>
				<Text dimColor>  {numberedMatch[1]}. </Text>
				<Text wrap="wrap">{formatInlineText(numberedMatch[2])}</Text>
			</Box>
		);
	}

	// Blockquotes
	if (trimmed.startsWith('> ')) {
		return (
			<Box key={key}>
				<Text dimColor>  │ </Text>
				<Text italic dimColor wrap="wrap">{trimmed.slice(2)}</Text>
			</Box>
		);
	}

	// Regular text with inline formatting
	return <Box key={key}>{formatInlineMarkdown(line)}</Box>;
}

// Render plain markdown text (no code blocks)
function renderMarkdownText(text: string): React.ReactElement {
	const lines = text.split('\n');

	return (
		<Box flexDirection="column">
			{lines.map((line, i) => renderMarkdownLine(line, i))}
		</Box>
	);
}

// Format inline text (bold, italic, code)
function formatInlineText(text: string): React.ReactElement[] {
	return formatInlineMarkdown(text);
}

// Parse inline markdown
function formatInlineMarkdown(text: string): React.ReactElement[] {
	const elements: React.ReactElement[] = [];
	const regex = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
	let lastIndex = 0;
	let match;
	let key = 0;

	while ((match = regex.exec(text)) !== null) {
		if (match.index > lastIndex) {
			elements.push(<Text key={key++} wrap="wrap">{text.slice(lastIndex, match.index)}</Text>);
		}

		const token = match[0];
		if (token.startsWith('**') && token.endsWith('**')) {
			elements.push(<Text key={key++} bold>{token.slice(2, -2)}</Text>);
		} else if (token.startsWith('*') && token.endsWith('*')) {
			elements.push(<Text key={key++} italic>{token.slice(1, -1)}</Text>);
		} else if (token.startsWith('`') && token.endsWith('`')) {
			elements.push(<Text key={key++} color="yellow">{token.slice(1, -1)}</Text>);
		}

		lastIndex = match.index + token.length;
	}

	if (lastIndex < text.length) {
		elements.push(<Text key={key++} wrap="wrap">{text.slice(lastIndex)}</Text>);
	}

	if (elements.length === 0) {
		return [<Text key={0} wrap="wrap">{text}</Text>];
	}

	return elements;
}

// Markdown Block - parses fenced code blocks
function MarkdownBlock({ md }: { md: string }): React.ReactElement {
	const parts = parseMarkdownWithCodeBlocks(md);

	return (
		<Box flexDirection="column">
			{parts.map((part, i) => (
				<Box key={i} marginBottom={1} flexDirection="column">
					{part.type === 'code' ? (
						<CodeBlock code={part.content} lang={part.lang} />
					) : (
						renderMarkdownText(part.content)
					)}
				</Box>
			))}
		</Box>
	);
}

// Code Block - with syntax highlighting
function CodeBlock({ code, lang }: { code: string; lang?: string }): React.ReactElement {
	return (
		<Box flexDirection="column" marginLeft={2}>
			{lang && <Text dimColor italic>{lang}</Text>}
			<Box flexDirection="column">
				{highlightCode(code, lang)}
			</Box>
		</Box>
	);
}

// KV Block - simple aligned pairs
function KvBlock({ items }: { items: Array<{ k: string; v: string }> }): React.ReactElement {
	const maxKeyLen = Math.max(...items.map((item) => item.k.length), 8);

	return (
		<Box flexDirection="column">
			{items.map((item, i) => (
				<Box key={i}>
					<Text color="cyan">{item.k.padEnd(maxKeyLen)}</Text>
					<Text dimColor>  </Text>
					<Text wrap="truncate-end">{item.v}</Text>
				</Box>
			))}
		</Box>
	);
}

// Progress List - clean status items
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
						icon = <Text color="cyan"><Spinner type="dots" /></Text>;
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

export function BlockRenderer({ block }: BlockRendererProps): React.ReactElement {
	switch (block.t) {
		case 'markdown':
			return <MarkdownBlock md={block.md} />;
		case 'code':
			return <CodeBlock code={block.code} lang={block.lang} />;
		case 'kv':
			return <KvBlock items={block.items} />;
		case 'progress_list':
			return <ProgressListBlock items={block.items} />;
		default:
			return <Text color="red">Unknown block type</Text>;
	}
}
