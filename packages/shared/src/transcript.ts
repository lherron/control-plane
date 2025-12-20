import { existsSync, readFileSync } from 'node:fs';

interface TranscriptEntry {
	type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
	message?: { content: Array<{ type: string; text?: string }> };
	timestamp?: string;
	tool_name?: string;
}

const MAX_CELL_WIDTH = 50;

/**
 * Word wrap text to fit within maxWidth characters.
 * Breaks at word boundaries when possible.
 */
function wrapText(text: string, maxWidth: number): string[] {
	if (text.length <= maxWidth) return [text];

	const words = text.split(/\s+/);
	const lines: string[] = [];
	let currentLine = '';

	for (const word of words) {
		if (word.length > maxWidth) {
			// Word is too long, force break it
			if (currentLine) {
				lines.push(currentLine);
				currentLine = '';
			}
			for (let i = 0; i < word.length; i += maxWidth) {
				lines.push(word.slice(i, i + maxWidth));
			}
		} else if (currentLine.length + (currentLine ? 1 : 0) + word.length <= maxWidth) {
			currentLine += (currentLine ? ' ' : '') + word;
		} else {
			if (currentLine) lines.push(currentLine);
			currentLine = word;
		}
	}
	if (currentLine) lines.push(currentLine);

	return lines.length > 0 ? lines : [''];
}

/**
 * Pads markdown tables to align columns for fixed-width display.
 * Word wraps cell content at MAX_CELL_WIDTH characters.
 */
export function padMarkdownTables(text: string): string {
	const lines = text.split('\n');
	const result: string[] = [];
	let tableLines: string[] = [];

	const flushTable = () => {
		if (tableLines.length === 0) return;

		// Parse table to find column widths
		const rows = tableLines.map((line) =>
			line
				.split('|')
				.slice(1, -1)
				.map((cell) => cell.trim()),
		);

		if (rows.length === 0) {
			result.push(...tableLines);
			tableLines = [];
			return;
		}

		const colCount = Math.max(...rows.map((r) => r.length));

		// Wrap cell content and calculate column widths
		const wrappedRows: string[][][] = []; // [row][col][line]
		for (const row of rows) {
			const isSeparator = row.every((cell) => /^-+$/.test(cell) || cell === '');
			const wrappedRow: string[][] = [];
			for (let col = 0; col < colCount; col++) {
				const cell = row[col] ?? '';
				if (isSeparator) {
					wrappedRow.push([cell]); // Don't wrap separator rows
				} else {
					wrappedRow.push(wrapText(cell, MAX_CELL_WIDTH));
				}
			}
			wrappedRows.push(wrappedRow);
		}

		// Calculate column widths based on wrapped content
		const colWidths: number[] = [];
		for (let col = 0; col < colCount; col++) {
			let maxWidth = 0;
			for (const wrappedRow of wrappedRows) {
				const cellLines = wrappedRow[col] ?? [''];
				// Skip separator rows for width calculation
				if (cellLines.length === 1 && /^-+$/.test(cellLines[0])) continue;
				for (const line of cellLines) {
					maxWidth = Math.max(maxWidth, line.length);
				}
			}
			colWidths.push(Math.min(maxWidth, MAX_CELL_WIDTH));
		}

		// Rebuild table with padding and word wrapping
		for (let rowIdx = 0; rowIdx < wrappedRows.length; rowIdx++) {
			const wrappedRow = wrappedRows[rowIdx];
			const isSeparator = rows[rowIdx].every((cell) => /^-+$/.test(cell) || cell === '');

			if (isSeparator) {
				// Output single separator line
				const paddedCells = colWidths.map((width) => '-'.repeat(width));
				result.push(`| ${paddedCells.join(' | ')} |`);
			} else {
				// Find max lines in any cell of this row
				const maxLines = Math.max(...wrappedRow.map((cell) => cell.length));

				// Output multiple lines for this row
				for (let lineIdx = 0; lineIdx < maxLines; lineIdx++) {
					const paddedCells = colWidths.map((width, col) => {
						const cellLines = wrappedRow[col] ?? [''];
						const line = cellLines[lineIdx] ?? '';
						return line.padEnd(width);
					});
					result.push(`| ${paddedCells.join(' | ')} |`);
				}
			}
		}

		tableLines = [];
	};

	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
			tableLines.push(line);
		} else {
			flushTable();
			result.push(line);
		}
	}
	flushTable();

	return result.join('\n');
}

export function extractLastAssistantResponse(transcriptPath: string): string {
	if (!existsSync(transcriptPath)) return '[Transcript not found]';

	try {
		const content = readFileSync(transcriptPath, 'utf-8');
		const lines = content.trim().split('\n').filter(Boolean);

		for (let i = lines.length - 1; i >= 0; i--) {
			try {
				const entry = JSON.parse(lines[i]) as TranscriptEntry;
				if (entry.type !== 'assistant') continue;
				const parts = entry.message?.content
					?.filter((c) => c.type === 'text' && c.text)
					.map((c) => c.text as string);
				if (parts && parts.length > 0) return padMarkdownTables(parts.join('\n'));
			} catch {
				// ignore malformed lines
			}
		}

		return '[No assistant response found]';
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Unknown error';
		return `[Error reading transcript: ${message}]`;
	}
}
