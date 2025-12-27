/**
 * Tests for Materializer
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Catalog } from '../src/catalog/index.js';
import { SpaceStore } from '../src/space/space-store.js';
import { Materializer } from '../src/materializer/materializer.js';

describe('Materializer', () => {
	let testDir: string;
	let catalog: Catalog;
	let materializer: Materializer;

	before(async () => {
		testDir = await mkdtemp(join(tmpdir(), 'asp-materializer-test-'));
		catalog = new Catalog({ rootDir: join(testDir, 'catalog') });
		materializer = new Materializer({ catalog });

		// Setup catalog
		await catalog.skills.writeMarkdown('skill-1', '# Skill 1\n\nFirst skill content.');
		await catalog.skills.writeMarkdown('skill-2', '# Skill 2\n\nSecond skill content.');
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
			description: 'Command 1',
			markdown: '---\nname: cmd-1\ndescription: Command 1\n---\n\n# Command 1\n\nDo something.',
		});
	});

	after(async () => {
		await rm(testDir, { recursive: true, force: true });
	});

	describe('build', () => {
		it('should build a single space', async () => {
			const spaceDir = join(testDir, 'spaces', 'build-test');
			const store = new SpaceStore({
				name: 'build-test',
				rootDir: spaceDir,
				catalog,
			});
			await store.init();
			await store.use(['skill:skill-1', 'hook:hook-1']);

			const manifest = await materializer.build(store);

			assert.ok(manifest.outputDir.includes('compiled'));
			assert.strictEqual(manifest.skills.length, 1);
			assert.strictEqual(manifest.hooks.length, 1);

			// Check that hook was transpiled
			const hookPath = manifest.hooks[0].compiledPath;
			const hookContent = await readFile(hookPath, 'utf8');
			assert.ok(hookContent.includes('function'), 'Should be transpiled JS');
			assert.ok(!hookContent.includes(': any'), 'Should not have TS type annotations');
		});
	});

	describe('resolve', () => {
		it('should preview merge without writing files', async () => {
			const space1Dir = join(testDir, 'spaces', 'resolve-1');
			const space2Dir = join(testDir, 'spaces', 'resolve-2');

			const store1 = new SpaceStore({
				name: 'resolve-1',
				rootDir: space1Dir,
				catalog,
			});
			await store1.init();
			await store1.use('skill:skill-1');

			const store2 = new SpaceStore({
				name: 'resolve-2',
				rootDir: space2Dir,
				catalog,
			});
			await store2.init();
			await store2.use('skill:skill-2');

			const merged = await materializer.resolve([store1, store2]);

			assert.strictEqual(merged.skills.length, 2);
			assert.strictEqual(merged.summary.totalSkills, 2);
			assert.strictEqual(merged.conflicts.length, 0);
		});

		it('should detect conflicts', async () => {
			// Both spaces have same skill
			const space1Dir = join(testDir, 'spaces', 'conflict-1');
			const space2Dir = join(testDir, 'spaces', 'conflict-2');

			const store1 = new SpaceStore({
				name: 'conflict-1',
				rootDir: space1Dir,
				catalog,
			});
			await store1.init();
			await store1.use('skill:skill-1');

			const store2 = new SpaceStore({
				name: 'conflict-2',
				rootDir: space2Dir,
				catalog,
			});
			await store2.init();
			await store2.use('skill:skill-1'); // Same skill!

			const merged = await materializer.resolve([store1, store2]);

			assert.strictEqual(merged.skills.length, 1);
			assert.strictEqual(merged.conflicts.length, 1);
			assert.strictEqual(merged.conflicts[0].kind, 'skill');
			assert.strictEqual(merged.conflicts[0].name, 'skill-1');
			assert.strictEqual(merged.conflicts[0].winner, 'conflict-2'); // Last wins
		});
	});

	describe('materialize', () => {
		it('should materialize single space as plugin', async () => {
			const spaceDir = join(testDir, 'spaces', 'mat-single');
			const outputDir = join(testDir, 'output', 'mat-single');

			const store = new SpaceStore({
				name: 'mat-single',
				rootDir: spaceDir,
				catalog,
			});
			await store.init();
			await store.use(['skill:skill-1', 'hook:hook-1', 'command:cmd-1']);

			const manifest = await materializer.materialize(store, {
				outputDir,
				format: 'plugin',
				clean: true,
			});

			// Check plugin.json exists
			assert.ok(manifest.pluginJson);
			const pluginJson = JSON.parse(await readFile(manifest.pluginJson, 'utf8'));
			assert.strictEqual(pluginJson.name, 'mat-single');

			// Check skills were written
			assert.strictEqual(manifest.skills.length, 1);
			const skillPath = join(outputDir, 'skills', 'skill-1', 'SKILL.md');
			const skillContent = await readFile(skillPath, 'utf8');
			assert.ok(skillContent.includes('Skill 1'));

			// Check hooks were compiled
			assert.strictEqual(manifest.hooks.length, 1);
			assert.ok(manifest.hooksJson);
			const hooksJson = JSON.parse(await readFile(manifest.hooksJson, 'utf8'));
			assert.ok(hooksJson.hooks.PreToolUse);

			// Check commands were written
			assert.strictEqual(manifest.commands.length, 1);
			const cmdPath = join(outputDir, 'commands', 'cmd-1.md');
			await stat(cmdPath); // Should not throw
		});

		it('should materialize multiple spaces merged', async () => {
			const space1Dir = join(testDir, 'spaces', 'mat-multi-1');
			const space2Dir = join(testDir, 'spaces', 'mat-multi-2');
			const outputDir = join(testDir, 'output', 'mat-multi');

			const store1 = new SpaceStore({
				name: 'mat-multi-1',
				rootDir: space1Dir,
				catalog,
			});
			await store1.init();
			await store1.use('skill:skill-1');

			const store2 = new SpaceStore({
				name: 'mat-multi-2',
				rootDir: space2Dir,
				catalog,
			});
			await store2.init();
			await store2.use('skill:skill-2');

			const manifest = await materializer.materialize([store1, store2], {
				outputDir,
				format: 'plugin',
				clean: true,
			});

			assert.deepStrictEqual(manifest.spaces, ['mat-multi-1', 'mat-multi-2']);
			assert.strictEqual(manifest.skills.length, 2);

			// Check both skills exist
			const skill1 = await readFile(join(outputDir, 'skills', 'skill-1', 'SKILL.md'), 'utf8');
			const skill2 = await readFile(join(outputDir, 'skills', 'skill-2', 'SKILL.md'), 'utf8');
			assert.ok(skill1.includes('Skill 1'));
			assert.ok(skill2.includes('Skill 2'));
		});
	});
});
