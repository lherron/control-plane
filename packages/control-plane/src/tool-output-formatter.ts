import type { Message } from '@lherron/shared';
import { diffLines } from 'diff';

type StructuredPatch = {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	lines: string[];
};

export type ToolOutputFormatResult = {
	output?: string;
	responseObject?: Record<string, unknown>;
};

function stringifyToolValue(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
		return String(value);
	}
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function asToolInputRecord(value: unknown): Record<string, unknown> | undefined {
	if (!value || typeof value !== 'object') return undefined;
	return value as Record<string, unknown>;
}

function extractTextFromContent(content: Message['content']): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return content
			.map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
			.filter(Boolean)
			.join('\n');
	}
	return '';
}

function isStructuredPatch(value: unknown): value is StructuredPatch {
	if (!value || typeof value !== 'object') return false;
	const patch = value as StructuredPatch;
	return (
		typeof patch.oldStart === 'number' &&
		typeof patch.oldLines === 'number' &&
		typeof patch.newStart === 'number' &&
		typeof patch.newLines === 'number' &&
		Array.isArray(patch.lines)
	);
}

function extractStructuredPatches(
	toolResponse: Record<string, unknown> | undefined,
): StructuredPatch[] | undefined {
	if (!toolResponse) return;
	const candidate = toolResponse.structuredPatch ?? toolResponse.structured_patch;
	if (!Array.isArray(candidate)) return;
	const patches = candidate.filter(isStructuredPatch);
	return patches.length > 0 ? patches : undefined;
}

function buildEditOutputFromStructuredPatches(patches: StructuredPatch[]): {
	output: string;
	added: number;
	removed: number;
} {
	const outputLines: string[] = [];
	let added = 0;
	let removed = 0;

	for (const patch of patches) {
		let oldLine = patch.oldStart;
		let newLine = patch.newStart;

		for (const rawLine of patch.lines) {
			const prefix = rawLine.length > 0 ? rawLine[0] : ' ';
			const content = rawLine.length > 0 ? rawLine.slice(1) : '';

			if (prefix === ' ') {
				outputLines.push(`${newLine}|c|${content}`);
				oldLine++;
				newLine++;
				continue;
			}

			if (prefix === '+') {
				outputLines.push(`${newLine}|+|${content}`);
				added++;
				newLine++;
				continue;
			}

			if (prefix === '-') {
				outputLines.push(`${oldLine}|-|${content}`);
				removed++;
				oldLine++;
			}
		}
	}

	let summary = 'Modified';
	if (added > 0 && removed > 0) {
		summary = `Added ${added} lines, removed ${removed} lines`;
	} else if (added > 0) {
		summary = `Added ${added} lines`;
	} else if (removed > 0) {
		summary = `Removed ${removed} lines`;
	}

	return { output: [summary, ...outputLines].join('\n'), added, removed };
}

function splitDiffValue(value: string): string[] {
	if (value.length === 0) return [];
	const lines = value.split('\n');
	if (lines.length > 0 && lines[lines.length - 1] === '') {
		lines.pop();
	}
	return lines;
}

function buildEditOutputFromLineDiff(
	changes: Array<{ added?: boolean; removed?: boolean; value: string }>,
): { output: string; added: number; removed: number } {
	const outputLines: string[] = [];
	let added = 0;
	let removed = 0;
	let oldLine = 1;
	let newLine = 1;

	for (const change of changes) {
		const lines = splitDiffValue(change.value);
		for (const line of lines) {
			if (change.added) {
				outputLines.push(`${newLine}|+|${line}`);
				added++;
				newLine++;
				continue;
			}

			if (change.removed) {
				outputLines.push(`${oldLine}|-|${line}`);
				removed++;
				oldLine++;
				continue;
			}

			outputLines.push(`${newLine}|c|${line}`);
			oldLine++;
			newLine++;
		}
	}

	let summary = 'Modified';
	if (added > 0 && removed > 0) {
		summary = `Added ${added} lines, removed ${removed} lines`;
	} else if (added > 0) {
		summary = `Added ${added} lines`;
	} else if (removed > 0) {
		summary = `Removed ${removed} lines`;
	}

	return { output: [summary, ...outputLines].join('\n'), added, removed };
}

export function formatToolOutput(options: {
	toolName: string;
	toolInput: unknown;
	toolResponse: unknown;
	isError: boolean;
}): ToolOutputFormatResult {
	const { toolName, toolInput, toolResponse, isError } = options;
	const toolInputRecord = asToolInputRecord(toolInput);
	let toolOutput: string | undefined;
	let toolResponseObject: Record<string, unknown> | undefined;

	if (typeof toolResponse === 'string') {
		toolOutput = toolResponse;
	} else if (Array.isArray(toolResponse)) {
		toolResponseObject = { content: toolResponse };
		toolOutput = extractTextFromContent(toolResponse as Message['content']);
	} else if (toolResponse && typeof toolResponse === 'object') {
		const resp = toolResponse as Record<string, unknown>;
		toolResponseObject = resp;
		if (typeof resp.stdout === 'string') {
			toolOutput = resp.stdout;
		} else if (typeof resp.stderr === 'string') {
			toolOutput = resp.stderr;
		}
		if (toolOutput === undefined && Array.isArray(resp.content)) {
			toolOutput = extractTextFromContent(resp.content as Message['content']);
		}
	}

	if (!isError) {
		if (toolName === 'Write' && toolInputRecord) {
			const filePath =
				typeof toolInputRecord.file_path === 'string' ? toolInputRecord.file_path : '';
			const content = typeof toolInputRecord.content === 'string' ? toolInputRecord.content : '';
			if (filePath && content) {
				const fileName = filePath.split('/').pop() || filePath;
				const lines = content.split('\n');
				const lineCount = lines.length;
				const ext = fileName.split('.').pop()?.toLowerCase() || '';
				const langMap: Record<string, string> = {
					ts: 'typescript',
					tsx: 'typescript',
					js: 'javascript',
					jsx: 'javascript',
					py: 'python',
					rb: 'ruby',
					go: 'go',
					rs: 'rust',
					java: 'java',
					md: 'markdown',
					json: 'json',
					yaml: 'yaml',
					yml: 'yaml',
					sh: 'bash',
					bash: 'bash',
					zsh: 'bash',
					css: 'css',
					html: 'html',
				};
				const lang = langMap[ext] || ext;
				const previewLines = lines.slice(0, 10);
				const preview = previewLines.join('\n');
				const truncated = lines.length > 10 ? `\n... +${lines.length - 10} more lines` : '';
				toolOutput = `Created ${fileName} with ${lineCount} lines:\n\n${lang}\n${preview}${truncated}`;
			}
		}

		if (toolName === 'Edit' && toolInputRecord) {
			const structuredPatches = extractStructuredPatches(toolResponseObject);
			if (structuredPatches && structuredPatches.length > 0) {
				toolOutput = buildEditOutputFromStructuredPatches(structuredPatches).output;
			} else {
				const oldString =
					typeof toolInputRecord.old_string === 'string' ? toolInputRecord.old_string : '';
				const newString =
					typeof toolInputRecord.new_string === 'string' ? toolInputRecord.new_string : '';
				if (oldString || newString) {
					const changes = diffLines(oldString, newString);
					toolOutput = buildEditOutputFromLineDiff(changes).output;
				}
			}
		}
	}

	if (toolOutput === undefined && toolResponse !== undefined) {
		toolOutput = stringifyToolValue(toolResponse);
	}

	return { output: toolOutput, responseObject: toolResponseObject };
}
