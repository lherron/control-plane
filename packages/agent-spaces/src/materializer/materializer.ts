/**
 * Materializer - builds and materializes spaces for Claude Code
 */

import { join, dirname } from 'node:path';
import type { Catalog } from '../catalog/index.js';
import type { SpaceStore } from '../space/space-store.js';
import {
	atomicWrite,
	atomicWriteJson,
	copyFile,
	ensureDir,
	remove,
} from '../fs/atomic.js';
import { transpileTypeScript } from '../parser/typescript.js';
import { generatePluginManifest, generateHooksConfig, mergeSpaces } from './plugin-format.js';
import type {
	BuildManifest,
	BuildOptions,
	MaterializeManifest,
	MaterializeOptions,
	ResolvedMerge,
	ResolvedSpace,
} from '../types.js';
import { BuildError } from '../errors.js';

export interface MaterializerOptions {
	catalog?: Catalog;
}

export class Materializer {
	constructor(private readonly options: MaterializerOptions = {}) {}

	/**
	 * Build a space - transpile TypeScript hooks/tools
	 */
	async build(spaceStore: SpaceStore, options: BuildOptions = {}): Promise<BuildManifest> {
		const resolved = await spaceStore.resolve();
		const outputDir = options.outputDir ?? join(spaceStore.rootDir, '.asp', 'compiled');

		await ensureDir(outputDir);

		const manifest: BuildManifest = {
			spaceDir: spaceStore.rootDir,
			outputDir,
			builtAt: Date.now(),
			skills: [],
			hooks: [],
			tools: [],
			commands: [],
		};

		// Skills don't need compilation, just track them
		for (const skill of resolved.skills) {
			manifest.skills.push({
				name: skill.name,
				path: skill.codeId,
			});
		}

		// Transpile hooks
		for (const hook of resolved.hooks) {
			try {
				const { code } = await transpileTypeScript(hook.typescript);
				const compiledPath = join(outputDir, 'hooks', `${hook.name}.js`);
				await ensureDir(dirname(compiledPath));
				await atomicWrite(compiledPath, code);

				manifest.hooks.push({
					name: hook.name,
					sourcePath: hook.codeId,
					compiledPath,
				});
			} catch (error) {
				throw new BuildError(
					`Failed to transpile hook ${hook.name}`,
					error instanceof Error ? error.message : String(error),
				);
			}
		}

		// Track tools (transpilation happens during materialize if needed)
		for (const tool of resolved.tools) {
			manifest.tools.push({
				name: tool.name,
				sourcePath: tool.codeId,
			});
		}

		// Commands don't need compilation
		for (const command of resolved.commands) {
			manifest.commands.push({
				name: command.name,
				path: command.codeId,
			});
		}

		return manifest;
	}

	/**
	 * Preview what merge would produce (without writing files)
	 */
	async resolve(spaces: SpaceStore[]): Promise<ResolvedMerge> {
		const resolvedSpaces = await Promise.all(
			spaces.map(async (store) => ({
				name: store.name,
				resolved: await store.resolve(),
			})),
		);

		return mergeSpaces(resolvedSpaces);
	}

	/**
	 * Materialize one or more spaces into a plugin directory
	 */
	async materialize(
		spaces: SpaceStore | SpaceStore[],
		options: MaterializeOptions,
	): Promise<MaterializeManifest> {
		const spaceArray = Array.isArray(spaces) ? spaces : [spaces];
		const outputDir = options.outputDir;

		// Clean output directory if requested
		if (options.clean) {
			await remove(outputDir);
		}

		await ensureDir(outputDir);

		// Resolve and merge all spaces
		const resolvedSpaces = await Promise.all(
			spaceArray.map(async (store) => ({
				name: store.name,
				resolved: await store.resolve(),
			})),
		);

		const merged = mergeSpaces(resolvedSpaces);

		const manifest: MaterializeManifest = {
			spaces: spaceArray.map((s) => s.name),
			outputDir,
			materializedAt: Date.now(),
			skills: [],
			hooks: [],
			tools: [],
			commands: [],
			conflicts: merged.conflicts,
		};

		// Generate plugin structure
		if (options.format === 'plugin') {
			// Create .claude-plugin/plugin.json
			const pluginDir = join(outputDir, '.claude-plugin');
			await ensureDir(pluginDir);

			const pluginManifest = generatePluginManifest(
				spaceArray.length === 1
					? spaceArray[0].name
					: spaceArray.map((s) => s.name).join('-'),
				{
					description: `Merged spaces: ${spaceArray.map((s) => s.name).join(', ')}`,
				},
			);
			const pluginJsonPath = join(pluginDir, 'plugin.json');
			await atomicWriteJson(pluginJsonPath, pluginManifest);
			manifest.pluginJson = pluginJsonPath;
		}

		// Materialize skills
		const skillsDir = join(outputDir, 'skills');
		for (const { item: skill } of merged.skills) {
			const skillDir = join(skillsDir, skill.name);
			await ensureDir(skillDir);

			// Write SKILL.md
			const skillMdPath = join(skillDir, 'SKILL.md');
			await atomicWrite(skillMdPath, skill.markdown);

			// Copy resources if available
			if (skill.skillId && this.options.catalog) {
				try {
					await this.options.catalog.skills.copyToDir(skill.skillId, skillDir);
				} catch {
					// Skill might be local, not from catalog
				}
			}

			manifest.skills.push({
				name: skill.name,
				outputPath: skillDir,
			});
		}

		// Materialize commands
		const commandsDir = join(outputDir, 'commands');
		for (const { item: command } of merged.commands) {
			await ensureDir(commandsDir);
			const commandPath = join(commandsDir, `${command.name}.md`);
			await atomicWrite(commandPath, command.markdown);

			manifest.commands.push({
				name: command.name,
				outputPath: commandPath,
			});
		}

		// Materialize and compile hooks
		const hooksDir = join(outputDir, 'hooks');
		const compiledHooksDir = join(outputDir, '.asp', 'compiled', 'hooks');
		await ensureDir(hooksDir);
		await ensureDir(compiledHooksDir);

		for (const { item: hook } of merged.hooks) {
			try {
				// Transpile hook
				const { code } = await transpileTypeScript(hook.typescript);
				const compiledPath = join(compiledHooksDir, `${hook.name}.js`);
				await atomicWrite(compiledPath, code);

				manifest.hooks.push({
					name: hook.name,
					outputPath: join(hooksDir, `${hook.name}.ts`),
					compiledPath,
				});

				// Also write source for reference
				await atomicWrite(join(hooksDir, `${hook.name}.ts`), hook.typescript);
			} catch (error) {
				throw new BuildError(
					`Failed to transpile hook ${hook.name}`,
					error instanceof Error ? error.message : String(error),
				);
			}
		}

		// Generate hooks.json
		if (merged.hooks.length > 0 && options.format === 'plugin') {
			const hooksConfig = generateHooksConfig(merged.hooks.map((h) => h.item));
			const hooksJsonPath = join(hooksDir, 'hooks.json');
			await atomicWriteJson(hooksJsonPath, hooksConfig);
			manifest.hooksJson = hooksJsonPath;
		}

		// Materialize tools (just store source, MCP server generation is deferred)
		const toolsDir = join(outputDir, 'tools');
		for (const { item: tool } of merged.tools) {
			await ensureDir(toolsDir);
			const toolPath = join(toolsDir, `${tool.name}.ts`);
			await atomicWrite(toolPath, tool.typescript);

			manifest.tools.push({
				name: tool.name,
				outputPath: toolPath,
			});
		}

		// Write space.json for reference
		const aspDir = join(outputDir, '.asp');
		await ensureDir(aspDir);
		await atomicWriteJson(join(aspDir, 'manifest.json'), manifest);

		return manifest;
	}
}
