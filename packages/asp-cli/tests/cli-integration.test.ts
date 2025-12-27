/**
 * Integration tests for asp CLI
 *
 * Tests full workflows: asp init → asp use → asp build → asp run (mock)
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, rm, readFile, stat, mkdir, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

describe('asp CLI integration', () => {
	let testDir: string;
	let catalogDir: string;
	let spacesDir: string;
	let tempDir: string;
	const cliPath = join(import.meta.dirname, '..', '..', 'dist', 'src', 'index.js');

	async function runCli(args: string[], env?: Record<string, string>): Promise<{ stdout: string; stderr: string }> {
		try {
			const result = await execFileAsync('node', [cliPath, ...args], {
				env: {
					...process.env,
					ASP_CATALOG_DIR: catalogDir,
					ASP_SPACES_DIR: spacesDir,
					ASP_TEMP_DIR: tempDir,
					NO_COLOR: '1',
					...env,
				},
				cwd: testDir,
			});
			return result;
		} catch (error: any) {
			// Return stdout/stderr even on non-zero exit
			return { stdout: error.stdout ?? '', stderr: error.stderr ?? error.message };
		}
	}

	before(async () => {
		testDir = await mkdtemp(join(tmpdir(), 'asp-cli-test-'));
		catalogDir = join(testDir, 'catalog');
		spacesDir = join(testDir, 'spaces');
		tempDir = join(testDir, 'tmp');
	});

	after(async () => {
		await rm(testDir, { recursive: true, force: true });
	});

	describe('help and version', () => {
		it('should show help', async () => {
			const { stdout } = await runCli(['--help']);
			assert.ok(stdout.includes('asp'));
			assert.ok(stdout.includes('init'));
			assert.ok(stdout.includes('use'));
			assert.ok(stdout.includes('catalog'));
		});

		it('should show version', async () => {
			const { stdout } = await runCli(['--version']);
			assert.ok(stdout.includes('0.1.0'));
		});
	});

	describe('catalog management', () => {
		it('should list empty catalog', async () => {
			const { stdout } = await runCli(['catalog', 'list']);
			assert.ok(stdout.includes('No catalog items found'));
		});

		it('should add skill to catalog', async () => {
			const { stdout, stderr } = await runCli([
				'catalog',
				'add',
				'skill',
				'test-skill',
				'-d',
				'A test skill for integration tests',
			]);
			assert.ok(stdout.includes('Added skill:test-skill') || stderr.includes('Added skill:test-skill'));
		});

		it('should add skill from file', async () => {
			const skillFile = join(testDir, 'my-skill.md');
			await writeFile(
				skillFile,
				`---
name: file-skill
description: Skill loaded from file
---

# File Skill

This skill was loaded from a file.

## Instructions

Do something useful.
`,
			);

			const { stdout } = await runCli(['catalog', 'add', 'skill', 'file-skill', '-f', skillFile]);
			assert.ok(stdout.includes('Added skill:file-skill'));
		});

		it('should add hook to catalog', async () => {
			const hookFile = join(testDir, 'test-hook.ts');
			await writeFile(
				hookFile,
				`/**
 * @hook Test Hook
 * @events PreToolUse
 * @description A test hook for validation
 */
export default async function hook(input: any) {
	return { decision: 'allow' as const };
}
`,
			);

			const { stdout } = await runCli(['catalog', 'add', 'hook', 'test-hook', '-f', hookFile]);
			assert.ok(stdout.includes('Added hook:test-hook'));
		});

		it('should add command to catalog', async () => {
			const { stdout } = await runCli([
				'catalog',
				'add',
				'command',
				'test-cmd',
				'-d',
				'A test command',
			]);
			assert.ok(stdout.includes('Added command:test-cmd'));
		});

		it('should list catalog items', async () => {
			const { stdout } = await runCli(['catalog', 'list']);
			assert.ok(stdout.includes('skills:'));
			assert.ok(stdout.includes('skill:test-skill'));
			assert.ok(stdout.includes('hooks:'));
			assert.ok(stdout.includes('hook:test-hook'));
		});

		it('should list catalog as JSON', async () => {
			const { stdout } = await runCli(['catalog', 'list', '--json']);
			const items = JSON.parse(stdout);
			assert.ok(Array.isArray(items));
			assert.ok(items.some((i: any) => i.id === 'test-skill'));
			assert.ok(items.some((i: any) => i.id === 'test-hook'));
		});

		it('should remove catalog item', async () => {
			// Add a temporary item
			await runCli(['catalog', 'add', 'skill', 'temp-skill', '-d', 'Temp']);

			const { stdout } = await runCli(['catalog', 'remove', 'skill:temp-skill']);
			assert.ok(stdout.includes('Removed skill:temp-skill'));
		});
	});

	describe('space workflow', () => {
		it('should initialize a new space', async () => {
			const { stdout } = await runCli(['init', 'test-space', '--description', 'Integration test space']);
			assert.ok(stdout.includes("Created space 'test-space'"));
		});

		it('should fail to init existing space', async () => {
			const { stderr, stdout } = await runCli(['init', 'test-space']);
			const output = stdout + stderr;
			assert.ok(output.includes('already exists'));
		});

		it('should add catalog items to space', async () => {
			const { stdout } = await runCli(['use', 'skill:test-skill', 'hook:test-hook', '-s', 'test-space']);
			assert.ok(stdout.includes('Added skill:test-skill'));
			assert.ok(stdout.includes('Added hook:test-hook'));
		});

		it('should list space contents', async () => {
			const { stdout } = await runCli(['list', '-s', 'test-space']);
			assert.ok(stdout.includes('skill:test-skill'));
			assert.ok(stdout.includes('hook:test-hook'));
		});

		it('should drop items from space', async () => {
			const { stdout } = await runCli(['drop', 'hook:test-hook', '-s', 'test-space']);
			// CLI uses "Removed" not "Dropped"
			assert.ok(stdout.includes('Removed hook:test-hook'));
		});

		it('should fail to add nonexistent catalog item', async () => {
			const { stderr, stdout } = await runCli(['use', 'skill:nonexistent', '-s', 'test-space']);
			const output = stdout + stderr;
			assert.ok(output.includes('not found') || output.includes('Failed'));
		});

		it('should list available spaces', async () => {
			const { stdout } = await runCli(['spaces']);
			assert.ok(stdout.includes('test-space'));
		});
	});

	describe('build workflow', () => {
		let buildSpace: string;

		before(async () => {
			// Create a space for build testing
			await runCli(['init', 'build-space']);
			await runCli(['use', 'skill:test-skill', 'hook:test-hook', '-s', 'build-space']);
			buildSpace = join(spacesDir, 'build-space');
		});

		it('should build a space', async () => {
			const outputDir = join(testDir, 'build-output');
			const { stdout, stderr } = await runCli(['build', 'build-space', '-o', outputDir]);

			// Check output was created - plugin.json is in .claude-plugin subdirectory
			const pluginJson = join(outputDir, '.claude-plugin', 'plugin.json');
			const stats = await stat(pluginJson);
			assert.ok(stats.isFile());

			const plugin = JSON.parse(await readFile(pluginJson, 'utf8'));
			assert.strictEqual(plugin.name, 'build-space');
		});

		it('should build with hook transpilation', async () => {
			const outputDir = join(testDir, 'build-output-2');
			await runCli(['build', 'build-space', '-o', outputDir]);

			// Check hooks.json was created
			const hooksJson = join(outputDir, 'hooks', 'hooks.json');
			const stats = await stat(hooksJson);
			assert.ok(stats.isFile());

			const hooks = JSON.parse(await readFile(hooksJson, 'utf8'));
			assert.ok(hooks.hooks.PreToolUse);

			// Check that hook JS file exists (hooks.json contains the config)
			const hookConfig = hooks.hooks.PreToolUse[0];
			assert.ok(hookConfig.hooks.length > 0);
		});
	});

	describe('resolve workflow', () => {
		before(async () => {
			// Create another space for composition testing
			await runCli(['init', 'space-a']);
			await runCli(['init', 'space-b']);
			await runCli(['use', 'skill:test-skill', '-s', 'space-a']);
			await runCli(['use', 'skill:file-skill', '-s', 'space-b']);
		});

		it('should resolve single space', async () => {
			const { stdout } = await runCli(['resolve', 'space-a']);
			assert.ok(stdout.includes('test-skill'));
		});

		it('should resolve multiple spaces', async () => {
			const { stdout } = await runCli(['resolve', 'space-a,space-b']);
			// Output includes "Resolved merge of:" and "Skills:"
			assert.ok(stdout.includes('Resolved merge') || stdout.includes('Skills'));
		});
	});

	describe('pack/unpack workflow', () => {
		it('should pack a space', async () => {
			const archivePath = join(testDir, 'test-space.aspk');
			const { stdout, stderr } = await runCli(['pack', 'test-space', '-o', archivePath]);
			// Spinner output uses "Packed to" with ora
			const output = stdout + stderr;
			assert.ok(output.includes('Packed') || output.includes('Created') || output.includes('aspk'),
				`Expected 'Packed' or 'Created' or 'aspk' in output: ${output}`);

			const stats = await stat(archivePath);
			assert.ok(stats.isFile());
			assert.ok(stats.size > 0);
		});

		it('should unpack a space', async () => {
			const archivePath = join(testDir, 'test-space.aspk');
			const destDir = join(testDir, 'unpacked-space');
			const { stdout, stderr } = await runCli(['unpack', archivePath, '-o', destDir]);
			// Spinner output uses "Unpacked to" with ora
			const output = stdout + stderr;
			assert.ok(output.includes('Unpacked') || output.includes('Extracted') || output.includes('files'),
				`Expected 'Unpacked' or 'Extracted' or 'files' in output: ${output}`);

			// Verify contents
			const spaceJson = join(destDir, '.asp', 'space.json');
			const stats = await stat(spaceJson);
			assert.ok(stats.isFile());
		});
	});

	describe('local directory mode', () => {
		let localDir: string;

		before(async () => {
			localDir = join(testDir, 'local-space');
			await mkdir(localDir, { recursive: true });
		});

		it('should init in local directory', async () => {
			const { stdout } = await runCli(['init', 'local-test', '-d', localDir]);
			assert.ok(stdout.includes("Created space 'local-test'"));

			// Verify .asp directory was created
			const aspDir = join(localDir, '.asp');
			const stats = await stat(aspDir);
			assert.ok(stats.isDirectory());
		});

		it('should use with local directory', async () => {
			const { stdout } = await runCli(['use', 'skill:test-skill', '-s', localDir]);
			assert.ok(stdout.includes('Added skill:test-skill'));
		});

		it('should list local directory contents', async () => {
			const { stdout } = await runCli(['list', '-s', localDir]);
			assert.ok(stdout.includes('skill:test-skill'));
		});
	});

	/**
	 * E2E tests for Claude Code plugin integration.
	 * These tests verify that materialized spaces produce correct plugin format
	 * that Claude Code can consume via --plugin-dir.
	 */
	describe('Claude Code E2E: single space', () => {
		let e2eSpace: string;
		let pluginDir: string;

		before(async () => {
			// Create a comprehensive test space
			await runCli(['init', 'e2e-single']);
			await runCli(['use', 'skill:test-skill', 'hook:test-hook', 'command:test-cmd', '-s', 'e2e-single']);
			e2eSpace = join(spacesDir, 'e2e-single');
			pluginDir = join(testDir, 'e2e-single-plugin');
		});

		it('should generate valid plugin.json for single space', async () => {
			await runCli(['build', 'e2e-single', '-o', pluginDir]);

			// Verify .claude-plugin/plugin.json structure
			const pluginJsonPath = join(pluginDir, '.claude-plugin', 'plugin.json');
			const stats = await stat(pluginJsonPath);
			assert.ok(stats.isFile(), 'plugin.json should exist');

			const plugin = JSON.parse(await readFile(pluginJsonPath, 'utf8'));
			assert.strictEqual(plugin.name, 'e2e-single');
			assert.ok(plugin.version, 'plugin should have version');
		});

		it('should generate skills directory with SKILL.md files', async () => {
			const skillsDir = join(pluginDir, 'skills');
			const skillDir = join(skillsDir, 'test-skill');
			const skillMd = join(skillDir, 'SKILL.md');

			const stats = await stat(skillMd);
			assert.ok(stats.isFile(), 'SKILL.md should exist');

			const content = await readFile(skillMd, 'utf8');
			assert.ok(content.includes('test skill'), 'Skill content should be present');
		});

		it('should generate hooks directory with hooks.json', async () => {
			const hooksDir = join(pluginDir, 'hooks');
			const hooksJson = join(hooksDir, 'hooks.json');

			const stats = await stat(hooksJson);
			assert.ok(stats.isFile(), 'hooks.json should exist');

			const hooks = JSON.parse(await readFile(hooksJson, 'utf8'));
			assert.ok(hooks.hooks, 'Should have hooks object');
			assert.ok(hooks.hooks.PreToolUse, 'Should have PreToolUse hook');
		});

		it('should transpile TypeScript hooks to JavaScript', async () => {
			const hooksDir = join(pluginDir, 'hooks');
			const hooksJson = JSON.parse(await readFile(join(hooksDir, 'hooks.json'), 'utf8'));

			// Get the first hook config
			const preToolHooks = hooksJson.hooks.PreToolUse;
			assert.ok(preToolHooks && preToolHooks.length > 0, 'Should have PreToolUse hooks');

			const hookConfig = preToolHooks[0];
			assert.ok(hookConfig.hooks.length > 0, 'Hook config should have hooks');

			// hooks[0] is an object with type and command fields for Claude Code format
			const hookEntry = hookConfig.hooks[0];
			assert.strictEqual(hookEntry.type, 'command', 'Hook should be command type');
			assert.ok(hookEntry.command.includes('.js'), 'Hook command should reference JS file');

			// Verify compiled JS file exists in .asp/compiled/hooks
			const compiledDir = join(pluginDir, '.asp', 'compiled', 'hooks');
			const jsFiles = await readdir(compiledDir);
			assert.ok(jsFiles.length > 0, 'Should have compiled JS files');

			// Verify it's valid JS (no TypeScript annotations)
			const jsPath = join(compiledDir, jsFiles[0]);
			const content = await readFile(jsPath, 'utf8');
			assert.ok(!content.includes(': any'), 'Should not have TypeScript type annotations');
		});

		it('should generate commands directory', async () => {
			const commandsDir = join(pluginDir, 'commands');
			const cmdFile = join(commandsDir, 'test-cmd.md');

			const stats = await stat(cmdFile);
			assert.ok(stats.isFile(), 'Command file should exist');

			const content = await readFile(cmdFile, 'utf8');
			assert.ok(content.includes('test command') || content.includes('Command'), 'Command content should be present');
		});

		it('should produce claude-compatible directory structure', async () => {
			// Verify complete structure that --plugin-dir expects
			const requiredPaths = [
				'.claude-plugin/plugin.json',
				'skills',
				'hooks/hooks.json',
				'commands',
			];

			for (const p of requiredPaths) {
				const fullPath = join(pluginDir, p);
				try {
					await stat(fullPath);
				} catch (error) {
					assert.fail(`Required path missing: ${p}`);
				}
			}
		});
	});

	/**
	 * E2E tests for composed spaces with Claude Code.
	 * Tests merging multiple spaces and conflict resolution.
	 */
	describe('Claude Code E2E: composed spaces', () => {
		let composedPluginDir: string;

		before(async () => {
			// Create two spaces with different skills
			await runCli(['init', 'compose-a']);
			await runCli(['init', 'compose-b']);
			await runCli(['use', 'skill:test-skill', '-s', 'compose-a']);
			await runCli(['use', 'skill:file-skill', 'hook:test-hook', '-s', 'compose-b']);
			composedPluginDir = join(testDir, 'composed-plugin');
		});

		it('should build composed spaces to single plugin', async () => {
			const { stdout, stderr } = await runCli(['build', 'compose-a,compose-b', '-o', composedPluginDir]);

			// Verify plugin.json exists
			const pluginJsonPath = join(composedPluginDir, '.claude-plugin', 'plugin.json');
			const stats = await stat(pluginJsonPath);
			assert.ok(stats.isFile(), 'plugin.json should exist for composed spaces');

			const plugin = JSON.parse(await readFile(pluginJsonPath, 'utf8'));
			// Composed spaces typically use merged name or first space name
			assert.ok(plugin.name, 'plugin should have name');
		});

		it('should merge skills from both spaces', async () => {
			const skillsDir = join(composedPluginDir, 'skills');

			// Both skills should be present
			const skill1 = join(skillsDir, 'test-skill', 'SKILL.md');
			const skill2 = join(skillsDir, 'file-skill', 'SKILL.md');

			const stats1 = await stat(skill1);
			const stats2 = await stat(skill2);

			assert.ok(stats1.isFile(), 'test-skill should be merged');
			assert.ok(stats2.isFile(), 'file-skill should be merged');
		});

		it('should include hooks from composed spaces', async () => {
			const hooksJson = join(composedPluginDir, 'hooks', 'hooks.json');
			const stats = await stat(hooksJson);
			assert.ok(stats.isFile(), 'hooks.json should exist');

			const hooks = JSON.parse(await readFile(hooksJson, 'utf8'));
			assert.ok(hooks.hooks.PreToolUse, 'Hook from compose-b should be present');
		});

		it('should handle conflict resolution (last space wins)', async () => {
			// Create spaces with conflicting skill
			await runCli(['init', 'conflict-a']);
			await runCli(['init', 'conflict-b']);
			await runCli(['use', 'skill:test-skill', '-s', 'conflict-a']);
			await runCli(['use', 'skill:test-skill', '-s', 'conflict-b']); // Same skill

			const conflictDir = join(testDir, 'conflict-plugin');
			const { stdout, stderr } = await runCli(['build', 'conflict-a,conflict-b', '-o', conflictDir]);

			// Build should succeed (last wins)
			const pluginJsonPath = join(conflictDir, '.claude-plugin', 'plugin.json');
			const stats = await stat(pluginJsonPath);
			assert.ok(stats.isFile(), 'Build should succeed with conflicts');

			// Only one skill should exist (not duplicated)
			const skillsDir = join(conflictDir, 'skills');
			const skillDir = join(skillsDir, 'test-skill');
			const skillStats = await stat(skillDir);
			assert.ok(skillStats.isDirectory(), 'Skill should exist (last wins)');
		});

		it('should generate valid plugin structure for claude --plugin-dir', async () => {
			// Verify structure is usable by claude --plugin-dir
			const requiredPaths = [
				'.claude-plugin/plugin.json',
				'skills',
				'hooks/hooks.json',
			];

			for (const p of requiredPaths) {
				const fullPath = join(composedPluginDir, p);
				try {
					await stat(fullPath);
				} catch (error) {
					assert.fail(`Required path missing in composed plugin: ${p}`);
				}
			}

			// Verify plugin.json has required fields for Claude Code
			const plugin = JSON.parse(await readFile(join(composedPluginDir, '.claude-plugin', 'plugin.json'), 'utf8'));
			assert.ok(plugin.name, 'Plugin must have name');
			assert.ok(plugin.version, 'Plugin must have version');
		});
	});
});
