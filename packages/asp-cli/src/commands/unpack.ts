/**
 * asp unpack - Unpack an archive into a space
 */

import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { join, basename } from 'node:path';
import { unpackSpace, fileExists } from '@lherron/agent-spaces';
import { getConfig } from '../config.js';

export const unpackCommand = new Command('unpack')
	.description('Unpack an archive into a space')
	.argument('<archive>', 'Archive file (.aspk)')
	.option('-n, --name <name>', 'Space name (defaults to archive name)')
	.option('-o, --output <dir>', 'Output directory')
	.action(async (archive: string, options: { name?: string; output?: string }) => {
		const spinner = ora('Unpacking archive...').start();

		try {
			const config = getConfig();

			// Determine space name from archive name
			const archiveName = basename(archive, '.aspk');
			const spaceName = options.name ?? archiveName;

			// Determine output directory
			const outputDir = options.output ?? join(config.spacesDir, spaceName);

			// Check if already exists
			if (await fileExists(join(outputDir, '.asp', 'space.json'))) {
				spinner.fail(`Space already exists at ${outputDir}`);
				console.log(chalk.yellow(`Use a different name with --name or remove the existing space`));
				process.exit(1);
			}

			const result = await unpackSpace(archive, outputDir);

			spinner.succeed(`Unpacked to ${outputDir}`);
			console.log('');
			console.log(`Files: ${result.files.length}`);
			console.log(`Version: ${result.meta.version}`);
			console.log(`Created: ${result.meta.createdAt}`);
			if (result.meta.createdBy) {
				console.log(`By: ${result.meta.createdBy}`);
			}
		} catch (error) {
			spinner.fail('Failed to unpack archive');
			console.error(chalk.red(error instanceof Error ? error.message : String(error)));
			process.exit(1);
		}
	});
