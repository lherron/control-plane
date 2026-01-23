import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@lherron/shared';
import type { ProjectConfig, ProjectId, SpecDocument } from '@lherron/shared';
import type { ISpecsRepository } from '../repository-interfaces.js';

const log = createLogger({ component: 'control-plane' });

export interface MaterializeSpecOptions {
	project: ProjectConfig;
	projectId: ProjectId;
	specsRepo: ISpecsRepository;
	specSlug: string;
	expectedRev: number;
	dir: string; // relative to project root
}

export async function materializeSpecMarkdown(options: MaterializeSpecOptions): Promise<{
	spec: SpecDocument;
	absPath: string;
}> {
	const { project, projectId, specsRepo, specSlug, expectedRev, dir } = options;
	const spec = specsRepo.getSpec(projectId, specSlug);
	if (!spec) {
		throw new Error(`Spec not found: ${specSlug}`);
	}
	if (spec.rev !== expectedRev) {
		throw new Error(
			`Spec rev mismatch for '${specSlug}': expected ${expectedRev}, found ${spec.rev}. Re-run after updating the spec selection.`,
		);
	}

	const root = project.rootDir;
	const outDir = join(root, dir);
	await mkdir(outDir, { recursive: true });

	const filename = `${spec.slug}.md`;
	const absPath = join(outDir, filename);

	const rendered = renderSpecMarkdown(spec);
	const existing = await safeReadFile(absPath);
	if (existing !== rendered) {
		await writeFile(absPath, rendered, 'utf8');
		log.info('ralph.spec.materialized', {
			message: 'Materialized spec markdown',
			trace: { projectId },
			data: { specSlug, path: absPath, rev: spec.rev },
		});
	}

	return { spec, absPath };
}

async function safeReadFile(path: string): Promise<string | null> {
	try {
		return await readFile(path, 'utf8');
	} catch {
		return null;
	}
}

function renderSpecMarkdown(spec: SpecDocument): string {
	const lines: string[] = [];
	lines.push(`# ${spec.title}`);
	lines.push('');
	lines.push(`- **Slug:** ${spec.slug}`);
	lines.push(`- **Version:** ${spec.version}`);
	lines.push(`- **Rev:** ${spec.rev}`);
	lines.push('');
	lines.push('## Overview');
	lines.push('');
	lines.push(spec.overview || '');
	lines.push('');

	const sections = [...(spec.sections ?? [])].sort((a, b) => a.order - b.order);
	for (const section of sections) {
		lines.push(`## ${section.label} (${section.kind})`);
		lines.push('');
		const items = [...(section.items ?? [])].sort((a, b) => a.order - b.order);
		if (items.length === 0) {
			lines.push('_No items._');
			lines.push('');
			continue;
		}
		for (const item of items) {
			lines.push(`- **[${item.status}]** ${item.summary}`);
			if (item.body?.trim()) {
				// Indent body as nested markdown block
				const body = item.body.trim().split(/\r?\n/);
				for (const ln of body) {
					lines.push(`  ${ln}`);
				}
			}
			lines.push('');
		}
	}

	return `${lines.join('\n').trimEnd()}\n`;
}
