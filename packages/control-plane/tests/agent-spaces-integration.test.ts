/**
 * Tests for AgentSpacesService - control-plane integration with agent-spaces
 *
 * These tests verify that control-plane correctly:
 * - Loads spaces from the catalog
 * - Materializes single and composed spaces
 * - Caches materialized spaces with TTL
 * - Handles binding model (legacy projectId and new spaces array)
 */

import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, rm, stat, readFile, mkdir, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Catalog, SpaceStore } from '@lherron/agent-spaces';
import type { Binding } from '@lherron/shared';
import { AgentSpacesService, type AgentSpacesConfig } from '../src/agent-spaces-integration.js';

describe('AgentSpacesService', () => {
	let testDir: string;
	let catalogDir: string;
	let spacesDir: string;
	let tempDir: string;
	let catalog: Catalog;
	let config: AgentSpacesConfig;

	before(async () => {
		testDir = await mkdtemp(join(tmpdir(), 'cp-agent-spaces-test-'));
		catalogDir = join(testDir, 'catalog');
		spacesDir = join(testDir, 'spaces');
		tempDir = join(testDir, 'temp');

		await mkdir(catalogDir, { recursive: true });
		await mkdir(spacesDir, { recursive: true });
		await mkdir(tempDir, { recursive: true });

		// Initialize catalog with test items
		catalog = new Catalog({ rootDir: catalogDir });
		await catalog.skills.writeMarkdown('skill-1', '# Skill 1\n\nFirst skill for testing.');
		await catalog.skills.writeMarkdown('skill-2', '# Skill 2\n\nSecond skill for testing.');
		await catalog.hooks.writeHook({
			hookId: 'hook-1',
			name: 'hook-1',
			events: ['PreToolUse'],
			typescript: `
export default async function hook(input: any) {
  return { decision: 'allow' };
}
`,
		});
		await catalog.commands.writeCommand({
			commandId: 'cmd-1',
			name: 'cmd-1',
			description: 'Test command',
			markdown: '---\nname: cmd-1\ndescription: Test command\n---\n\n# Test Command',
		});

		// Create test spaces
		const space1 = new SpaceStore({
			name: 'space-1',
			rootDir: join(spacesDir, 'space-1'),
			catalog,
		});
		await space1.init();
		await space1.use(['skill:skill-1', 'hook:hook-1']);

		const space2 = new SpaceStore({
			name: 'space-2',
			rootDir: join(spacesDir, 'space-2'),
			catalog,
		});
		await space2.init();
		await space2.use(['skill:skill-2', 'command:cmd-1']);

		config = {
			catalogDir,
			spacesDir,
			tempDir,
			materializeTtlMs: 60000, // 1 minute for tests
		};
	});

	after(async () => {
		await rm(testDir, { recursive: true, force: true });
	});

	describe('hasSpace', () => {
		it('should return true for existing space', () => {
			const service = new AgentSpacesService(config);
			assert.strictEqual(service.hasSpace('space-1'), true);
			assert.strictEqual(service.hasSpace('space-2'), true);
		});

		it('should return false for non-existent space', () => {
			const service = new AgentSpacesService(config);
			assert.strictEqual(service.hasSpace('nonexistent'), false);
		});
	});

	describe('loadSpace', () => {
		it('should load existing space', async () => {
			const service = new AgentSpacesService(config);
			const store = await service.loadSpace('space-1');

			assert.ok(store);
			const refs = store.listRefs();
			assert.ok(refs.some((r) => r.catalog.includes('skill-1')));
			assert.ok(refs.some((r) => r.catalog.includes('hook-1')));
		});

		it('should throw for non-existent space', async () => {
			const service = new AgentSpacesService(config);

			await assert.rejects(async () => {
				await service.loadSpace('nonexistent');
			}, /Space not found/);
		});
	});

	describe('materializeSpaces', () => {
		it('should materialize single space', async () => {
			const service = new AgentSpacesService(config);
			const result = await service.materializeSpaces(['space-1']);

			assert.ok(result.materializeId);
			assert.deepStrictEqual(result.spaces, ['space-1']);
			assert.ok(result.outputDir.includes(tempDir));
			assert.ok(result.manifest);
			assert.ok(result.materializedAt > 0);
			assert.ok(result.expiresAt > result.materializedAt);

			// Verify plugin.json was created
			const pluginJsonPath = join(result.outputDir, '.claude-plugin', 'plugin.json');
			const stats = await stat(pluginJsonPath);
			assert.ok(stats.isFile());

			// Verify skills were materialized
			const skillPath = join(result.outputDir, 'skills', 'skill-1', 'SKILL.md');
			const skillStats = await stat(skillPath);
			assert.ok(skillStats.isFile());

			// Cleanup
			await rm(result.outputDir, { recursive: true, force: true });
		});

		it('should materialize composed spaces', async () => {
			const service = new AgentSpacesService(config);
			const result = await service.materializeSpaces(['space-1', 'space-2']);

			assert.deepStrictEqual(result.spaces, ['space-1', 'space-2']);

			// Verify both spaces' content is present
			const skill1Path = join(result.outputDir, 'skills', 'skill-1', 'SKILL.md');
			const skill2Path = join(result.outputDir, 'skills', 'skill-2', 'SKILL.md');

			const stats1 = await stat(skill1Path);
			const stats2 = await stat(skill2Path);

			assert.ok(stats1.isFile(), 'skill-1 should be present');
			assert.ok(stats2.isFile(), 'skill-2 should be present');

			// Verify manifest reports correct counts
			assert.strictEqual(result.manifest.skills.length, 2);
			assert.strictEqual(result.manifest.hooks.length, 1); // From space-1
			assert.strictEqual(result.manifest.commands.length, 1); // From space-2

			// Cleanup
			await rm(result.outputDir, { recursive: true, force: true });
		});

		it('should cache materialized spaces', async () => {
			const service = new AgentSpacesService(config);

			// First materialization
			const result1 = await service.materializeSpaces(['space-1']);
			// Second call on same service instance should return cached
			const result2 = await service.materializeSpaces(['space-1']);

			// Both should reference the same materialized space
			assert.strictEqual(result1.materializeId, result2.materializeId, 'Cache should return same materialization');
			assert.strictEqual(result1.outputDir, result2.outputDir, 'Cache should return same output directory');
			assert.strictEqual(result1, result2, 'Should return exact same object reference from cache');

			// Cleanup
			await rm(result1.outputDir, { recursive: true, force: true });
		});
	});

	describe('materializeForBinding', () => {
		it('should materialize for new spaces array binding', async () => {
			const service = new AgentSpacesService(config);

			const binding: Binding = {
				bindingId: 'test-binding',
				gatewayId: 'test-gateway',
				conversation: { kind: 'discord', workspaceId: 'guild', channelId: 'chan' },
				spaces: ['space-1', 'space-2'],
				createdAt: Date.now(),
			};

			const result = await service.materializeForBinding(binding);

			assert.ok(result);
			assert.deepStrictEqual(result!.spaces, ['space-1', 'space-2']);
			assert.strictEqual(result!.manifest.skills.length, 2);

			// Cleanup
			await rm(result!.outputDir, { recursive: true, force: true });
		});

		it('should materialize for legacy projectId binding', async () => {
			const service = new AgentSpacesService(config);

			const binding: Binding = {
				bindingId: 'test-binding',
				gatewayId: 'test-gateway',
				conversation: { kind: 'discord', workspaceId: 'guild', channelId: 'chan' },
				projectId: 'space-1', // Legacy model
				createdAt: Date.now(),
			};

			const result = await service.materializeForBinding(binding);

			assert.ok(result);
			assert.deepStrictEqual(result!.spaces, ['space-1']);

			// Cleanup
			await rm(result!.outputDir, { recursive: true, force: true });
		});

		it('should return null for binding without spaces', async () => {
			const service = new AgentSpacesService(config);

			const binding: Binding = {
				bindingId: 'test-binding',
				gatewayId: 'test-gateway',
				conversation: { kind: 'discord', workspaceId: 'guild', channelId: 'chan' },
				projectId: 'nonexistent-space', // Not in spaces dir
				createdAt: Date.now(),
			};

			const result = await service.materializeForBinding(binding);

			assert.strictEqual(result, null);
		});
	});

	describe('service lifecycle', () => {
		it('should start and stop cleanup interval', async () => {
			const service = new AgentSpacesService(config);

			// Start service
			service.start();

			// Verify it can be stopped without error
			service.stop();
		});
	});

	describe('plugin format validation', () => {
		it('should generate valid Claude Code plugin structure', async () => {
			const service = new AgentSpacesService(config);
			const result = await service.materializeSpaces(['space-1']);

			// Verify Claude Code plugin structure
			const requiredPaths = [
				'.claude-plugin/plugin.json',
				'skills',
				'hooks/hooks.json',
			];

			for (const p of requiredPaths) {
				const fullPath = join(result.outputDir, p);
				try {
					await stat(fullPath);
				} catch {
					assert.fail(`Required path missing: ${p}`);
				}
			}

			// Verify plugin.json content
			const pluginJson = JSON.parse(
				await readFile(join(result.outputDir, '.claude-plugin', 'plugin.json'), 'utf8'),
			);
			assert.ok(pluginJson.name);
			assert.ok(pluginJson.version);

			// Verify hooks.json structure
			const hooksJson = JSON.parse(
				await readFile(join(result.outputDir, 'hooks', 'hooks.json'), 'utf8'),
			);
			assert.ok(hooksJson.hooks);
			assert.ok(hooksJson.hooks.PreToolUse);

			// Cleanup
			await rm(result.outputDir, { recursive: true, force: true });
		});

		it('should transpile TypeScript hooks to JavaScript', async () => {
			const service = new AgentSpacesService(config);
			const result = await service.materializeSpaces(['space-1']);

			const hooksJson = JSON.parse(
				await readFile(join(result.outputDir, 'hooks', 'hooks.json'), 'utf8'),
			);

			const preToolHooks = hooksJson.hooks.PreToolUse;
			assert.ok(preToolHooks && preToolHooks.length > 0);

			const hookConfig = preToolHooks[0];
			assert.ok(hookConfig.hooks.length > 0, 'Should have hooks entries');

			// hooks[0] is an object with type and command fields for Claude Code format
			const hookEntry = hookConfig.hooks[0];
			assert.strictEqual(hookEntry.type, 'command', 'Hook should be command type');
			assert.ok(hookEntry.command.includes('.js'), 'Hook command should reference JS file');

			// Verify compiled JS file exists in .asp/compiled/hooks
			const compiledDir = join(result.outputDir, '.asp', 'compiled', 'hooks');
			const jsFiles = await readdir(compiledDir);
			assert.ok(jsFiles.length > 0, 'Should have compiled JS files');

			// Verify it's valid JS (no TypeScript annotations)
			const jsPath = join(compiledDir, jsFiles[0]);
			const content = await readFile(jsPath, 'utf8');
			assert.ok(!content.includes(': any'), 'Should not have TypeScript annotations');
			assert.ok(content.includes('function'), 'Should be valid JavaScript');

			// Cleanup
			await rm(result.outputDir, { recursive: true, force: true });
		});
	});
});
