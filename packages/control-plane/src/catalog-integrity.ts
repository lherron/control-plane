import type { ProjectId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { HookCatalogStore } from './catalog/hook-catalog-store.js';
import type { SkillCatalogStore } from './catalog/skill-catalog-store.js';
import type { ToolCatalogStore } from './catalog/tool-catalog-store.js';
import type { ProjectRegistry } from './registry.js';

export interface IntegrityIssue {
	code: string;
	message: string;
}

export interface CatalogIntegrityResult {
	projectId: ProjectId;
	issues: IntegrityIssue[];
}

const log = createLogger({ component: 'control-plane' });

function normalizeName(name: string): string {
	return name.trim().toLowerCase();
}

function findDuplicates(entries: { name: string; enabled: boolean }[]): string[] {
	const seen = new Set<string>();
	const dupes = new Set<string>();
	for (const entry of entries) {
		if (!entry.enabled) continue;
		const normalized = normalizeName(entry.name);
		if (seen.has(normalized)) dupes.add(entry.name);
		else seen.add(normalized);
	}
	return [...dupes.values()];
}

export class CatalogIntegrityChecker {
	constructor(
		private readonly registry: ProjectRegistry,
		private readonly catalogs: {
			skills: SkillCatalogStore;
			hooks: HookCatalogStore;
			tools: ToolCatalogStore;
		},
	) {}

	async checkProject(projectId: ProjectId): Promise<CatalogIntegrityResult> {
		const project = this.registry.getProject(projectId);
		if (!project) throw new Error('project not found');
		const issues: IntegrityIssue[] = [];

		const skillDupes = findDuplicates(project.code.skills);
		for (const name of skillDupes) {
			issues.push({
				code: 'duplicate-skill-name',
				message: `duplicate enabled skill name: ${name}`,
			});
		}

		const hookDupes = findDuplicates(project.code.hooks);
		for (const name of hookDupes) {
			issues.push({
				code: 'duplicate-hook-name',
				message: `duplicate enabled hook name: ${name}`,
			});
		}

		const toolDupes = findDuplicates(project.code.tools);
		for (const name of toolDupes) {
			issues.push({
				code: 'duplicate-tool-name',
				message: `duplicate enabled tool name: ${name}`,
			});
		}

		for (const skill of project.code.skills) {
			if (!skill.skillId) continue;
			const exists = await this.catalogs.skills.hasSkill(skill.skillId);
			if (!exists) {
				issues.push({
					code: 'dangling-skill-ref',
					message: `skill catalog not found: ${skill.skillId}`,
				});
			}
		}

		for (const hook of project.code.hooks) {
			if (!hook.hookId) continue;
			const exists = await this.catalogs.hooks.hasHook(hook.hookId);
			if (!exists) {
				issues.push({
					code: 'dangling-hook-ref',
					message: `hook catalog not found: ${hook.hookId}`,
				});
			}
		}

		for (const tool of project.code.tools) {
			if (!tool.toolId) continue;
			const exists = await this.catalogs.tools.hasTool(tool.toolId);
			if (!exists) {
				issues.push({
					code: 'dangling-tool-ref',
					message: `tool catalog not found: ${tool.toolId}`,
				});
			}
		}

		return { projectId, issues };
	}

	async checkAll(): Promise<CatalogIntegrityResult[]> {
		const results: CatalogIntegrityResult[] = [];
		for (const project of this.registry.listProjects()) {
			results.push(await this.checkProject(project.projectId));
		}
		return results;
	}

	async logWarnings(): Promise<void> {
		const results = await this.checkAll();
		for (const result of results) {
			for (const issue of result.issues) {
				log.warn(`[${result.projectId}] ${issue.message}`);
			}
		}
	}
}
