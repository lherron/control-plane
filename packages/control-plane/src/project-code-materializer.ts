import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve as resolvePath } from 'node:path';
import type {
	MaterializedManifestEntry,
	MaterializedManifestEntryBase,
	ProjectCode,
	ProjectConfig,
	ProjectId,
	ProjectMaterializedManifest,
	ProjectSkillResource,
} from '@lherron/shared';
import type { HookCatalogStore } from './catalog/hook-catalog-store.js';
import type { SkillCatalogStore } from './catalog/skill-catalog-store.js';
import type { ToolCatalogStore } from './catalog/tool-catalog-store.js';
import { atomicWriteJson } from './fs.js';
import type { ProjectCodeStore, ProjectCodeUpdateInput } from './project-code-store.js';
import type { IProjectRepository } from './repository-interfaces.js';
import { parseSkillFrontmatter } from './skills/frontmatter.js';

export interface MaterializeOptions {
	outputDir?: string;
	clean?: boolean;
}

export interface DematerializeOptions {
	inputDir?: string;
	deleteMissing?: boolean;
	actor?: string;
}

export interface DematerializeResult {
	projectId: ProjectId;
	manifestPath: string;
	created: string[];
	updated: string[];
	deleted: string[];
	unchanged: string[];
	systemPromptUpdated: boolean;
}

function hashContent(content: string): string {
	return createHash('sha256').update(content).digest('hex');
}

function slugify(input: string): string {
	return input
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.replace(/-{2,}/g, '-');
}

function ensureUniqueSlug(slug: string, used: Set<string>, fallback: string): string {
	let candidate = slug || fallback;
	if (!candidate) candidate = fallback || 'entry';
	if (!used.has(candidate)) {
		used.add(candidate);
		return candidate;
	}
	let suffix = 2;
	while (used.has(`${candidate}-${suffix}`)) suffix += 1;
	const unique = `${candidate}-${suffix}`;
	used.add(unique);
	return unique;
}

function resolveMaterializedDir(project: ProjectConfig, dir?: string): string {
	const base = dir
		? dir.startsWith('.') || !dir.startsWith('/')
			? resolvePath(project.rootDir, dir)
			: dir
		: join(project.rootDir, 'materialized');
	return base;
}

async function pathExists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function listFiles(dir: string, ext: string): Promise<string[]> {
	try {
		const entries = await readdir(dir, { withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile() && entry.name.endsWith(ext))
			.map((entry) => join(dir, entry.name));
	} catch {
		return [];
	}
}

async function listSkillFiles(dir: string): Promise<string[]> {
	try {
		const entries = await readdir(dir, { withFileTypes: true });
		const files: string[] = [];
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const skillPath = join(dir, entry.name, 'SKILL.md');
			if (await pathExists(skillPath)) files.push(skillPath);
		}
		return files;
	} catch {
		return [];
	}
}

async function listFilesRecursive(dir: string): Promise<string[]> {
	const results: string[] = [];
	const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const fullPath = join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...(await listFilesRecursive(fullPath)));
		} else if (entry.isFile()) {
			results.push(fullPath);
		}
	}
	return results;
}

async function scanSkillResources(skillDir: string): Promise<ProjectSkillResource[]> {
	const files = await listFilesRecursive(skillDir);
	const resources: ProjectSkillResource[] = [];
	for (const file of files) {
		const rel = relative(skillDir, file).replace(/\\/g, '/');
		if (rel === 'SKILL.md') continue;
		const content = await readFile(file);
		const stats = await stat(file);
		resources.push({
			path: rel,
			contentHash: createHash('sha256').update(content).digest('hex'),
			sizeBytes: stats.size,
			lastUpdatedAt: stats.mtimeMs,
		});
	}
	return resources;
}

function determineCatalogPromotion(
	entry: MaterializedManifestEntry,
	existing: ProjectCode,
	resources?: ProjectSkillResource[],
): { skillId?: string; hookId?: string; toolId?: string } | undefined {
	if (entry.origin !== 'catalog' && (!resources || resources.length === 0)) return undefined;
	if (existing.kind === 'skill' && entry.kind === 'skill') {
		if (existing.skillId) return undefined;
		return { skillId: entry.catalogId ?? randomUUID() };
	}
	if (existing.kind === 'hook' && entry.kind === 'hook') {
		if (existing.hookId) return undefined;
		return { hookId: entry.catalogId ?? randomUUID() };
	}
	if (existing.kind === 'tool' && entry.kind === 'tool') {
		if (existing.toolId) return undefined;
		return { toolId: entry.catalogId ?? randomUUID() };
	}
	return undefined;
}

export class ProjectCodeMaterializer {
	constructor(
		private readonly registry: IProjectRepository,
		private readonly codeStore: ProjectCodeStore,
		private readonly catalogs: {
			skills: SkillCatalogStore;
			hooks: HookCatalogStore;
			tools: ToolCatalogStore;
		},
	) {}

	async materialize(
		projectId: ProjectId,
		options: MaterializeOptions = {},
	): Promise<ProjectMaterializedManifest> {
		const project = this.registry.getProject(projectId);
		if (!project) throw new Error('project not found');

		const outputDir = resolveMaterializedDir(project, options.outputDir);
		const manifestPath = join(outputDir, 'manifest.json');

		const existingManifest = await this.readManifest(manifestPath);

		const usedSkillDirs = new Set<string>();
		const usedHookFiles = new Set<string>();
		const usedToolFiles = new Set<string>();
		const now = Date.now();

		const entries: MaterializedManifestEntry[] = [];

		for (const skill of project.code.skills) {
			const safeName = ensureUniqueSlug(
				slugify(skill.name || `skill-${skill.codeId}`),
				usedSkillDirs,
				`skill-${skill.codeId.slice(0, 8)}`,
			);
			const relativePath = join('skills', safeName, 'SKILL.md');
			const filePath = join(outputDir, relativePath);
			let markdown = skill.markdown;
			const skillOutputDir = join(outputDir, 'skills', safeName);
			if (skill.skillId) {
				markdown = await this.catalogs.skills.readMarkdown(skill.skillId);
				await rm(skillOutputDir, { recursive: true, force: true });
				await mkdir(skillOutputDir, { recursive: true });
				await this.catalogs.skills.copyToDir(skill.skillId, skillOutputDir);
			} else {
				await mkdir(dirname(filePath), { recursive: true });
				await writeFile(filePath, markdown, 'utf8');
			}
			entries.push({
				codeId: skill.codeId,
				kind: 'skill',
				name: skill.name,
				description: skill.description,
				path: relativePath,
				contentHash: hashContent(markdown),
				enabled: skill.enabled,
				priority: skill.priority,
				lastMaterializedAt: now,
				origin: skill.skillId ? 'catalog' : 'inline',
				catalogId: skill.skillId,
				spaceLocal: !skill.skillId,
			});
		}

		for (const hook of project.code.hooks) {
			const baseName = ensureUniqueSlug(
				slugify(hook.name || `hook-${hook.codeId}`),
				usedHookFiles,
				`hook-${hook.codeId.slice(0, 8)}`,
			);
			const relativePath = join('hooks', `${baseName}.ts`);
			const filePath = join(outputDir, relativePath);
			await mkdir(dirname(filePath), { recursive: true });
			const typescript = hook.hookId
				? (await this.catalogs.hooks.readHook(hook.hookId)).typescript
				: hook.typescript;
			await writeFile(filePath, typescript, 'utf8');
			entries.push({
				codeId: hook.codeId,
				kind: 'hook',
				name: hook.name,
				events: hook.events,
				path: relativePath,
				contentHash: hashContent(typescript),
				enabled: hook.enabled,
				priority: hook.priority,
				lastMaterializedAt: now,
				origin: hook.hookId ? 'catalog' : 'inline',
				catalogId: hook.hookId,
				spaceLocal: !hook.hookId,
			});
		}

		for (const tool of project.code.tools) {
			const baseName = ensureUniqueSlug(
				slugify(tool.name || `tool-${tool.codeId}`),
				usedToolFiles,
				`tool-${tool.codeId.slice(0, 8)}`,
			);
			const relativePath = join('tools', `${baseName}.ts`);
			const filePath = join(outputDir, relativePath);
			await mkdir(dirname(filePath), { recursive: true });
			const typescript = tool.toolId
				? (await this.catalogs.tools.readTool(tool.toolId)).typescript
				: tool.typescript;
			await writeFile(filePath, typescript, 'utf8');
			entries.push({
				codeId: tool.codeId,
				kind: 'tool',
				name: tool.name,
				description: tool.description,
				schema: tool.schema,
				path: relativePath,
				contentHash: hashContent(typescript),
				enabled: tool.enabled,
				priority: tool.priority,
				lastMaterializedAt: now,
				origin: tool.toolId ? 'catalog' : 'inline',
				catalogId: tool.toolId,
				spaceLocal: !tool.toolId,
			});
		}

		const systemPrompt =
			project.sessionBackend?.kind === 'pi' ? project.sessionBackend.systemPrompt : undefined;
		let systemPromptHash: string | undefined;
		if (systemPrompt) {
			const promptPath = join(outputDir, 'system-prompt.md');
			await mkdir(dirname(promptPath), { recursive: true });
			await writeFile(promptPath, systemPrompt, 'utf8');
			systemPromptHash = hashContent(systemPrompt);
		} else if (await pathExists(join(outputDir, 'system-prompt.md'))) {
			await rm(join(outputDir, 'system-prompt.md'), { force: true });
		}

		const manifest: ProjectMaterializedManifest = {
			version: 1,
			projectId,
			spaceId: projectId,
			generatedAt: now,
			entries: entries.sort(sortEntries),
			...(systemPromptHash ? { systemPromptHash } : {}),
		};

		await mkdir(outputDir, { recursive: true });
		atomicWriteJson(manifestPath, manifest);

		if (options.clean ?? true) {
			await this.removeStaleEntries(outputDir, existingManifest, manifest);
		}

		return manifest;
	}

	async dematerialize(
		projectId: ProjectId,
		options: DematerializeOptions = {},
	): Promise<DematerializeResult> {
		const project = this.registry.getProject(projectId);
		if (!project) throw new Error('project not found');

		const inputDir = resolveMaterializedDir(project, options.inputDir);
		const manifestPath = join(inputDir, 'manifest.json');
		const manifest = await this.readManifest(manifestPath);
		if (!manifest) throw new Error('manifest not found');
		const deleteMissing = options.deleteMissing ?? true;
		const actor = options.actor ?? 'materialize';

		const created: string[] = [];
		const updated: string[] = [];
		const deleted: string[] = [];
		const unchanged: string[] = [];
		const nextEntries: MaterializedManifestEntry[] = [];
		const now = Date.now();

		const entriesByPath = new Map(manifest.entries.map((entry) => [entry.path, entry]));

		for (const entry of manifest.entries) {
			const filePath = join(inputDir, entry.path);
			const exists = await pathExists(filePath);
			if (!exists) {
				if (deleteMissing) {
					try {
						this.codeStore.delete(projectId, entry.codeId);
						deleted.push(entry.codeId);
					} catch {
						// ignore missing
					}
				}
				continue;
			}

			const content = await readFile(filePath, 'utf8');
			const skillDir = entry.kind === 'skill' ? dirname(filePath) : undefined;
			const resources =
				entry.kind === 'skill' && skillDir ? await scanSkillResources(skillDir) : undefined;
			const existing = this.codeStore.get(projectId, entry.codeId);
			if (!existing) {
				const createdId = await this.createFromEntry(
					projectId,
					entry,
					content,
					actor,
					resources,
					skillDir,
					deleteMissing,
				);
				created.push(createdId);
				const createdCode = this.codeStore.get(projectId, createdId);
				const catalogId =
					createdCode?.kind === 'skill'
						? createdCode.skillId
						: createdCode?.kind === 'hook'
							? createdCode.hookId
							: createdCode?.kind === 'tool'
								? createdCode.toolId
								: undefined;
				nextEntries.push({
					...entry,
					codeId: createdId,
					contentHash: hashContent(content),
					lastMaterializedAt: now,
					origin: catalogId ? 'catalog' : 'inline',
					catalogId,
					spaceLocal: !catalogId,
				});
				continue;
			}

			const catalogPromotion = determineCatalogPromotion(entry, existing, resources);
			const update = this.buildUpdatePayload(
				entry,
				existing,
				content,
				actor,
				resources,
				catalogPromotion,
			);
			if (update) {
				await this.codeStore.update(projectId, entry.codeId, update);
				updated.push(entry.codeId);
			} else {
				unchanged.push(entry.codeId);
			}

			if (existing.kind === 'skill' && skillDir) {
				const skillId = update?.skillId ?? existing.skillId;
				if (skillId) {
					await this.catalogs.skills.syncFromDir(skillId, skillDir, { deleteMissing });
				}
			}

			const parsed = entry.kind === 'skill' ? parseSkillFrontmatter(content) : {};
			const catalogId =
				existing.kind === 'skill'
					? existing.skillId
					: existing.kind === 'hook'
						? existing.hookId
						: existing.toolId;
			const nextEntry: MaterializedManifestEntry = {
				...entry,
				...(parsed.name ? { name: parsed.name } : {}),
				...(parsed.description ? { description: parsed.description } : {}),
				contentHash: hashContent(content),
				lastMaterializedAt: now,
				origin: catalogId ? 'catalog' : 'inline',
				catalogId,
				spaceLocal: !catalogId,
			};
			nextEntries.push(nextEntry);
		}

		const newEntries = await this.createFromNewFiles(projectId, inputDir, entriesByPath, actor);
		for (const entry of newEntries) {
			created.push(entry.codeId);
			nextEntries.push({ ...entry, lastMaterializedAt: now });
		}

		let systemPromptUpdated = false;
		const promptPath = join(inputDir, 'system-prompt.md');
		const promptExists = await pathExists(promptPath);
		if (project.sessionBackend?.kind === 'pi') {
			const current = project.sessionBackend.systemPrompt;
			if (promptExists) {
				const promptContent = await readFile(promptPath, 'utf8');
				if (current !== promptContent) {
					this.registry.updateProject(projectId, {
						sessionBackend: { ...project.sessionBackend, systemPrompt: promptContent },
					});
					systemPromptUpdated = true;
				}
			} else if (current !== undefined && deleteMissing) {
				const { systemPrompt, ...rest } = project.sessionBackend;
				this.registry.updateProject(projectId, {
					sessionBackend: { ...rest },
				});
				systemPromptUpdated = true;
			}
		}

		const nextManifest: ProjectMaterializedManifest = {
			...manifest,
			generatedAt: now,
			entries: nextEntries.sort(sortEntries),
			...(promptExists
				? { systemPromptHash: hashContent(await readFile(promptPath, 'utf8')) }
				: {}),
		};
		atomicWriteJson(manifestPath, nextManifest);

		return {
			projectId,
			manifestPath,
			created,
			updated,
			deleted,
			unchanged,
			systemPromptUpdated,
		};
	}

	private async createFromEntry(
		projectId: ProjectId,
		entry: MaterializedManifestEntry,
		content: string,
		actor: string,
		resources?: ProjectSkillResource[],
		skillDir?: string,
		deleteMissing?: boolean,
	): Promise<string> {
		if (entry.kind === 'skill') {
			const parsed = parseSkillFrontmatter(content);
			const name = parsed.name ?? entry.name ?? `skill-${randomUUID().slice(0, 8)}`;
			const description = parsed.description ?? entry.description ?? 'Skill';
			const shouldCatalog = entry.origin === 'catalog' || (resources && resources.length > 0);
			const skillId = entry.catalogId ?? (shouldCatalog ? randomUUID() : undefined);
			const result = await this.codeStore.create(projectId, {
				kind: 'skill',
				name,
				description,
				markdown: content,
				skillId,
				resources,
				enabled: entry.enabled,
				priority: entry.priority,
				actor,
			});
			if (skillId && skillDir) {
				await this.catalogs.skills.syncFromDir(skillId, skillDir, {
					deleteMissing: deleteMissing ?? true,
				});
			}
			return result.codeId;
		}
		if (entry.kind === 'hook') {
			const hookId = entry.catalogId ?? (entry.origin === 'catalog' ? randomUUID() : undefined);
			const result = await this.codeStore.create(projectId, {
				kind: 'hook',
				name: entry.name ?? `hook-${randomUUID().slice(0, 8)}`,
				events: entry.events ?? ['*'],
				typescript: content,
				hookId,
				enabled: entry.enabled,
				priority: entry.priority,
				actor,
			});
			return result.codeId;
		}
		const toolId = entry.catalogId ?? (entry.origin === 'catalog' ? randomUUID() : undefined);
		const result = await this.codeStore.create(projectId, {
			kind: 'tool',
			name: entry.name ?? `tool-${randomUUID().slice(0, 8)}`,
			description: entry.description ?? 'Tool',
			schema: entry.schema ?? { type: 'object', properties: {}, required: [] },
			typescript: content,
			toolId,
			enabled: entry.enabled,
			priority: entry.priority,
			actor,
		});
		return result.codeId;
	}

	private buildUpdatePayload(
		entry: MaterializedManifestEntry,
		existing: ProjectCode,
		content: string,
		actor: string,
		resources?: ProjectSkillResource[],
		catalogPromotion?: { skillId?: string; hookId?: string; toolId?: string },
	): ProjectCodeUpdateInput | null {
		const updates: ProjectCodeUpdateInput = { actor };
		let changed = false;

		if (catalogPromotion?.skillId) {
			updates.skillId = catalogPromotion.skillId;
			changed = true;
		}
		if (catalogPromotion?.hookId) {
			updates.hookId = catalogPromotion.hookId;
			changed = true;
		}
		if (catalogPromotion?.toolId) {
			updates.toolId = catalogPromotion.toolId;
			changed = true;
		}

		if (entry.name && entry.name !== existing.name) {
			updates.name = entry.name;
			changed = true;
		}
		if (entry.enabled !== undefined && entry.enabled !== existing.enabled) {
			updates.enabled = entry.enabled;
			changed = true;
		}
		if (entry.priority !== undefined && entry.priority !== existing.priority) {
			updates.priority = entry.priority;
			changed = true;
		}

		if (existing.kind === 'skill' && entry.kind === 'skill') {
			if (content !== existing.markdown) {
				updates.markdown = content;
				changed = true;
			}
			const parsed = parseSkillFrontmatter(content);
			const nextDescription = parsed.description ?? entry.description;
			if (nextDescription && nextDescription !== existing.description) {
				updates.description = nextDescription;
				changed = true;
			}
			if (parsed.name && parsed.name !== existing.name) {
				updates.name = parsed.name;
				changed = true;
			}
			if (resources) {
				const nextSerialized = JSON.stringify(resources);
				const currentSerialized = JSON.stringify(existing.resources ?? []);
				if (nextSerialized !== currentSerialized) {
					updates.resources = resources;
					changed = true;
				}
			}
		} else if (existing.kind === 'hook' && entry.kind === 'hook') {
			if (content !== existing.typescript) {
				updates.typescript = content;
				changed = true;
			}
			if (entry.events && JSON.stringify(entry.events) !== JSON.stringify(existing.events)) {
				updates.events = entry.events;
				changed = true;
			}
		} else if (existing.kind === 'tool' && entry.kind === 'tool') {
			if (content !== existing.typescript) {
				updates.typescript = content;
				changed = true;
			}
			if (entry.description && entry.description !== existing.description) {
				updates.description = entry.description;
				changed = true;
			}
			if (entry.schema && JSON.stringify(entry.schema) !== JSON.stringify(existing.schema)) {
				updates.schema = entry.schema;
				changed = true;
			}
		}

		return changed ? updates : null;
	}

	private async createFromNewFiles(
		projectId: ProjectId,
		inputDir: string,
		entriesByPath: Map<string, MaterializedManifestEntry>,
		actor: string,
	): Promise<MaterializedManifestEntry[]> {
		const newEntries: MaterializedManifestEntry[] = [];
		const skillFiles = await listSkillFiles(join(inputDir, 'skills'));
		for (const filePath of skillFiles) {
			const relativePath = join('skills', basename(dirname(filePath)), 'SKILL.md');
			if (entriesByPath.has(relativePath)) continue;
			const content = await readFile(filePath, 'utf8');
			const parsed = parseSkillFrontmatter(content);
			const name = parsed.name ?? basename(dirname(filePath));
			const description = parsed.description ?? 'Skill';
			const skillId = randomUUID();
			const resources = await scanSkillResources(dirname(filePath));
			const result = await this.codeStore.create(projectId, {
				kind: 'skill',
				name,
				description,
				markdown: content,
				skillId,
				resources,
				enabled: true,
				priority: 100,
				actor,
			});
			await this.catalogs.skills.syncFromDir(skillId, dirname(filePath), { deleteMissing: true });
			newEntries.push({
				codeId: result.codeId,
				kind: 'skill',
				name,
				description,
				path: relativePath,
				contentHash: hashContent(content),
				enabled: true,
				priority: 100,
				lastMaterializedAt: Date.now(),
				origin: 'catalog',
				catalogId: skillId,
				spaceLocal: false,
			});
		}

		const hookFiles = await listFiles(join(inputDir, 'hooks'), '.ts');
		for (const filePath of hookFiles) {
			const relativePath = join('hooks', basename(filePath));
			if (entriesByPath.has(relativePath)) continue;
			const content = await readFile(filePath, 'utf8');
			const name = basename(filePath, extname(filePath));
			const hookId = randomUUID();
			const result = await this.codeStore.create(projectId, {
				kind: 'hook',
				name,
				events: ['*'],
				typescript: content,
				hookId,
				enabled: true,
				priority: 100,
				actor,
			});
			newEntries.push({
				codeId: result.codeId,
				kind: 'hook',
				name,
				events: ['*'],
				path: relativePath,
				contentHash: hashContent(content),
				enabled: true,
				priority: 100,
				lastMaterializedAt: Date.now(),
				origin: 'catalog',
				catalogId: hookId,
				spaceLocal: false,
			});
		}

		const toolFiles = await listFiles(join(inputDir, 'tools'), '.ts');
		for (const filePath of toolFiles) {
			const relativePath = join('tools', basename(filePath));
			if (entriesByPath.has(relativePath)) continue;
			const content = await readFile(filePath, 'utf8');
			const name = basename(filePath, extname(filePath));
			const toolId = randomUUID();
			const result = await this.codeStore.create(projectId, {
				kind: 'tool',
				name,
				description: 'Tool',
				schema: { type: 'object', properties: {}, required: [] },
				typescript: content,
				toolId,
				enabled: true,
				priority: 100,
				actor,
			});
			newEntries.push({
				codeId: result.codeId,
				kind: 'tool',
				name,
				description: 'Tool',
				schema: { type: 'object', properties: {}, required: [] },
				path: relativePath,
				contentHash: hashContent(content),
				enabled: true,
				priority: 100,
				lastMaterializedAt: Date.now(),
				origin: 'catalog',
				catalogId: toolId,
				spaceLocal: false,
			});
		}

		return newEntries;
	}

	private async readManifest(manifestPath: string): Promise<ProjectMaterializedManifest | null> {
		try {
			const raw = await readFile(manifestPath, 'utf8');
			return JSON.parse(raw) as ProjectMaterializedManifest;
		} catch {
			return null;
		}
	}

	private async removeStaleEntries(
		outputDir: string,
		existing: ProjectMaterializedManifest | null,
		next: ProjectMaterializedManifest,
	): Promise<void> {
		if (!existing) return;
		const nextPaths = new Set(next.entries.map((entry) => entry.path));
		const stale = existing.entries.filter((entry) => !nextPaths.has(entry.path));
		for (const entry of stale) {
			const filePath = join(outputDir, entry.path);
			await rm(filePath, { force: true });
			const parentDir = dirname(filePath);
			const parentIsSkill = entry.kind === 'skill';
			if (parentIsSkill) {
				try {
					await rm(parentDir, { recursive: true, force: true });
				} catch {
					// ignore
				}
			}
		}
	}
}

function sortEntries(a: MaterializedManifestEntryBase, b: MaterializedManifestEntryBase): number {
	if (a.kind !== b.kind) return a.kind.localeCompare(b.kind);
	if (a.priority !== b.priority) return a.priority - b.priority;
	return a.name.localeCompare(b.name);
}
