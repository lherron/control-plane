import { existsSync, readFileSync } from 'node:fs';

interface TranscriptEntry {
	type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
	message?: { content: Array<{ type: string; text?: string }> };
	timestamp?: string;
	tool_name?: string;
}

/**
 * Pads markdown tables to align columns for fixed-width display
 */
function padMarkdownTables(text: string): string {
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
		const colWidths: number[] = [];

		for (let col = 0; col < colCount; col++) {
			let maxWidth = 0;
			for (const row of rows) {
				const cell = row[col] ?? '';
				// Skip separator rows (---) for width calculation
				if (!/^-+$/.test(cell)) {
					maxWidth = Math.max(maxWidth, cell.length);
				}
			}
			colWidths.push(maxWidth);
		}

		// Rebuild table with padding
		for (let i = 0; i < rows.length; i++) {
			const row = rows[i];
			const isSeparator = row.every((cell) => /^-+$/.test(cell) || cell === '');
			const paddedCells = colWidths.map((width, col) => {
				const cell = row[col] ?? '';
				if (isSeparator) {
					return '-'.repeat(width);
				}
				return cell.padEnd(width);
			});
			result.push(`| ${paddedCells.join(' | ')} |`);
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
