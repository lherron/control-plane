/**
 * asp list - List contents of a space
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { Catalog, SpaceStore } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, getSpaceName } from '../config.js';

export const listCommand = new Command('list')
	.description('List contents of a space')
	.argument('[type]', 'Filter by type: skills, hooks, tools, commands')
	.option('-s, --space <name>', 'Space to list (defaults to current directory)')
	.option('--json', 'Output as JSON')
	.action(async (type: string | undefined, options: { space?: string; json?: boolean }) => {
		try {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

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

			const refs = store.listRefs();
			const local = store.listLocal();

			if (options.json) {
				const output = { refs, local };
				console.log(JSON.stringify(output, null, 2));
				return;
			}

			console.log(chalk.bold(`Space: ${spaceName}`));
			console.log(`Path: ${spacePath}`);
			console.log('');

			// Filter by type if specified
			const showType = (t: string) => !type || type === t || type === `${t}s`;

			if (showType('skill')) {
				const skillRefs = refs.filter((r) => r.catalog.startsWith('skill:'));
				console.log(chalk.cyan.bold('Skills:'));
				if (skillRefs.length === 0 && local.skills.length === 0) {
					console.log('  (none)');
				} else {
					for (const ref of skillRefs) {
						console.log(`  ${chalk.green('+')} ${ref.catalog} ${chalk.gray('(catalog)')}`);
					}
					for (const skill of local.skills) {
						console.log(`  ${chalk.blue('*')} ${skill.name} ${chalk.gray('(local)')}`);
					}
				}
				console.log('');
			}

			if (showType('hook')) {
				const hookRefs = refs.filter((r) => r.catalog.startsWith('hook:'));
				console.log(chalk.cyan.bold('Hooks:'));
				if (hookRefs.length === 0 && local.hooks.length === 0) {
					console.log('  (none)');
				} else {
					for (const ref of hookRefs) {
						console.log(`  ${chalk.green('+')} ${ref.catalog} ${chalk.gray('(catalog)')}`);
					}
					for (const hook of local.hooks) {
						console.log(
							`  ${chalk.blue('*')} ${hook.name} [${hook.events.join(', ')}] ${chalk.gray('(local)')}`,
						);
					}
				}
				console.log('');
			}

			if (showType('tool')) {
				const toolRefs = refs.filter((r) => r.catalog.startsWith('tool:'));
				console.log(chalk.cyan.bold('Tools:'));
				if (toolRefs.length === 0 && local.tools.length === 0) {
					console.log('  (none)');
				} else {
					for (const ref of toolRefs) {
						console.log(`  ${chalk.green('+')} ${ref.catalog} ${chalk.gray('(catalog)')}`);
					}
					for (const tool of local.tools) {
						console.log(`  ${chalk.blue('*')} ${tool.name} ${chalk.gray('(local)')}`);
					}
				}
				console.log('');
			}

			if (showType('command')) {
				const commandRefs = refs.filter((r) => r.catalog.startsWith('command:'));
				console.log(chalk.cyan.bold('Commands:'));
				if (commandRefs.length === 0 && local.commands.length === 0) {
					console.log('  (none)');
				} else {
					for (const ref of commandRefs) {
						console.log(`  ${chalk.green('+')} ${ref.catalog} ${chalk.gray('(catalog)')}`);
					}
					for (const cmd of local.commands) {
						console.log(`  ${chalk.blue('*')} /${cmd.name} ${chalk.gray('(local)')}`);
					}
				}
			}
		} catch (error) {
			console.error(chalk.red('Failed to list space:'), error);
			process.exit(1);
		}
	});
