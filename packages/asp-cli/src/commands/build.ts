/**
 * asp build - Build a space (transpile TypeScript and create plugin structure)
 *
 * Supports both single spaces and comma-separated multiple spaces for composition.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { join } from 'node:path';
import { Catalog, SpaceStore, Materializer } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, getSpaceName, parseSpaceList } from '../config.js';

export const buildCommand = new Command('build')
	.description('Build a space or compose multiple spaces (comma-separated)')
	.argument('[spaces]', 'Space(s) to build - single name or comma-separated list (defaults to current directory)')
	.option('-o, --output <dir>', 'Output directory')
	.option('--clean', 'Clean output directory before building')
	.action(async (spacesArg: string | undefined, options: { output?: string; clean?: boolean }) => {
		const spinner = ora('Building space...').start();

		try {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

			// Parse space list (handles comma-separated)
			const spaceNames = spacesArg ? parseSpaceList(spacesArg) : [process.cwd()];
			const stores: SpaceStore[] = [];

			for (const name of spaceNames) {
				const spacePath = await resolveSpacePath(name);
				const spaceName = getSpaceName(spacePath);

				const store = new SpaceStore({
					name: spaceName,
					rootDir: spacePath,
					catalog,
				});

				if (!(await store.exists())) {
					spinner.fail(`Space not found: ${name}`);
					process.exit(1);
				}

				await store.load();
				stores.push(store);
			}

			const materializer = new Materializer({ catalog });
			// Default output dir uses first space's path
			const firstSpacePath = await resolveSpacePath(spaceNames[0]);
			const outputDir = options.output ?? join(firstSpacePath, 'dist');

			// Materialize single or multiple spaces
			const manifest = await materializer.materialize(stores, {
				outputDir,
				format: 'plugin',
				clean: options.clean,
			});

			if (manifest.conflicts.length > 0) {
				spinner.warn(`Build complete with ${manifest.conflicts.length} conflict(s) (last space wins)`);
			} else {
				spinner.succeed('Build complete');
			}
			console.log('');
			console.log(`Output: ${manifest.outputDir}`);
			if (stores.length > 1) {
				console.log(`Spaces: ${manifest.spaces.join(', ')}`);
			}
			console.log(`Skills: ${manifest.skills.length}`);
			console.log(`Hooks: ${manifest.hooks.length} (transpiled)`);
			console.log(`Tools: ${manifest.tools.length}`);
			console.log(`Commands: ${manifest.commands.length}`);
		} catch (error) {
			spinner.fail('Build failed');
			console.error(chalk.red(error instanceof Error ? error.message : String(error)));
			process.exit(1);
		}
	});
