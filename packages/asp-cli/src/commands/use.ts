/**
 * asp use - Add catalog items to a space
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { Catalog, SpaceStore } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, getSpaceName } from '../config.js';

export const useCommand = new Command('use')
	.description('Add catalog items to the current space')
	.argument('<items...>', 'Catalog items to add (e.g., skill:code-review hook:pre-commit)')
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

			// Check if space exists
			if (!(await store.exists())) {
				console.error(
					chalk.red(`Space not found at ${spacePath}. Run 'asp init ${spaceName}' first.`),
				);
				process.exit(1);
			}

			await store.load();

			// Add each item
			for (const item of items) {
				try {
					await store.use(item);
					console.log(chalk.green(`Added ${item}`));
				} catch (error) {
					console.error(
						chalk.red(`Failed to add ${item}:`),
						error instanceof Error ? error.message : error,
					);
				}
			}
		} catch (error) {
			console.error(chalk.red('Failed to add items:'), error);
			process.exit(1);
		}
	});
