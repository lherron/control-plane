import { existsSync, readFileSync } from 'node:fs';

/**
 * Transcript entry types from Claude Code JSONL format.
 */
interface TranscriptEntry {
	type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
	message?: {
		content: Array<{ type: string; text?: string }>;
	};
	timestamp?: string;
}

/**
 * Extract the last assistant response from a Claude Code transcript.
 * Transcripts are JSONL files where each line is a JSON object.
 */
export function extractLastAssistantResponse(transcriptPath: string): string {
	if (!existsSync(transcriptPath)) {
		return '[Transcript not found]';
	}

	try {
		const content = readFileSync(transcriptPath, 'utf-8');
		const lines = content.trim().split('\n').filter(Boolean);

		// Iterate backwards to find the last assistant message
		for (let i = lines.length - 1; i >= 0; i--) {
			try {
				const entry = JSON.parse(lines[i]) as TranscriptEntry;

				if (entry.type === 'assistant' && entry.message?.content) {
					// Extract text content from the message
					const textParts = entry.message.content
						.filter((c) => c.type === 'text' && c.text)
						.map((c) => c.text);

					if (textParts.length > 0) {
						return textParts.join('\n');
					}
				}
			} catch {
				// Skip malformed lines
			}
		}

		return '[No assistant response found]';
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Unknown error';
		return `[Error reading transcript: ${message}]`;
	}
}

/**
 * Parse transcript to extract tool usage summary.
 * Useful for debugging and audit trails.
 */
export function summarizeToolUsage(
	transcriptPath: string,
): Array<{ toolName: string; timestamp?: string }> {
	if (!existsSync(transcriptPath)) {
		return [];
	}

	try {
		const content = readFileSync(transcriptPath, 'utf-8');
		const lines = content.trim().split('\n').filter(Boolean);
		const tools: Array<{ toolName: string; timestamp?: string }> = [];

		for (const line of lines) {
			try {
				const entry = JSON.parse(line) as TranscriptEntry & { tool_name?: string };
				if (entry.type === 'tool_use' && entry.tool_name) {
					tools.push({
						toolName: entry.tool_name,
						timestamp: entry.timestamp,
					});
				}
			} catch {
				// Skip malformed lines
			}
		}

		return tools;
	} catch {
		return [];
	}
}
