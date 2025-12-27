/**
 * asp resolve - Preview what merge would produce
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { Catalog, SpaceStore, Materializer } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, parseSpaceList, getSpaceName } from '../config.js';

export const resolveCommand = new Command('resolve')
	.description('Preview what merge would produce')
	.argument('<spaces>', 'Comma-separated list of spaces')
	.option('--json', 'Output as JSON')
	.action(async (spacesArg: string, options: { json?: boolean }) => {
		try {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

			const spaceNames = parseSpaceList(spacesArg);
			const stores: SpaceStore[] = [];

			for (const name of spaceNames) {
				const spacePath = await resolveSpacePath(name);
				const store = new SpaceStore({
					name: getSpaceName(spacePath),
					rootDir: spacePath,
					catalog,
				});

				if (!(await store.exists())) {
					console.error(chalk.red(`Space not found: ${name}`));
					process.exit(1);
				}

				await store.load();
				stores.push(store);
			}

			const materializer = new Materializer({ catalog });
			const merged = await materializer.resolve(stores);

			if (options.json) {
				console.log(JSON.stringify(merged, null, 2));
				return;
			}

			console.log(chalk.bold(`Resolved merge of: ${spaceNames.join(', ')}`));
			console.log('');

			console.log(chalk.cyan.bold('Skills:'));
			for (const { source, item } of merged.skills) {
				console.log(`  ${item.name} ${chalk.gray(`(from ${source})`)}`);
			}
			if (merged.skills.length === 0) console.log('  (none)');
			console.log('');

			console.log(chalk.cyan.bold('Hooks:'));
			for (const { source, item } of merged.hooks) {
				console.log(
					`  ${item.name} [${item.events.join(', ')}] ${chalk.gray(`(from ${source})`)}`,
				);
			}
			if (merged.hooks.length === 0) console.log('  (none)');
			console.log('');

			console.log(chalk.cyan.bold('Tools:'));
			for (const { source, item } of merged.tools) {
				console.log(`  ${item.name} ${chalk.gray(`(from ${source})`)}`);
			}
			if (merged.tools.length === 0) console.log('  (none)');
			console.log('');

			console.log(chalk.cyan.bold('Commands:'));
			for (const { source, item } of merged.commands) {
				console.log(`  /${item.name} ${chalk.gray(`(from ${source})`)}`);
			}
			if (merged.commands.length === 0) console.log('  (none)');
			console.log('');

			if (merged.conflicts.length > 0) {
				console.log(chalk.yellow.bold('Conflicts:'));
				for (const conflict of merged.conflicts) {
					console.log(
						`  ${conflict.kind}:${conflict.name} - ${conflict.sources.join(', ')} -> ${chalk.bold(conflict.winner)}`,
					);
				}
				console.log('');
			}

			console.log(chalk.bold('Summary:'));
			console.log(`  Skills: ${merged.summary.totalSkills}`);
			console.log(`  Hooks: ${merged.summary.totalHooks}`);
			console.log(`  Tools: ${merged.summary.totalTools}`);
			console.log(`  Commands: ${merged.summary.totalCommands}`);
			if (merged.summary.conflictCount > 0) {
				console.log(`  Conflicts: ${chalk.yellow(merged.summary.conflictCount)}`);
			}
		} catch (error) {
			console.error(chalk.red('Failed to resolve:'), error);
			process.exit(1);
		}
	});
