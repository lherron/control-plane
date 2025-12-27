/**
 * asp run - Run Claude Code with composed spaces
 */

import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Catalog, SpaceStore, Materializer, remove } from '@lherron/agent-spaces';
import { getConfig, resolveSpacePath, parseSpaceList, getSpaceName } from '../config.js';

export const runCommand = new Command('run')
	.description('Run Claude Code with composed spaces')
	.argument('<spaces>', 'Comma-separated list of spaces')
	.argument('[prompt]', 'Initial prompt')
	.option('--resume', 'Resume last session')
	.option('--debug', 'Verbose output')
	.option('-p, --print', 'Non-interactive mode (print output)')
	.action(
		async (
			spacesArg: string,
			prompt: string | undefined,
			options: { resume?: boolean; debug?: boolean; print?: boolean },
		) => {
			const config = getConfig();
			const catalog = new Catalog({ rootDir: config.catalogDir });

			const spaceNames = parseSpaceList(spacesArg);

			// Build phase
			const spinner = ora('Preparing spaces...').start();

			try {
				const stores: SpaceStore[] = [];

				for (const name of spaceNames) {
					const spacePath = await resolveSpacePath(name);
					const store = new SpaceStore({
						name: getSpaceName(spacePath),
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

				// Materialize to temp directory
				const tempDir = join(config.tempDir, `merged-${randomUUID().slice(0, 8)}`);
				const materializer = new Materializer({ catalog });

				spinner.text = 'Materializing spaces...';
				const manifest = await materializer.materialize(stores, {
					outputDir: tempDir,
					format: 'plugin',
					clean: true,
				});

				if (manifest.conflicts.length > 0) {
					spinner.warn(
						`Merged with ${manifest.conflicts.length} conflict(s) (last space wins)`,
					);
				} else {
					spinner.succeed('Spaces ready');
				}

				if (options.debug) {
					console.log(chalk.gray(`Plugin dir: ${tempDir}`));
					console.log(chalk.gray(`Skills: ${manifest.skills.length}`));
					console.log(chalk.gray(`Hooks: ${manifest.hooks.length}`));
					console.log(chalk.gray(`Commands: ${manifest.commands.length}`));
				}

				// Build claude command
				const args = ['--plugin-dir', tempDir];

				if (options.resume) {
					args.push('--resume');
				}

				if (options.print) {
					args.push('--print');
				}

				if (prompt) {
					args.push('-p', prompt);
				}

				console.log('');
				console.log(chalk.cyan(`Starting Claude Code with ${spaceNames.join(', ')}...`));
				console.log('');

				// Run claude
				const claude = spawn('claude', args, {
					stdio: 'inherit',
					shell: true,
				});

				claude.on('error', (error) => {
					console.error(chalk.red('Failed to start Claude:'), error.message);
					console.log(
						chalk.yellow('Make sure Claude Code is installed: npm install -g @anthropic-ai/claude-code'),
					);
					process.exit(1);
				});

				claude.on('close', async (code) => {
					// Cleanup temp directory
					if (!options.debug) {
						try {
							await remove(tempDir);
						} catch {
							// Ignore cleanup errors
						}
					} else {
						console.log(chalk.gray(`Keeping plugin dir for debugging: ${tempDir}`));
					}

					process.exit(code ?? 0);
				});

				// Handle signals
				const cleanup = async () => {
					claude.kill();
					if (!options.debug) {
						try {
							await remove(tempDir);
						} catch {
							// Ignore
						}
					}
				};

				process.on('SIGINT', cleanup);
				process.on('SIGTERM', cleanup);
			} catch (error) {
				spinner.fail('Failed to prepare spaces');
				console.error(chalk.red(error instanceof Error ? error.message : String(error)));
				process.exit(1);
			}
		},
	);
