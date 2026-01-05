import type { ProjectSkillFrontmatter } from '@lherron/shared';

export interface ParsedSkillFrontmatter {
	name?: string;
	description?: string;
	frontmatter?: ProjectSkillFrontmatter;
}

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function parseSkillFrontmatter(markdown: string): ParsedSkillFrontmatter {
	const normalized = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	if (!normalized.startsWith('---')) return {};
	const endIndex = normalized.indexOf('\n---', 3);
	if (endIndex === -1) return {};
	const block = normalized.slice(4, endIndex);
	const lines = block.split('\n');

	const frontmatter: ProjectSkillFrontmatter = {};
	let name: string | undefined;
	let description: string | undefined;
	let metadata: Record<string, string> | undefined;
	let allowedTools: string[] | undefined;
	let currentKey: string | null = null;

	for (const rawLine of lines) {
		const line = rawLine.replace(/\t/g, '    ');
		if (!line.trim() || line.trim().startsWith('#')) continue;
		const indent = line.match(/^\s*/)?.[0].length ?? 0;
		const trimmed = line.trim();

		if (indent > 0 && currentKey === 'metadata') {
			const match = trimmed.match(/^(\w[\w-]*):\s*(.*)$/);
			if (!match) continue;
			metadata = metadata ?? {};
			metadata[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '');
			continue;
		}

		if (indent > 0 && (currentKey === 'allowed-tools' || currentKey === 'allowedTools')) {
			if (trimmed.startsWith('-')) {
				const value = trimmed
					.slice(1)
					.trim()
					.replace(/^['"]|['"]$/g, '');
				if (!value) continue;
				allowedTools = allowedTools ?? [];
				allowedTools.push(value);
			}
			continue;
		}

		const match = trimmed.match(/^(\w[\w-]*):\s*(.*)$/);
		if (!match) continue;
		const key = match[1];
		const value = match[2].trim().replace(/^['"]|['"]$/g, '');
		currentKey = key;

		if (key === 'name') name = value;
		if (key === 'description') description = value;
		if (key === 'license' && value) frontmatter.license = value;
		if (key === 'compatibility' && value) frontmatter.compatibility = value;
		if (key === 'metadata' && value) {
			metadata = metadata ?? {};
			metadata.value = value;
		}
		if (key === 'allowed-tools' || key === 'allowedTools') {
			if (value) {
				const cleaned = value.replace(/^\[|\]$/g, '');
				const parts = cleaned
					.split(/[,\s]+/)
					.map((part) => part.trim())
					.filter(Boolean);
				if (parts.length > 0) allowedTools = parts;
			}
		}
	}

	if (metadata && Object.keys(metadata).length > 0) {
		frontmatter.metadata = metadata;
	}
	if (allowedTools && allowedTools.length > 0) {
		frontmatter.allowedTools = allowedTools;
	}

	const hasFrontmatter = Object.keys(frontmatter).length > 0;
	return {
		name,
		description,
		frontmatter: hasFrontmatter ? frontmatter : undefined,
	};
}

export function validateSkillFrontmatter(
	parsed: ParsedSkillFrontmatter,
	options: { expectedName?: string } = {},
): void {
	if (!parsed.name) throw new Error('skill frontmatter name is required');
	if (!parsed.description) throw new Error('skill frontmatter description is required');
	if (parsed.name.length < 1 || parsed.name.length > 64) {
		throw new Error('skill frontmatter name must be 1-64 characters');
	}
	if (!NAME_PATTERN.test(parsed.name)) {
		throw new Error('skill frontmatter name must be lowercase alphanumeric with hyphens');
	}
	if (parsed.description.length < 1 || parsed.description.length > 1024) {
		throw new Error('skill frontmatter description must be 1-1024 characters');
	}
	if (options.expectedName && parsed.name !== options.expectedName) {
		throw new Error(`skill frontmatter name must match directory name: ${options.expectedName}`);
	}
}
