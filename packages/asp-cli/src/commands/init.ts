/**
 * asp init - Initialize a new space
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { Catalog, SpaceStore, ensureDir } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, getSpaceName } from '../config.js';
import { join, resolve, isAbsolute } from 'node:path';

export const initCommand = new Command('init')
	.description('Initialize a new space')
	.argument('<name>', 'Space name')
	.option('-d, --dir <path>', 'Create in local directory instead of ~/.asp/spaces/')
	.option('--description <text>', 'Space description')
	.action(async (name: string, options: { dir?: string; description?: string }) => {
		try {
			const config = getConfig();

			// Determine space directory
			let spaceDir: string;
			if (options.dir) {
				spaceDir = isAbsolute(options.dir) ? options.dir : resolve(process.cwd(), options.dir);
			} else {
				spaceDir = join(config.spacesDir, name);
			}

			// Create catalog
			const catalog = new Catalog({ rootDir: config.catalogDir });

			// Create space store
			const store = new SpaceStore({
				name,
				rootDir: spaceDir,
				catalog,
			});

			// Check if already exists
			if (await store.exists()) {
				console.error(chalk.red(`Space '${name}' already exists at ${spaceDir}`));
				process.exit(1);
			}

			// Ensure directory exists
			await ensureDir(spaceDir);

			// Initialize space
			await store.init({ description: options.description });

			console.log(chalk.green(`Created space '${name}' at ${spaceDir}`));
			console.log('');
			console.log('Next steps:');
			console.log(`  asp use skill:code-review    # Add catalog items`);
			console.log(`  asp run ${name}              # Run with Claude Code`);
		} catch (error) {
			console.error(chalk.red('Failed to initialize space:'), error);
			process.exit(1);
		}
	});
