import type { RenderAction, RenderBlock, RenderFrame } from '@rex/shared';

function renderBlock(block: RenderBlock): string {
	switch (block.t) {
		case 'markdown':
			return block.md;
		case 'code':
			return `\`\`\`${block.lang ?? ''}\n${block.code}\n\`\`\``;
		case 'kv':
			return block.items.map((i) => `**${i.k}:** ${i.v}`).join('\n');
		case 'progress_list':
			return block.items
				.map((i) => {
					const icon = i.state === 'running' ? '⏳' : i.state === 'done' ? '✅' : '❌';
					return `${icon} ${i.text}`;
				})
				.join('\n');
	}
}

export function renderFrameToDiscordContent(frame: RenderFrame, _maxChars: number): string {
	const parts: string[] = [];
	if (frame.title) parts.push(`**${frame.title}**`);
	if (frame.statusLine) parts.push(`_${frame.statusLine}_`);
	for (const block of frame.blocks) parts.push(renderBlock(block));

	return parts.filter(Boolean).join('\n\n');
}

/**
 * A segment of content, either prose (to be wrapped) or a code block (already fenced).
 */
interface ContentSegment {
	kind: 'prose' | 'code';
	content: string;
	lang?: string; // For code blocks, the language specifier
}

/**
 * Split content into prose and code block segments.
 * Code blocks are identified by ``` fences at line boundaries.
 * This avoids matching ``` that appears inside code (like string literals).
 */
function splitByCodeFences(content: string): ContentSegment[] {
	const segments: ContentSegment[] = [];
	// Match code blocks where fences are at line boundaries:
	// - Opening: start of string or newline, then ```lang, then newline
	// - Closing: newline, then ```, then end of string or newline
	const codeBlockRegex = /(?:^|\n)```(\w*)\n([\s\S]*?)\n```(?=\n|$)/g;

	let lastIndex = 0;
	let match: RegExpExecArray | null;

	while ((match = codeBlockRegex.exec(content)) !== null) {
		// Adjust for the leading newline if present
		const matchStart = match[0].startsWith('\n') ? match.index + 1 : match.index;

		// Add prose before this code block
		if (matchStart > lastIndex) {
			const prose = content.slice(lastIndex, matchStart).trim();
			if (prose) {
				segments.push({ kind: 'prose', content: prose });
			}
		}

		// Add the code block (without the fences - we'll re-add them)
		segments.push({
			kind: 'code',
			content: match[2],
			lang: match[1] || undefined,
		});

		lastIndex = match.index + match[0].length;
	}

	// Add remaining prose after last code block
	if (lastIndex < content.length) {
		const prose = content.slice(lastIndex).trim();
		if (prose) {
			segments.push({ kind: 'prose', content: prose });
		}
	}

	return segments;
}

/**
 * Split a single text block into chunks that fit within maxChars.
 * Splits at newline boundaries when possible.
 */
function splitTextBlock(text: string, maxChars: number): string[] {
	if (text.length <= maxChars) return [text];

	const chunks: string[] = [];
	let remaining = text;

	while (remaining.length > 0) {
		if (remaining.length <= maxChars) {
			chunks.push(remaining);
			break;
		}

		// Find the last newline within the limit
		let splitAt = remaining.lastIndexOf('\n', maxChars);
		if (splitAt <= 0) {
			// No newline found, force split at maxChars
			splitAt = maxChars;
		}

		chunks.push(remaining.slice(0, splitAt));
		remaining = remaining.slice(splitAt).replace(/^\n/, '');
	}

	return chunks;
}

/**
 * Escape triple backticks inside content that will be wrapped in a code block.
 * Uses unicode REVERSED PRIME (U+2035) which looks similar to backtick.
 * This prevents the content from prematurely closing the Discord code block.
 */
function escapeInnerBackticks(content: string): string {
	// Replace ``` with ‵‵‵ (reversed primes look like backticks)
	return content.replace(/```/g, '‵‵‵');
}

/**
 * Split content into chunks that fit within Discord's message limit.
 * Prose sections are wrapped in code blocks; existing code blocks are preserved.
 */
export function splitIntoChunks(content: string, maxChars: number): string[] {
	const segments = splitByCodeFences(content);
	const chunks: string[] = [];

	for (const segment of segments) {
		if (segment.kind === 'code') {
			// Code blocks: escape inner backticks, wrap with fences, then split if needed
			const lang = segment.lang ?? '';
			const fenceOverhead = 3 + lang.length + 1 + 3 + 1; // ```lang\n + \n```
			const maxCodeContent = maxChars - fenceOverhead;

			const escapedContent = escapeInnerBackticks(segment.content);
			const codeChunks = splitTextBlock(escapedContent, maxCodeContent);
			for (const codeChunk of codeChunks) {
				chunks.push(`\`\`\`${lang}\n${codeChunk}\n\`\`\``);
			}
		} else {
			// Prose: wrap in plain code block for monospace display
			const fenceOverhead = 4 + 4; // ```\n + \n```
			const maxProseContent = maxChars - fenceOverhead;

			const proseChunks = splitTextBlock(segment.content, maxProseContent);
			for (const proseChunk of proseChunks) {
				chunks.push(`\`\`\`\n${proseChunk}\n\`\`\``);
			}
		}
	}

	return chunks;
}

export function renderActionsToCustomIds(
	projectId: string,
	runId: string,
	actions?: RenderAction[],
) {
	// Discord customIds are limited to 100 chars, so use short versions
	const shortRunId = runId.slice(0, 8);
	return (actions ?? []).map((a) => ({
		action: a,
		// Format: rex:{projectId}:{shortRunId}:{actionId}
		// Keep under 100 chars total
		customId: `rex:${projectId}:${shortRunId}:${a.id}`.slice(0, 100),
	}));
}
