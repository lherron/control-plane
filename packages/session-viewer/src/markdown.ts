/**
 * Markdown renderer for session-viewer.
 *
 * Renders markdown to styled terminal output using chalk.
 * This is a custom regex-based renderer (not parser-based) that supports
 * a well-defined subset of markdown:
 *
 * Supported Block Elements:
 * - Headings: #, ##, ###
 * - Bullet lists: - or *
 * - Numbered lists: 1. 2. etc
 * - Blockquotes: >
 * - Fenced code blocks: ```lang ... ```
 * - Tables: | col | col | format
 *
 * Supported Inline Elements:
 * - Bold: **text**
 * - Italic: *text*
 * - Inline code: `code`
 * - Links: [text](url)
 *
 * Code Block Syntax Highlighting:
 * - Comments (# or //)
 * - Strings ("" or '')
 * - Keywords (const, function, etc)
 * - Numbers
 * - Environment variables ($VAR, VAR=)
 * - Command flags (--flag, -f)
 *
 * Width-aware wrapping is applied to prose text.
 * Tables are rendered with calculated column widths.
 */

import chalk, { Chalk, type ChalkInstance } from 'chalk';

export interface RenderOptions {
	/** Terminal width for wrapping */
	width: number;
	/** Disable ANSI colors */
	noAnsi: boolean;
}

const defaultOptions: RenderOptions = {
	width: process.stdout.columns || 80,
	noAnsi: false,
};

// ============================================================================
// Chalk instances (toggled by noAnsi)
// ============================================================================

function createStyles(noAnsi: boolean) {
	const c = noAnsi ? new Chalk({ level: 0 }) : chalk;
	return {
		// Headings
		h1: (s: string) => c.bold.underline(s),
		h2: (s: string) => c.bold(s),
		h3: (s: string) => c.cyan(s),

		// Emphasis
		bold: (s: string) => c.bold(s),
		italic: (s: string) => c.italic(s),
		code: (s: string) => c.yellow(s),
		link: (s: string) => c.blue.underline(s),

		// Lists
		bullet: (s: string) => c.dim(s),
		listItem: (s: string) => s,

		// Blockquotes
		blockquote: (s: string) => c.dim.italic(s),
		blockquoteBorder: (s: string) => c.dim(s),

		// Code blocks
		codeLang: (s: string) => c.dim.italic(s),

		// Syntax highlighting
		comment: (s: string) => c.gray(s),
		string: (s: string) => c.green(s),
		keyword: (s: string) => c.magenta(s),
		number: (s: string) => c.yellow(s),
		envVar: (s: string) => c.cyan(s),
		flag: (s: string) => c.blue(s),
		operator: (s: string) => c.cyan(s),

		// Tables
		tableHeader: (s: string) => c.bold(s),
		tableBorder: (s: string) => c.dim(s),
		tableCell: (s: string) => s,

		// Misc
		dim: (s: string) => c.dim(s),
		error: (s: string) => c.red(s),
		success: (s: string) => c.green(s),
		warning: (s: string) => c.yellow(s),

		// Run status icons
		statusQueued: () => c.yellow('...'),
		statusRunning: () => c.cyan('>>>'),
		statusPermission: () => c.yellow('???'),
		statusCompleted: () => c.green('+++'),
		statusFailed: () => c.red('XXX'),
		statusCancelled: () => c.gray('---'),

		// Tool icons
		toolRunning: () => c.yellow('*'),
		toolCompleted: () => c.green('+'),
		toolFailed: () => c.red('x'),
		toolPending: () => c.yellow('?'),
	};
}

type Styles = ReturnType<typeof createStyles>;

// ============================================================================
// Markdown Parsing
// ============================================================================

interface ParsedBlock {
	type: 'text' | 'code' | 'table';
	content: string;
	lang?: string;
	lines?: string[];
}

/**
 * Parse markdown into blocks, separating code blocks and tables.
 */
function parseMarkdown(md: string): ParsedBlock[] {
	const blocks: ParsedBlock[] = [];
	const codeBlockRegex = /```(\w*)\n([\s\S]*?)```/g;

	let lastIndex = 0;
	let match: RegExpExecArray | null;

	while (true) {
		match = codeBlockRegex.exec(md);
		if (!match) break;

		// Add text before code block
		if (match.index > lastIndex) {
			const text = md.slice(lastIndex, match.index);
			const parsed = parseTextBlocks(text);
			blocks.push(...parsed);
		}

		// Add code block
		blocks.push({
			type: 'code',
			content: match[2].trimEnd(),
			lang: match[1] || undefined,
		});

		lastIndex = match.index + match[0].length;
	}

	// Add remaining text
	if (lastIndex < md.length) {
		const text = md.slice(lastIndex);
		const parsed = parseTextBlocks(text);
		blocks.push(...parsed);
	}

	return blocks;
}

/**
 * Parse text content, identifying tables.
 */
function parseTextBlocks(text: string): ParsedBlock[] {
	const blocks: ParsedBlock[] = [];
	const lines = text.split('\n');
	let currentText: string[] = [];
	let inTable = false;
	let tableLines: string[] = [];

	for (const line of lines) {
		const isTableLine = line.trim().startsWith('|') && line.trim().endsWith('|');

		if (isTableLine) {
			if (!inTable) {
				// Flush text before table
				if (currentText.length > 0) {
					const content = currentText.join('\n').trim();
					if (content) {
						blocks.push({ type: 'text', content });
					}
					currentText = [];
				}
				inTable = true;
			}
			tableLines.push(line);
		} else {
			if (inTable) {
				// Flush table
				if (tableLines.length > 0) {
					blocks.push({ type: 'table', content: '', lines: tableLines });
					tableLines = [];
				}
				inTable = false;
			}
			currentText.push(line);
		}
	}

	// Flush remaining
	if (inTable && tableLines.length > 0) {
		blocks.push({ type: 'table', content: '', lines: tableLines });
	} else if (currentText.length > 0) {
		const content = currentText.join('\n').trim();
		if (content) {
			blocks.push({ type: 'text', content });
		}
	}

	return blocks;
}

// ============================================================================
// Rendering
// ============================================================================

/**
 * Render markdown to styled terminal output.
 */
export function renderMarkdown(md: string, opts: Partial<RenderOptions> = {}): string {
	const options = { ...defaultOptions, ...opts };
	const styles = createStyles(options.noAnsi);
	const blocks = parseMarkdown(md);
	const rendered: string[] = [];

	for (const block of blocks) {
		switch (block.type) {
			case 'code':
				rendered.push(renderCodeBlock(block.content, block.lang, styles));
				break;
			case 'table':
				if (block.lines) {
					rendered.push(renderTable(block.lines, styles));
				}
				break;
			case 'text':
				rendered.push(renderTextBlock(block.content, styles, options.width));
				break;
		}
	}

	return rendered.join('\n');
}

/**
 * Render a text block with inline formatting and width-aware wrapping.
 */
function renderTextBlock(text: string, styles: Styles, width: number): string {
	const lines = text.split('\n');
	const rendered: string[] = [];

	for (const line of lines) {
		const trimmed = line.trim();

		// Empty line
		if (trimmed === '') {
			rendered.push('');
			continue;
		}

		// Headers (no wrapping)
		if (trimmed.startsWith('### ')) {
			rendered.push(styles.h3(trimmed.slice(4)));
			continue;
		}
		if (trimmed.startsWith('## ')) {
			rendered.push(styles.h2(trimmed.slice(3)));
			continue;
		}
		if (trimmed.startsWith('# ')) {
			rendered.push(styles.h1(trimmed.slice(2)));
			continue;
		}

		// Bullet lists (wrap content, preserve indent)
		if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
			const content = trimmed.slice(2);
			const prefix = styles.bullet(' * ');
			const prefixLen = 3; // " * "
			const wrapped = wrapText(content, width - prefixLen);
			const wrappedLines = wrapped.split('\n');
			rendered.push(`${prefix}${renderInlineFormatting(wrappedLines[0], styles)}`);
			for (let i = 1; i < wrappedLines.length; i++) {
				rendered.push(`   ${renderInlineFormatting(wrappedLines[i], styles)}`);
			}
			continue;
		}

		// Numbered lists (wrap content, preserve indent)
		const numberedMatch = trimmed.match(/^(\d+)\.\s+(.+)/);
		if (numberedMatch) {
			const num = numberedMatch[1];
			const content = numberedMatch[2];
			const prefix = styles.bullet(` ${num}. `);
			const prefixLen = num.length + 3; // " N. "
			const wrapped = wrapText(content, width - prefixLen);
			const wrappedLines = wrapped.split('\n');
			rendered.push(`${prefix}${renderInlineFormatting(wrappedLines[0], styles)}`);
			const indent = ' '.repeat(prefixLen);
			for (let i = 1; i < wrappedLines.length; i++) {
				rendered.push(`${indent}${renderInlineFormatting(wrappedLines[i], styles)}`);
			}
			continue;
		}

		// Blockquotes (wrap content)
		if (trimmed.startsWith('> ')) {
			const content = trimmed.slice(2);
			const prefixLen = 3; // " | "
			const wrapped = wrapText(content, width - prefixLen);
			const wrappedLines = wrapped.split('\n');
			for (const wrapLine of wrappedLines) {
				rendered.push(`${styles.blockquoteBorder(' | ')}${styles.blockquote(wrapLine)}`);
			}
			continue;
		}

		// Regular text with inline formatting and wrapping
		const wrapped = wrapText(trimmed, width);
		const wrappedLines = wrapped.split('\n');
		for (const wrapLine of wrappedLines) {
			rendered.push(renderInlineFormatting(wrapLine, styles));
		}
	}

	return rendered.join('\n');
}

/**
 * Wrap text to a given width, breaking at word boundaries.
 */
function wrapText(text: string, width: number): string {
	if (width <= 0) return text;

	const words = text.split(/\s+/);
	const lines: string[] = [];
	let currentLine = '';

	for (const word of words) {
		if (!word) continue;

		if (currentLine.length === 0) {
			currentLine = word;
		} else if (currentLine.length + 1 + word.length <= width) {
			currentLine += ` ${word}`;
		} else {
			lines.push(currentLine);
			currentLine = word;
		}
	}

	if (currentLine) {
		lines.push(currentLine);
	}

	return lines.join('\n') || text;
}

/**
 * Render inline markdown formatting (bold, italic, code, links).
 */
function renderInlineFormatting(text: string, styles: Styles): string {
	// Process inline formatting patterns
	let result = text;

	// Bold: **text**
	result = result.replace(/\*\*([^*]+)\*\*/g, (_, content) => styles.bold(content));

	// Italic: *text*
	result = result.replace(/\*([^*]+)\*/g, (_, content) => styles.italic(content));

	// Inline code: `code`
	result = result.replace(/`([^`]+)`/g, (_, content) => styles.code(content));

	// Links: [text](url)
	result = result.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, url) => {
		return `${text} ${styles.link(`(${url})`)}`;
	});

	return result;
}

/**
 * Render a fenced code block with syntax highlighting.
 */
function renderCodeBlock(code: string, lang: string | undefined, styles: Styles): string {
	const lines: string[] = [];

	if (lang) {
		lines.push(styles.codeLang(`  ${lang}`));
	}

	const codeLines = code.split('\n');
	for (const line of codeLines) {
		lines.push(`  ${highlightLine(line, lang, styles)}`);
	}

	return lines.join('\n');
}

/**
 * Apply syntax highlighting to a code line.
 */
function highlightLine(line: string, lang: string | undefined, styles: Styles): string {
	let result = '';
	let remaining = line;

	while (remaining.length > 0) {
		// Comments (# or //)
		const commentMatch = remaining.match(/^(#.*|\/\/.*)$/);
		if (commentMatch) {
			result += styles.comment(commentMatch[0]);
			remaining = '';
			continue;
		}

		// Strings
		const stringMatch = remaining.match(/^("[^"]*"|'[^']*')/);
		if (stringMatch) {
			result += styles.string(stringMatch[0]);
			remaining = remaining.slice(stringMatch[0].length);
			continue;
		}

		// Keywords
		const keywordMatch = remaining.match(
			/^(const|let|var|function|return|if|else|for|while|import|export|from|class|extends|new|this|async|await|try|catch|throw|typeof|instanceof|in|of|true|false|null|undefined|npm|node|npx|git|cd|mkdir|rm|cp|mv|echo|cat|grep|curl|sudo|interface|type|public|private|protected|static|readonly)\b/,
		);
		if (keywordMatch) {
			result += styles.keyword(keywordMatch[0]);
			remaining = remaining.slice(keywordMatch[0].length);
			continue;
		}

		// Numbers
		const numMatch = remaining.match(/^(\d+\.?\d*)/);
		if (numMatch) {
			result += styles.number(numMatch[0]);
			remaining = remaining.slice(numMatch[0].length);
			continue;
		}

		// Environment variables
		const envMatch = remaining.match(/^(\$\w+|\w+(?==))/);
		if (envMatch) {
			result += styles.envVar(envMatch[0]);
			remaining = remaining.slice(envMatch[0].length);
			continue;
		}

		// Flags
		const flagMatch = remaining.match(/^(--?\w[\w-]*)/);
		if (flagMatch) {
			result += styles.flag(flagMatch[0]);
			remaining = remaining.slice(flagMatch[0].length);
			continue;
		}

		// Operators
		const opMatch = remaining.match(/^([=<>!+\-*/&|^~?:]+)/);
		if (opMatch) {
			result += styles.operator(opMatch[0]);
			remaining = remaining.slice(opMatch[0].length);
			continue;
		}

		// Default: add one character
		result += remaining[0];
		remaining = remaining.slice(1);
	}

	return result;
}

/**
 * Render a markdown table.
 */
function renderTable(lines: string[], styles: Styles): string {
	// Parse rows
	const rows: Array<{ cells: string[]; isSeparator: boolean }> = [];
	const columnWidths: number[] = [];

	for (const line of lines) {
		const trimmed = line.trim();
		if (/^\|[-:| ]+\|$/.test(trimmed)) {
			rows.push({ cells: [], isSeparator: true });
		} else {
			// Remove leading/trailing pipe and split
			const cells = trimmed
				.slice(1, -1)
				.split('|')
				.map((c) => c.trim());
			rows.push({ cells, isSeparator: false });

			// Update column widths
			cells.forEach((cell, i) => {
				const width = stripAnsi(cell).length;
				columnWidths[i] = Math.max(columnWidths[i] || 0, width);
			});
		}
	}

	// Render rows
	const rendered: string[] = [];
	let isHeader = true;

	for (const row of rows) {
		if (row.isSeparator) {
			const sep = columnWidths.map((w) => '-'.repeat(w + 2)).join('|');
			rendered.push(styles.tableBorder(`|${sep}|`));
			isHeader = false;
		} else {
			const cells = row.cells.map((cell, i) => {
				const width = columnWidths[i] || cell.length;
				const formatted = renderInlineFormatting(cell, styles);
				const padding = ' '.repeat(Math.max(0, width - stripAnsi(cell).length));
				const content = isHeader ? styles.tableHeader(formatted) : formatted;
				return ` ${content}${padding} `;
			});
			rendered.push(`|${cells.join('|')}|`);
		}
	}

	return rendered.join('\n');
}

/**
 * Strip ANSI escape codes from a string.
 */
function stripAnsi(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape codes require control chars
	return text.replace(/\x1b\[[0-9;]*m/g, '');
}

// ============================================================================
// Exports
// ============================================================================

export { createStyles, type Styles };
