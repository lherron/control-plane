import type { PromptPatch } from '@lherron/shared';

export interface PromptPatchApplication {
	before: string;
	after: string;
	tokenDelta: number;
}

function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

function replaceSection(text: string, section: string, replacement: string): string {
	const start = text.indexOf(section);
	if (start === -1) return text;
	const nextHeading = text.indexOf('\n#', start + section.length);
	const end = nextHeading === -1 ? text.length : nextHeading;
	return `${text.slice(0, start)}${replacement}${text.slice(end)}`;
}

export function applyPromptPatch(text: string, patch: PromptPatch): string {
	switch (patch.type) {
		case 'append':
			return `${text}${patch.content ?? ''}`;
		case 'prepend':
			return `${patch.content ?? ''}${text}`;
		case 'replace':
			return patch.content ?? text;
		case 'regex': {
			if (!patch.pattern) return text;
			const regex = new RegExp(patch.pattern, 'g');
			return text.replace(regex, patch.replacement ?? '');
		}
		case 'section-replace': {
			if (!patch.section) return text;
			return replaceSection(text, patch.section, patch.content ?? '');
		}
		default:
			return text;
	}
}

export function applyPromptPatches(text: string, patches: PromptPatch[]): PromptPatchApplication {
	const before = text;
	let current = text;
	for (const patch of patches) {
		current = applyPromptPatch(current, patch);
	}
	return {
		before,
		after: current,
		tokenDelta: estimateTokens(current) - estimateTokens(before),
	};
}
