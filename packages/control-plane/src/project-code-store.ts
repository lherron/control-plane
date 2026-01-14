import { createHash, randomUUID } from 'node:crypto';
import type {
	ProjectCode,
	ProjectCodeResult,
	ProjectConfig,
	ProjectHookCode,
	ProjectId,
	ProjectSkillCode,
	ProjectToolCode,
} from '@lherron/shared';
import ts from 'typescript';
import type { HookCatalogStore } from './catalog/hook-catalog-store.js';
import type { SkillCatalogStore } from './catalog/skill-catalog-store.js';
import type { ToolCatalogStore } from './catalog/tool-catalog-store.js';
import type { IProjectRepository } from './repository-interfaces.js';
import { parseSkillFrontmatter, validateSkillFrontmatter } from './skills/frontmatter.js';

export type ProjectCodeCreateInput =
	| {
			kind: 'skill';
			name: string;
			description: string;
			markdown: string;
			skillId?: string;
			resources?: ProjectSkillCode['resources'];
			enabled?: boolean;
			priority?: number;
			actor?: string;
	  }
	| {
			kind: 'hook';
			name: string;
			events: string[];
			typescript: string;
			hookId?: string;
			enabled?: boolean;
			priority?: number;
			actor?: string;
	  }
	| {
			kind: 'tool';
			name: string;
			description: string;
			schema: Record<string, unknown>;
			typescript: string;
			toolId?: string;
			enabled?: boolean;
			priority?: number;
			actor?: string;
	  };

export type ProjectCodeUpdateInput = Partial<{
	name: string;
	description: string;
	markdown: string;
	events: string[];
	typescript: string;
	schema: Record<string, unknown>;
	skillId: string;
	hookId: string;
	toolId: string;
	resources: ProjectSkillCode['resources'];
	enabled: boolean;
	priority: number;
	actor: string;
}>;

function hashContent(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

function ensureNonEmpty(value: string, field: string): void {
	if (!value || value.trim().length === 0) {
		throw new Error(`${field} is required`);
	}
}

function validateTypeScript(source: string): void {
	const result = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.ESNext,
			target: ts.ScriptTarget.ES2022,
		},
		reportDiagnostics: true,
	});
	const diagnostics = result.diagnostics ?? [];
	const errors = diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
	if (errors.length === 0) return;
	const [first] = errors;
	const message = ts.flattenDiagnosticMessageText(first.messageText, '\n');
	if (first.file && typeof first.start === 'number') {
		const { line, character } = first.file.getLineAndCharacterOfPosition(first.start);
		throw new Error(`TypeScript error at ${line + 1}:${character + 1} - ${message}`);
	}
	throw new Error(`TypeScript error: ${message}`);
}

function ensureProject(project?: ProjectConfig): ProjectConfig {
	if (!project) throw new Error('project not found');
	return project;
}

function normalizeName(name: string): string {
	return name.trim().toLowerCase();
}

function ensureUniqueName(
	project: ProjectConfig,
	kind: ProjectCode['kind'],
	name: string,
	enabled: boolean,
	codeId?: string,
): void {
	if (!enabled) return;
	const normalized = normalizeName(name);
	const candidates =
		kind === 'skill'
			? project.code.skills
			: kind === 'hook'
				? project.code.hooks
				: project.code.tools;
	for (const existing of candidates) {
		if (existing.codeId === codeId) continue;
		if (!existing.enabled) continue;
		if (normalizeName(existing.name) === normalized) {
			throw new Error(`duplicate ${kind} name: ${name}`);
		}
	}
}

function updateProjectCode(project: ProjectConfig, code: ProjectCode): ProjectConfig {
	const next = {
		skills:
			code.kind === 'skill'
				? project.code.skills.map((item) => (item.codeId === code.codeId ? code : item))
				: project.code.skills,
		hooks:
			code.kind === 'hook'
				? project.code.hooks.map((item) => (item.codeId === code.codeId ? code : item))
				: project.code.hooks,
		tools:
			code.kind === 'tool'
				? project.code.tools.map((item) => (item.codeId === code.codeId ? code : item))
				: project.code.tools,
	};
	return { ...project, code: next };
}

function findCode(project: ProjectConfig, codeId: string): ProjectCode | undefined {
	return (
		project.code.skills.find((item) => item.codeId === codeId) ??
		project.code.hooks.find((item) => item.codeId === codeId) ??
		project.code.tools.find((item) => item.codeId === codeId)
	);
}

export class ProjectCodeStore {
	constructor(
		private readonly registry: IProjectRepository,
		private readonly catalogs: {
			skills: SkillCatalogStore;
			hooks: HookCatalogStore;
			tools: ToolCatalogStore;
		},
	) {}

	list(projectId: ProjectId): ProjectConfig['code'] {
		const project = ensureProject(this.registry.getProject(projectId));
		return project.code;
	}

	get(projectId: ProjectId, codeId: string): ProjectCode | undefined {
		const project = ensureProject(this.registry.getProject(projectId));
		return findCode(project, codeId);
	}

	async create(projectId: ProjectId, input: ProjectCodeCreateInput): Promise<ProjectCodeResult> {
		const project = ensureProject(this.registry.getProject(projectId));
		const now = Date.now();
		const actor = input.actor ?? 'system';

		let code: ProjectCode;
		if (input.kind === 'skill') {
			ensureNonEmpty(input.name, 'name');
			ensureNonEmpty(input.description, 'description');
			ensureNonEmpty(input.markdown, 'markdown');
			const parsed = parseSkillFrontmatter(input.markdown);
			validateSkillFrontmatter(parsed, { expectedName: input.name });
			if (parsed.description && parsed.description !== input.description) {
				throw new Error('skill frontmatter description must match description field');
			}
			const normalizedName = parsed.name ?? input.name;
			const normalizedDescription = parsed.description ?? input.description;
			ensureUniqueName(project, 'skill', normalizedName, input.enabled ?? true);
			code = {
				kind: 'skill',
				codeId: randomUUID(),
				name: normalizedName,
				description: normalizedDescription,
				markdown: input.markdown,
				frontmatter: parsed.frontmatter,
				resources: input.resources,
				contentHash: hashContent(input.markdown),
				skillId: input.skillId,
				enabled: input.enabled ?? true,
				priority: input.priority ?? 100,
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			};
			if (code.skillId) {
				await this.catalogs.skills.writeMarkdown(code.skillId, code.markdown);
			}
			project.code.skills.push(code);
		} else if (input.kind === 'hook') {
			ensureNonEmpty(input.name, 'name');
			if (!input.events?.length) throw new Error('events are required');
			ensureNonEmpty(input.typescript, 'typescript');
			validateTypeScript(input.typescript);
			ensureUniqueName(project, 'hook', input.name, input.enabled ?? true);
			code = {
				kind: 'hook',
				codeId: randomUUID(),
				name: input.name,
				events: input.events,
				typescript: input.typescript,
				contentHash: hashContent(input.typescript),
				hookId: input.hookId,
				enabled: input.enabled ?? true,
				priority: input.priority ?? 100,
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			};
			if (code.hookId) {
				await this.catalogs.hooks.writeHook({
					hookId: code.hookId,
					name: code.name,
					events: code.events,
					typescript: code.typescript,
				});
			}
			project.code.hooks.push(code);
		} else {
			ensureNonEmpty(input.name, 'name');
			ensureNonEmpty(input.description, 'description');
			if (!input.schema) throw new Error('schema is required');
			ensureNonEmpty(input.typescript, 'typescript');
			validateTypeScript(input.typescript);
			ensureUniqueName(project, 'tool', input.name, input.enabled ?? true);
			code = {
				kind: 'tool',
				codeId: randomUUID(),
				name: input.name,
				description: input.description,
				schema: input.schema,
				typescript: input.typescript,
				contentHash: hashContent(input.typescript),
				toolId: input.toolId,
				enabled: input.enabled ?? true,
				priority: input.priority ?? 100,
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			};
			if (code.toolId) {
				await this.catalogs.tools.writeTool({
					toolId: code.toolId,
					name: code.name,
					description: code.description,
					schema: code.schema,
					typescript: code.typescript,
				});
			}
			project.code.tools.push(code);
		}

		this.registry.updateProject(projectId, { code: project.code });

		return {
			success: true,
			codeId: code.codeId,
			contentHash: code.contentHash,
			compiled: code.kind !== 'skill',
		};
	}

	async update(
		projectId: ProjectId,
		codeId: string,
		updates: ProjectCodeUpdateInput,
	): Promise<ProjectCodeResult> {
		const project = ensureProject(this.registry.getProject(projectId));
		const existing = findCode(project, codeId);
		if (!existing) throw new Error('code not found');
		const now = Date.now();
		const actor = updates.actor ?? 'system';

		let updated: ProjectCode;
		if (existing.kind === 'skill') {
			const markdown = updates.markdown ?? existing.markdown;
			ensureNonEmpty(markdown, 'markdown');
			const parsed = parseSkillFrontmatter(markdown);
			const expectedName = updates.name ?? existing.name;
			validateSkillFrontmatter(parsed, { expectedName });
			const frontName = parsed.name ?? expectedName;
			const frontDescription = parsed.description ?? updates.description ?? existing.description;
			if (updates.name && parsed.name && updates.name !== parsed.name) {
				throw new Error('skill frontmatter name must match name field');
			}
			if (updates.description && parsed.description && updates.description !== parsed.description) {
				throw new Error('skill frontmatter description must match description field');
			}
			if (updates.skillId && existing.skillId && updates.skillId !== existing.skillId) {
				throw new Error('skillId cannot be changed');
			}
			if (updates.skillId && !existing.skillId) {
				// Allow promotion from inline to catalog-backed.
			}
			const skillId = updates.skillId ?? existing.skillId;
			ensureUniqueName(
				project,
				'skill',
				frontName,
				updates.enabled ?? existing.enabled,
				existing.codeId,
			);
			updated = {
				...existing,
				name: frontName,
				description: frontDescription,
				markdown,
				frontmatter: parsed.frontmatter,
				resources: updates.resources ?? existing.resources,
				contentHash: hashContent(markdown),
				skillId,
				enabled: updates.enabled ?? existing.enabled,
				priority: updates.priority ?? existing.priority,
				updatedAt: now,
				updatedBy: actor,
			};
			if (skillId) {
				await this.catalogs.skills.writeMarkdown(skillId, markdown);
			}
		} else if (existing.kind === 'hook') {
			const typescript = updates.typescript ?? existing.typescript;
			validateTypeScript(typescript);
			if (updates.hookId && existing.hookId && updates.hookId !== existing.hookId) {
				throw new Error('hookId cannot be changed');
			}
			if (updates.hookId && !existing.hookId) {
				// Allow promotion from inline to catalog-backed.
			}
			const hookId = updates.hookId ?? existing.hookId;
			ensureUniqueName(
				project,
				'hook',
				updates.name ?? existing.name,
				updates.enabled ?? existing.enabled,
				existing.codeId,
			);
			updated = {
				...existing,
				name: updates.name ?? existing.name,
				events: updates.events ?? existing.events,
				typescript,
				contentHash: hashContent(typescript),
				hookId,
				enabled: updates.enabled ?? existing.enabled,
				priority: updates.priority ?? existing.priority,
				updatedAt: now,
				updatedBy: actor,
			};
			if (hookId) {
				await this.catalogs.hooks.writeHook({
					hookId,
					name: updated.name,
					events: updated.events,
					typescript,
				});
			}
		} else {
			const typescript = updates.typescript ?? existing.typescript;
			validateTypeScript(typescript);
			if (updates.toolId && existing.toolId && updates.toolId !== existing.toolId) {
				throw new Error('toolId cannot be changed');
			}
			if (updates.toolId && !existing.toolId) {
				// Allow promotion from inline to catalog-backed.
			}
			const toolId = updates.toolId ?? existing.toolId;
			ensureUniqueName(
				project,
				'tool',
				updates.name ?? existing.name,
				updates.enabled ?? existing.enabled,
				existing.codeId,
			);
			updated = {
				...existing,
				name: updates.name ?? existing.name,
				description: updates.description ?? existing.description,
				schema: updates.schema ?? existing.schema,
				typescript,
				contentHash: hashContent(typescript),
				toolId,
				enabled: updates.enabled ?? existing.enabled,
				priority: updates.priority ?? existing.priority,
				updatedAt: now,
				updatedBy: actor,
			};
			if (toolId) {
				await this.catalogs.tools.writeTool({
					toolId,
					name: updated.name,
					description: updated.description,
					schema: updated.schema,
					typescript,
				});
			}
		}

		const updatedProject = updateProjectCode(project, updated);
		this.registry.updateProject(projectId, { code: updatedProject.code });

		return {
			success: true,
			codeId: updated.codeId,
			contentHash: updated.contentHash,
			compiled: updated.kind !== 'skill',
		};
	}

	delete(projectId: ProjectId, codeId: string): { success: boolean } {
		const project = ensureProject(this.registry.getProject(projectId));
		const before = project.code;
		const next = {
			skills: before.skills.filter((item) => item.codeId !== codeId),
			hooks: before.hooks.filter((item) => item.codeId !== codeId),
			tools: before.tools.filter((item) => item.codeId !== codeId),
		};
		if (
			next.skills.length === before.skills.length &&
			next.hooks.length === before.hooks.length &&
			next.tools.length === before.tools.length
		) {
			throw new Error('code not found');
		}
		this.registry.updateProject(projectId, { code: next });
		return { success: true };
	}

	setEnabled(projectId: ProjectId, codeId: string, enabled: boolean): { success: boolean } {
		const project = ensureProject(this.registry.getProject(projectId));
		const existing = findCode(project, codeId);
		if (!existing) throw new Error('code not found');
		ensureUniqueName(project, existing.kind, existing.name, enabled, existing.codeId);
		const updated = { ...existing, enabled, updatedAt: Date.now(), updatedBy: 'system' };
		const updatedProject = updateProjectCode(project, updated);
		this.registry.updateProject(projectId, { code: updatedProject.code });
		return { success: true };
	}
}
