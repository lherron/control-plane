/**
 * asp catalog - Manage the global catalog
 */

import { Command } from 'commander';
import chalk from 'chalk';
import { readFile } from 'node:fs/promises';
import { resolve, isAbsolute } from 'node:path';
import {
	Catalog,
	parseSkillFrontmatter,
	parseCommandFrontmatter,
	extractJSDocMetadata,
} from '@lherron/agent-spaces';
import { getConfig } from '../config.js';

export const catalogCommand = new Command('catalog').description('Manage the global catalog');

// List catalog items
catalogCommand
	.command('list')
	.description('List catalog items')
	.argument('[type]', 'Filter by type: skills, hooks, tools, commands')
	.option('--json', 'Output as JSON')
	.action(async (type: string | undefined, options: { json?: boolean }) => {
		try {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

			const items = await catalog.listAll();

			// Filter by type
			const filtered = type
				? items.filter((i) => i.type === type || i.type + 's' === type)
				: items;

			if (options.json) {
				console.log(JSON.stringify(filtered, null, 2));
				return;
			}

			if (filtered.length === 0) {
				console.log(chalk.yellow('No catalog items found.'));
				console.log(`Add items with 'asp catalog add <type> <name>'`);
				return;
			}

			// Group by type
			const byType = new Map<string, string[]>();
			for (const item of filtered) {
				const list = byType.get(item.type) ?? [];
				list.push(item.id);
				byType.set(item.type, list);
			}

			console.log(chalk.bold(`Catalog: ${config.catalogDir}`));
			console.log('');

			for (const [itemType, ids] of byType) {
				console.log(chalk.cyan.bold(`${itemType}s:`));
				for (const id of ids) {
					console.log(`  ${itemType}:${id}`);
				}
				console.log('');
			}
		} catch (error) {
			console.error(chalk.red('Failed to list catalog:'), error);
			process.exit(1);
		}
	});

// Add skill to catalog
catalogCommand
	.command('add')
	.description('Add an item to the catalog')
	.argument('<type>', 'Item type: skill, hook, tool, command')
	.argument('<name>', 'Item name/id')
	.option('-f, --file <path>', 'Source file')
	.option('-d, --description <text>', 'Item description')
	.option('-e, --events <events>', 'Hook events (comma-separated)')
	.action(
		async (
			type: string,
			name: string,
			options: { file?: string; description?: string; events?: string },
		) => {
			try {
				const config = getConfig();
				const catalog = new Catalog({ rootDir: config.catalogDir });

				switch (type) {
					case 'skill': {
						let markdown: string;
						if (options.file) {
							const filePath = isAbsolute(options.file)
								? options.file
								: resolve(process.cwd(), options.file);
							markdown = await readFile(filePath, 'utf8');
						} else {
							markdown = `# ${name}\n\n${options.description ?? 'A skill'}\n`;
						}

						const { frontmatter } = parseSkillFrontmatter(markdown);
						await catalog.skills.writeMarkdown(name, markdown, {
							name: frontmatter.name ?? name,
							description: frontmatter.description ?? options.description,
						});
						console.log(chalk.green(`Added skill:${name}`));
						break;
					}

					case 'hook': {
						if (!options.file) {
							console.error(chalk.red('Hook requires --file option with TypeScript source'));
							process.exit(1);
						}
						const filePath = isAbsolute(options.file)
							? options.file
							: resolve(process.cwd(), options.file);
						const typescript = await readFile(filePath, 'utf8');

						const jsdoc = extractJSDocMetadata(typescript);
						const events = options.events
							? options.events.split(',').map((e) => e.trim())
							: jsdoc.events ?? ['PreToolUse'];

						await catalog.hooks.writeHook({
							hookId: name,
							name: jsdoc.name ?? name,
							events,
							typescript,
							description: jsdoc.description ?? options.description,
							timeout: jsdoc.timeout,
						});
						console.log(chalk.green(`Added hook:${name}`));
						break;
					}

					case 'tool': {
						if (!options.file) {
							console.error(chalk.red('Tool requires --file option with TypeScript source'));
							process.exit(1);
						}
						const filePath = isAbsolute(options.file)
							? options.file
							: resolve(process.cwd(), options.file);
						const typescript = await readFile(filePath, 'utf8');

						const jsdoc = extractJSDocMetadata(typescript);
						await catalog.tools.writeTool({
							toolId: name,
							name: jsdoc.name ?? name,
							description: jsdoc.description ?? options.description ?? 'A tool',
							schema: {}, // Would need to extract from TypeScript
							typescript,
						});
						console.log(chalk.green(`Added tool:${name}`));
						break;
					}

					case 'command': {
						let markdown: string;
						if (options.file) {
							const filePath = isAbsolute(options.file)
								? options.file
								: resolve(process.cwd(), options.file);
							markdown = await readFile(filePath, 'utf8');
						} else {
							markdown = `---
name: ${name}
description: ${options.description ?? 'A command'}
---

# ${name}

${options.description ?? 'Command instructions here.'}
`;
						}

						const { frontmatter } = parseCommandFrontmatter(markdown);
						await catalog.commands.writeCommand({
							commandId: name,
							name: frontmatter.name,
							description: frontmatter.description,
							markdown,
							allowedTools: frontmatter.allowedTools,
						});
						console.log(chalk.green(`Added command:${name}`));
						break;
					}

					default:
						console.error(
							chalk.red(`Unknown type: ${type}. Use skill, hook, tool, or command.`),
						);
						process.exit(1);
				}
			} catch (error) {
				console.error(chalk.red('Failed to add to catalog:'), error);
				process.exit(1);
			}
		},
	);

// Remove from catalog
catalogCommand
	.command('remove')
	.description('Remove an item from the catalog')
	.argument('<ref>', 'Item reference (e.g., skill:code-review)')
	.action(async (ref: string) => {
		try {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

			const removed = await catalog.remove(ref);
			if (removed) {
				console.log(chalk.green(`Removed ${ref}`));
			} else {
				console.log(chalk.yellow(`${ref} not found`));
			}
		} catch (error) {
			console.error(chalk.red('Failed to remove from catalog:'), error);
			process.exit(1);
		}
	});
