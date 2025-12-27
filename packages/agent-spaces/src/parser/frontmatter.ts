/**
 * Frontmatter parser for skills and commands
 */

import matter from 'gray-matter';
import type { CommandFrontmatter, SkillFrontmatter } from '../types.js';

export interface ParsedMarkdown<T> {
	frontmatter: T;
	content: string;
}

/**
 * Parse skill markdown with optional YAML frontmatter
 */
export function parseSkillFrontmatter(markdown: string): ParsedMarkdown<SkillFrontmatter> {
	const { data, content } = matter(markdown);
	const frontmatter: SkillFrontmatter = {
		name: data.name as string | undefined,
		description: data.description as string | undefined,
		license: data.license as string | undefined,
		compatibility: data.compatibility as string | undefined,
		metadata: data.metadata as Record<string, string> | undefined,
		allowedTools: data.allowed_tools as string[] | undefined,
	};
	return { frontmatter, content: content.trim() };
}

/**
 * Parse command markdown with required YAML frontmatter
 */
export function parseCommandFrontmatter(markdown: string): ParsedMarkdown<CommandFrontmatter> {
	const { data, content } = matter(markdown);

	if (!data.name || typeof data.name !== 'string') {
		throw new Error('Command frontmatter must have a name field');
	}
	if (!data.description || typeof data.description !== 'string') {
		throw new Error('Command frontmatter must have a description field');
	}

	const frontmatter: CommandFrontmatter = {
		name: data.name,
		description: data.description,
		allowedTools: data.allowed_tools as string[] | undefined,
		agents: data.agents as string[] | undefined,
	};
	return { frontmatter, content: content.trim() };
}

/**
 * Generate markdown with frontmatter
 */
export function generateMarkdownWithFrontmatter<T extends Record<string, unknown>>(
	frontmatter: T,
	content: string,
): string {
	// Filter out undefined values
	const cleanedFrontmatter = Object.fromEntries(
		Object.entries(frontmatter).filter(([_, v]) => v !== undefined),
	);

	if (Object.keys(cleanedFrontmatter).length === 0) {
		return content;
	}

	return matter.stringify(content, cleanedFrontmatter);
}

/**
 * Extract title from markdown (first H1)
 */
export function extractTitle(markdown: string): string | undefined {
	const match = markdown.match(/^#\s+(.+)$/m);
	return match?.[1];
}

/**
 * Extract description from markdown (first paragraph after title)
 */
export function extractDescription(markdown: string): string | undefined {
	// Remove frontmatter
	const { content } = matter(markdown);

	// Remove title
	const withoutTitle = content.replace(/^#\s+.+\n+/, '');

	// Get first paragraph
	const firstPara = withoutTitle.split(/\n\n/)[0];
	if (firstPara && !firstPara.startsWith('#')) {
		return firstPara.trim();
	}
	return undefined;
}
