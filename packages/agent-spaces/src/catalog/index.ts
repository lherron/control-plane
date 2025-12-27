/**
 * Catalog - facade for all catalog stores
 */

import { SkillCatalogStore } from './skill-store.js';
import { HookCatalogStore } from './hook-store.js';
import { ToolCatalogStore } from './tool-store.js';
import { CommandCatalogStore } from './command-store.js';
import { parseCatalogRef, type CatalogItemType } from '../types.js';
import { InvalidCatalogRefError } from '../errors.js';

export { SkillCatalogStore } from './skill-store.js';
export { HookCatalogStore, type HookWriteInput } from './hook-store.js';
export { ToolCatalogStore, type ToolWriteInput } from './tool-store.js';
export { CommandCatalogStore, type CommandWriteInput } from './command-store.js';

export interface CatalogOptions {
	rootDir: string;
}

export class Catalog {
	public readonly skills: SkillCatalogStore;
	public readonly hooks: HookCatalogStore;
	public readonly tools: ToolCatalogStore;
	public readonly commands: CommandCatalogStore;

	constructor(private readonly options: CatalogOptions) {
		this.skills = new SkillCatalogStore(options.rootDir);
		this.hooks = new HookCatalogStore(options.rootDir);
		this.tools = new ToolCatalogStore(options.rootDir);
		this.commands = new CommandCatalogStore(options.rootDir);
	}

	get rootDir(): string {
		return this.options.rootDir;
	}

	/**
	 * Check if a catalog item exists by reference string
	 */
	async has(ref: string): Promise<boolean> {
		const { type, id } = parseCatalogRef(ref);
		switch (type) {
			case 'skill':
				return this.skills.hasSkill(id);
			case 'hook':
				return this.hooks.hasHook(id);
			case 'tool':
				return this.tools.hasTool(id);
			case 'command':
				return this.commands.hasCommand(id);
			default:
				throw new InvalidCatalogRefError(ref);
		}
	}

	/**
	 * Remove a catalog item by reference string
	 */
	async remove(ref: string): Promise<boolean> {
		const { type, id } = parseCatalogRef(ref);
		switch (type) {
			case 'skill':
				return this.skills.removeSkill(id);
			case 'hook':
				return this.hooks.removeHook(id);
			case 'tool':
				return this.tools.removeTool(id);
			case 'command':
				return this.commands.removeCommand(id);
			default:
				throw new InvalidCatalogRefError(ref);
		}
	}

	/**
	 * List all items in the catalog
	 */
	async listAll(): Promise<{ type: CatalogItemType; id: string }[]> {
		const [skills, hooks, tools, commands] = await Promise.all([
			this.skills.listSkills(),
			this.hooks.listHooks(),
			this.tools.listTools(),
			this.commands.listCommands(),
		]);

		return [
			...skills.map((id) => ({ type: 'skill' as const, id })),
			...hooks.map((id) => ({ type: 'hook' as const, id })),
			...tools.map((id) => ({ type: 'tool' as const, id })),
			...commands.map((id) => ({ type: 'command' as const, id })),
		];
	}
}
