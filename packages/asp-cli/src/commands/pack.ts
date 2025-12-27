/**
 * asp pack - Pack a space into an archive
 */

import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { join, basename } from 'node:path';
import { Catalog, SpaceStore, packSpace } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, getSpaceName } from '../config.js';

export const packCommand = new Command('pack')
	.description('Pack a space into an archive')
	.argument('[space]', 'Space to pack (defaults to current directory)')
	.option('-o, --output <path>', 'Output path for archive')
	.action(async (space: string | undefined, options: { output?: string }) => {
		const spinner = ora('Packing space...').start();

		try {
			const config = getConfig();
			const spacePath = await resolveSpacePath(space ?? process.cwd());
			const spaceName = getSpaceName(spacePath);

			// Check if space exists
			const catalog = new Catalog({ rootDir: config.catalogDir });
			const store = new SpaceStore({
				name: spaceName,
				rootDir: spacePath,
				catalog,
			});

			if (!(await store.exists())) {
				spinner.fail(`Space not found at ${spacePath}`);
				process.exit(1);
			}

			// Determine output path
			const outputPath = options.output ?? join(process.cwd(), `${spaceName}.aspk`);

			await packSpace(spacePath, outputPath, {
				createdBy: process.env.USER ?? 'asp',
			});

			spinner.succeed(`Packed to ${outputPath}`);
		} catch (error) {
			spinner.fail('Failed to pack space');
			console.error(chalk.red(error instanceof Error ? error.message : String(error)));
			process.exit(1);
		}
	});
