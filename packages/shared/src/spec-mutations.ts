/**
 * Spec Mutation Logic
 *
 * Functions for applying mutations to spec documents.
 * Used by control-plane for the PATCH mutations endpoint.
 */

import type { SpecDocument, SpecMutation, SpecSection, SpecSectionKind } from './schemas/specs.js';
import { DEFAULT_SPEC_SECTIONS, SPEC_SECTION_ID_PREFIX } from './schemas/specs.js';

/**
 * Generate a new item ID for a section.
 * Format: PREFIX-NNN (e.g., F-001, G-002)
 */
function generateItemId(spec: SpecDocument, sectionKind: SpecSectionKind): string {
	const prefix = SPEC_SECTION_ID_PREFIX[sectionKind];
	const section = spec.sections.find((s) => s.kind === sectionKind);
	const existingIds = section?.items.map((i) => i.id) ?? [];

	// Find the highest number used
	let maxNum = 0;
	for (const id of existingIds) {
		const match = id.match(new RegExp(`^${prefix}-(\\d+)$`));
		if (match) {
			maxNum = Math.max(maxNum, Number.parseInt(match[1], 10));
		}
	}

	return `${prefix}-${String(maxNum + 1).padStart(3, '0')}`;
}

/**
 * Get the next order value for items in a section.
 */
function getNextItemOrder(section: SpecSection): number {
	if (section.items.length === 0) return 0;
	return Math.max(...section.items.map((i) => i.order)) + 1;
}

/**
 * Deep clone a spec document.
 */
function cloneSpec(spec: SpecDocument): SpecDocument {
	return JSON.parse(JSON.stringify(spec));
}

/**
 * Apply a single mutation to a spec document.
 * Returns a new spec document (immutable update).
 */
export function applyMutation(spec: SpecDocument, mutation: SpecMutation): SpecDocument {
	const newSpec = cloneSpec(spec);

	switch (mutation.type) {
		case 'add_item': {
			// Find or create the target section
			let section = newSpec.sections.find((s) => s.kind === mutation.section);

			if (!section) {
				// Create the section if it doesn't exist
				const template = DEFAULT_SPEC_SECTIONS.find((s) => s.kind === mutation.section);
				const newOrder = Math.max(0, ...newSpec.sections.map((s) => s.order)) + 1;

				section = {
					id: mutation.section,
					kind: mutation.section,
					label: template?.label || mutation.section,
					order: newOrder,
					items: [],
				};
				newSpec.sections.push(section);
			}

			// Generate new item ID
			const newId = generateItemId(newSpec, mutation.section);
			const newOrder = getNextItemOrder(section);

			// Add the new item
			section.items.push({
				id: newId,
				summary: mutation.summary,
				body: mutation.body ?? '',
				status: mutation.status ?? 'draft',
				order: newOrder,
			});

			break;
		}

		case 'update_item': {
			// Find the item across all sections
			for (const section of newSpec.sections) {
				const item = section.items.find((i) => i.id === mutation.itemId);
				if (item) {
					if (mutation.summary !== undefined) {
						item.summary = mutation.summary;
					}
					if (mutation.body !== undefined) {
						item.body = mutation.body;
					}
					if (mutation.status !== undefined) {
						item.status = mutation.status;
					}
					break;
				}
			}
			break;
		}

		case 'delete_item': {
			// Find and remove the item
			for (const section of newSpec.sections) {
				const index = section.items.findIndex((i) => i.id === mutation.itemId);
				if (index !== -1) {
					section.items.splice(index, 1);
					break;
				}
			}
			break;
		}

		case 'update_overview': {
			newSpec.overview = mutation.overview;
			break;
		}

		case 'set_title': {
			newSpec.title = mutation.title;
			break;
		}
	}

	// Update timestamp
	newSpec.metadata.updatedAt = Date.now();

	return newSpec;
}

/**
 * Apply multiple mutations to a spec document.
 * Mutations are applied in order.
 */
export function applyMutations(spec: SpecDocument, mutations: SpecMutation[]): SpecDocument {
	return mutations.reduce((current, mutation) => applyMutation(current, mutation), spec);
}

/**
 * Render a spec document as markdown.
 */
export function specToMarkdown(spec: SpecDocument): string {
	const lines: string[] = [];

	// Title
	lines.push(`# ${spec.title}`);
	lines.push('');

	// Version info
	lines.push(`> Version: ${spec.version} | Rev: ${spec.rev}`);
	lines.push('');

	// Overview
	if (spec.overview) {
		lines.push('## Overview');
		lines.push('');
		lines.push(spec.overview);
		lines.push('');
	}

	// Sections sorted by order
	const sortedSections = [...spec.sections].sort((a, b) => a.order - b.order);

	for (const section of sortedSections) {
		if (section.items.length === 0) continue;

		lines.push(`## ${section.label}`);
		lines.push('');

		// Items sorted by order
		const sortedItems = [...section.items].sort((a, b) => a.order - b.order);

		for (const item of sortedItems) {
			const statusBadge =
				item.status === 'approved' ? ' ✓' : item.status === 'deferred' ? ' ○' : '';
			lines.push(`### ${item.id}: ${item.summary}${statusBadge}`);
			lines.push('');

			if (item.body) {
				lines.push(item.body);
				lines.push('');
			}
		}
	}

	return lines.join('\n');
}
