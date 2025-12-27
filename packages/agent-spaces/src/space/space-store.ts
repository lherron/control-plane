/**
 * SpaceStore - manages a single space with refs + local model
 */

import { readFile } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Catalog } from '../catalog/index.js';
import {
	atomicWriteJson,
	computeContentHash,
	ensureDir,
	fileExists,
	readJsonOrNull,
} from '../fs/atomic.js';
import { listFilesRecursive } from '../fs/utils.js';
import { CatalogNotFoundError, InvalidCatalogRefError } from '../errors.js';
import {
	parseCatalogRef,
	type CatalogRef,
	type LocalCommandEntry,
	type LocalHookEntry,
	type LocalSkillEntry,
	type LocalToolEntry,
	type ResolvedSpace,
	type SpaceCommandCode,
	type SpaceHookCode,
	type SpaceJson,
	type SpaceSkillCode,
	type SpaceToolCode,
} from '../types.js';
import {
	parseCommandFrontmatter,
	parseSkillFrontmatter,
	extractDescription,
} from '../parser/frontmatter.js';
import { extractJSDocMetadata } from '../parser/typescript.js';

export interface SpaceStoreOptions {
	name: string;
	rootDir: string;
	catalog: Catalog;
}

export class SpaceStore {
	public readonly name: string;
	public readonly rootDir: string;
	private readonly catalog: Catalog;
	private spaceJson: SpaceJson;

	constructor(options: SpaceStoreOptions) {
		this.name = options.name;
		this.rootDir = options.rootDir;
		this.catalog = options.catalog;
		this.spaceJson = this.createEmptySpaceJson();
	}

	private createEmptySpaceJson(): SpaceJson {
		return {
			version: 1,
			name: this.name,
			refs: [],
			local: {
				skills: [],
				hooks: [],
				tools: [],
				commands: [],
			},
		};
	}

	private spaceJsonPath(): string {
		return join(this.rootDir, '.asp', 'space.json');
	}

	/**
	 * Load space configuration from disk
	 */
	async load(): Promise<void> {
		const path = this.spaceJsonPath();
		const loaded = await readJsonOrNull<SpaceJson>(path);
		if (loaded) {
			this.spaceJson = loaded;
		}
	}

	/**
	 * Save space configuration to disk
	 */
	async save(): Promise<void> {
		await ensureDir(dirname(this.spaceJsonPath()));
		await atomicWriteJson(this.spaceJsonPath(), this.spaceJson);
	}

	/**
	 * Add catalog references to the space
	 */
	async use(catalogRef: string | string[]): Promise<void> {
		const refs = Array.isArray(catalogRef) ? catalogRef : [catalogRef];

		for (const ref of refs) {
			// Validate the reference format
			parseCatalogRef(ref);

			// Check if it exists in catalog
			if (!(await this.catalog.has(ref))) {
				throw new CatalogNotFoundError('catalog item', ref);
			}

			// Check if already referenced
			const exists = this.spaceJson.refs.some((r) => r.catalog === ref);
			if (!exists) {
				this.spaceJson.refs.push({ catalog: ref });
			}
		}

		await this.save();
	}

	/**
	 * Remove a catalog reference from the space
	 */
	async drop(catalogRef: string): Promise<boolean> {
		const initialLength = this.spaceJson.refs.length;
		this.spaceJson.refs = this.spaceJson.refs.filter((r) => r.catalog !== catalogRef);

		if (this.spaceJson.refs.length < initialLength) {
			await this.save();
			return true;
		}
		return false;
	}

	/**
	 * List all catalog references
	 */
	listRefs(): CatalogRef[] {
		return [...this.spaceJson.refs];
	}

	/**
	 * Add a local skill to the space
	 */
	async addLocalSkill(input: {
		name: string;
		path: string;
		description?: string;
	}): Promise<LocalSkillEntry> {
		const entry: LocalSkillEntry = {
			name: input.name,
			path: input.path,
			description: input.description,
		};
		this.spaceJson.local.skills.push(entry);
		await this.save();
		return entry;
	}

	/**
	 * Add a local hook to the space
	 */
	async addLocalHook(input: {
		name: string;
		path: string;
		events: string[];
	}): Promise<LocalHookEntry> {
		const entry: LocalHookEntry = {
			name: input.name,
			path: input.path,
			events: input.events,
		};
		this.spaceJson.local.hooks.push(entry);
		await this.save();
		return entry;
	}

	/**
	 * Add a local tool to the space
	 */
	async addLocalTool(input: {
		name: string;
		path: string;
		description?: string;
	}): Promise<LocalToolEntry> {
		const entry: LocalToolEntry = {
			name: input.name,
			path: input.path,
			description: input.description,
		};
		this.spaceJson.local.tools.push(entry);
		await this.save();
		return entry;
	}

	/**
	 * Add a local command to the space
	 */
	async addLocalCommand(input: {
		name: string;
		path: string;
		description?: string;
	}): Promise<LocalCommandEntry> {
		const entry: LocalCommandEntry = {
			name: input.name,
			path: input.path,
			description: input.description,
		};
		this.spaceJson.local.commands.push(entry);
		await this.save();
		return entry;
	}

	/**
	 * Remove a local item from the space
	 */
	async removeLocal(name: string): Promise<boolean> {
		let removed = false;

		const initialSkills = this.spaceJson.local.skills.length;
		this.spaceJson.local.skills = this.spaceJson.local.skills.filter((s) => s.name !== name);
		if (this.spaceJson.local.skills.length < initialSkills) removed = true;

		const initialHooks = this.spaceJson.local.hooks.length;
		this.spaceJson.local.hooks = this.spaceJson.local.hooks.filter((h) => h.name !== name);
		if (this.spaceJson.local.hooks.length < initialHooks) removed = true;

		const initialTools = this.spaceJson.local.tools.length;
		this.spaceJson.local.tools = this.spaceJson.local.tools.filter((t) => t.name !== name);
		if (this.spaceJson.local.tools.length < initialTools) removed = true;

		const initialCommands = this.spaceJson.local.commands.length;
		this.spaceJson.local.commands = this.spaceJson.local.commands.filter((c) => c.name !== name);
		if (this.spaceJson.local.commands.length < initialCommands) removed = true;

		if (removed) {
			await this.save();
		}
		return removed;
	}

	/**
	 * List all local items
	 */
	listLocal(): {
		skills: LocalSkillEntry[];
		hooks: LocalHookEntry[];
		tools: LocalToolEntry[];
		commands: LocalCommandEntry[];
	} {
		return {
			skills: [...this.spaceJson.local.skills],
			hooks: [...this.spaceJson.local.hooks],
			tools: [...this.spaceJson.local.tools],
			commands: [...this.spaceJson.local.commands],
		};
	}

	/**
	 * Resolve the space to get all skills, hooks, tools, and commands
	 */
	async resolve(): Promise<ResolvedSpace> {
		const now = Date.now();
		const actor = 'system';

		const skills: SpaceSkillCode[] = [];
		const hooks: SpaceHookCode[] = [];
		const tools: SpaceToolCode[] = [];
		const commands: SpaceCommandCode[] = [];

		// Resolve catalog references
		for (const ref of this.spaceJson.refs) {
			const { type, id } = parseCatalogRef(ref.catalog);

			switch (type) {
				case 'skill': {
					const markdown = await this.catalog.skills.readMarkdown(id);
					const meta = await this.catalog.skills.getMeta(id);
					const resources = await this.catalog.skills.listResources(id);
					const { frontmatter } = parseSkillFrontmatter(markdown);

					skills.push({
						kind: 'skill',
						codeId: `catalog:${ref.catalog}`,
						name: meta?.name ?? id,
						description: meta?.description ?? extractDescription(markdown) ?? '',
						markdown,
						skillId: id,
						frontmatter,
						resources,
						contentHash: meta?.contentHash ?? computeContentHash(markdown),
						enabled: true,
						priority: 0,
						createdAt: meta?.createdAt ?? now,
						createdBy: actor,
						updatedAt: meta?.updatedAt ?? now,
						updatedBy: actor,
					});
					break;
				}

				case 'hook': {
					const { typescript, meta } = await this.catalog.hooks.readHook(id);
					hooks.push({
						kind: 'hook',
						codeId: `catalog:${ref.catalog}`,
						name: meta.name,
						events: meta.events,
						typescript,
						hookId: id,
						contentHash: meta.contentHash,
						enabled: true,
						priority: 0,
						createdAt: meta.createdAt,
						createdBy: actor,
						updatedAt: meta.updatedAt,
						updatedBy: actor,
					});
					break;
				}

				case 'tool': {
					const { typescript, meta } = await this.catalog.tools.readTool(id);
					tools.push({
						kind: 'tool',
						codeId: `catalog:${ref.catalog}`,
						name: meta.name,
						description: meta.description,
						schema: meta.schema,
						typescript,
						toolId: id,
						contentHash: meta.contentHash,
						enabled: true,
						priority: 0,
						createdAt: meta.createdAt,
						createdBy: actor,
						updatedAt: meta.updatedAt,
						updatedBy: actor,
					});
					break;
				}

				case 'command': {
					const { markdown, meta } = await this.catalog.commands.readCommand(id);
					commands.push({
						kind: 'command',
						codeId: `catalog:${ref.catalog}`,
						name: meta.name,
						description: meta.description,
						markdown,
						commandId: id,
						allowedTools: meta.allowedTools,
						contentHash: meta.contentHash,
						enabled: true,
						priority: 0,
						createdAt: meta.createdAt,
						createdBy: actor,
						updatedAt: meta.updatedAt,
						updatedBy: actor,
					});
					break;
				}
			}
		}

		// Resolve local items
		for (const entry of this.spaceJson.local.skills) {
			const fullPath = join(this.rootDir, entry.path);
			if (!(await fileExists(fullPath))) continue;

			const markdown = await readFile(fullPath, 'utf8');
			const { frontmatter } = parseSkillFrontmatter(markdown);

			// List resources in the same directory
			const skillDir = dirname(fullPath);
			const resources = await this.listSkillResources(skillDir, fullPath);

			skills.push({
				kind: 'skill',
				codeId: `local:${entry.name}`,
				name: entry.name,
				description: entry.description ?? extractDescription(markdown) ?? '',
				markdown,
				frontmatter,
				resources,
				contentHash: computeContentHash(markdown),
				enabled: true,
				priority: 100, // Local items have higher priority
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			});
		}

		for (const entry of this.spaceJson.local.hooks) {
			const fullPath = join(this.rootDir, entry.path);
			if (!(await fileExists(fullPath))) continue;

			const typescript = await readFile(fullPath, 'utf8');
			const jsdoc = extractJSDocMetadata(typescript);

			hooks.push({
				kind: 'hook',
				codeId: `local:${entry.name}`,
				name: entry.name,
				events: entry.events.length > 0 ? entry.events : jsdoc.events ?? [],
				typescript,
				contentHash: computeContentHash(typescript),
				enabled: true,
				priority: 100,
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			});
		}

		for (const entry of this.spaceJson.local.tools) {
			const fullPath = join(this.rootDir, entry.path);
			if (!(await fileExists(fullPath))) continue;

			const typescript = await readFile(fullPath, 'utf8');
			const jsdoc = extractJSDocMetadata(typescript);

			tools.push({
				kind: 'tool',
				codeId: `local:${entry.name}`,
				name: entry.name,
				description: entry.description ?? jsdoc.description ?? '',
				schema: {}, // Schema would need to be extracted from TypeScript
				typescript,
				contentHash: computeContentHash(typescript),
				enabled: true,
				priority: 100,
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			});
		}

		for (const entry of this.spaceJson.local.commands) {
			const fullPath = join(this.rootDir, entry.path);
			if (!(await fileExists(fullPath))) continue;

			const markdown = await readFile(fullPath, 'utf8');
			const { frontmatter } = parseCommandFrontmatter(markdown);

			commands.push({
				kind: 'command',
				codeId: `local:${entry.name}`,
				name: frontmatter.name,
				description: frontmatter.description,
				markdown,
				allowedTools: frontmatter.allowedTools,
				contentHash: computeContentHash(markdown),
				enabled: true,
				priority: 100,
				createdAt: now,
				createdBy: actor,
				updatedAt: now,
				updatedBy: actor,
			});
		}

		return {
			name: this.name,
			skills,
			hooks,
			tools,
			commands,
		};
	}

	private async listSkillResources(
		skillDir: string,
		skillMdPath: string,
	): Promise<
		Array<{
			path: string;
			contentHash: string;
			sizeBytes: number;
			lastUpdatedAt: number;
		}>
	> {
		const files = await listFilesRecursive(skillDir);
		const resources: Array<{
			path: string;
			contentHash: string;
			sizeBytes: number;
			lastUpdatedAt: number;
		}> = [];

		for (const file of files) {
			// Skip the main skill file
			if (file === skillMdPath) continue;

			const rel = relative(skillDir, file).replace(/\\/g, '/');
			const content = await readFile(file);
			const { stat } = await import('node:fs/promises');
			const stats = await stat(file);

			resources.push({
				path: rel,
				contentHash: computeContentHash(content),
				sizeBytes: stats.size,
				lastUpdatedAt: stats.mtimeMs,
			});
		}

		return resources;
	}

	/**
	 * Get space description
	 */
	get description(): string | undefined {
		return this.spaceJson.description;
	}

	/**
	 * Set space description
	 */
	async setDescription(description: string): Promise<void> {
		this.spaceJson.description = description;
		await this.save();
	}

	/**
	 * Check if space.json exists (space is initialized)
	 */
	async exists(): Promise<boolean> {
		return fileExists(this.spaceJsonPath());
	}

	/**
	 * Initialize a new space
	 */
	async init(options?: { description?: string }): Promise<void> {
		this.spaceJson = this.createEmptySpaceJson();
		if (options?.description) {
			this.spaceJson.description = options.description;
		}
		await this.save();
	}
}
