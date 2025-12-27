/**
 * asp drop - Remove catalog items from a space
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { Catalog, SpaceStore } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, getSpaceName } from '../config.js';

export const dropCommand = new Command('drop')
	.description('Remove items from the current space')
	.argument('<items...>', 'Items to remove (e.g., skill:code-review)')
	.option('-s, --space <name>', 'Space to modify (defaults to current directory)')
	.action(async (items: string[], options: { space?: string }) => {
		try {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

			// Resolve space
			const spacePath = await resolveSpacePath(options.space ?? process.cwd());
			const spaceName = getSpaceName(spacePath);

			const store = new SpaceStore({
				name: spaceName,
				rootDir: spacePath,
				catalog,
			});

			if (!(await store.exists())) {
				console.error(chalk.red(`Space not found at ${spacePath}`));
				process.exit(1);
			}

			await store.load();

			// Remove each item
			for (const item of items) {
				const removed = await store.drop(item);
				if (removed) {
					console.log(chalk.green(`Removed ${item}`));
				} else {
					console.log(chalk.yellow(`${item} not found in space`));
				}
			}
		} catch (error) {
			console.error(chalk.red('Failed to remove items:'), error);
			process.exit(1);
		}
	});
