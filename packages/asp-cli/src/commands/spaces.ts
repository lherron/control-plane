/**
 * asp spaces - List available spaces
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Catalog, SpaceStore, fileExists } from '@lherron/agent-spaces';
import { getConfig } from '../config.js';

export const spacesCommand = new Command('spaces')
	.description('List available spaces')
	.option('--json', 'Output as JSON')
	.action(async (options: { json?: boolean }) => {
		try {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

			// List directories in spaces directory
			let dirs: string[] = [];
			try {
				const entries = await readdir(config.spacesDir, { withFileTypes: true });
				dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
			} catch {
				// Spaces directory doesn't exist
			}

			const spaces: Array<{
				name: string;
				path: string;
				description?: string;
				refs: number;
				local: number;
			}> = [];

			for (const dir of dirs) {
				const spacePath = join(config.spacesDir, dir);
				const spaceJsonPath = join(spacePath, '.asp', 'space.json');

				if (await fileExists(spaceJsonPath)) {
					const store = new SpaceStore({
						name: dir,
						rootDir: spacePath,
						catalog,
					});
					await store.load();

					const refs = store.listRefs();
					const local = store.listLocal();

					spaces.push({
						name: dir,
						path: spacePath,
						description: store.description,
						refs: refs.length,
						local:
							local.skills.length +
							local.hooks.length +
							local.tools.length +
							local.commands.length,
					});
				}
			}

			if (options.json) {
				console.log(JSON.stringify(spaces, null, 2));
				return;
			}

			if (spaces.length === 0) {
				console.log(chalk.yellow('No spaces found.'));
				console.log(`Run 'asp init <name>' to create one.`);
				return;
			}

			console.log(chalk.bold('Available Spaces:'));
			console.log('');

			for (const space of spaces) {
				console.log(chalk.cyan.bold(space.name));
				if (space.description) {
					console.log(`  ${space.description}`);
				}
				console.log(`  ${chalk.gray(space.path)}`);
				console.log(`  ${space.refs} catalog refs, ${space.local} local items`);
				console.log('');
			}
		} catch (error) {
			console.error(chalk.red('Failed to list spaces:'), error);
			process.exit(1);
		}
	});
