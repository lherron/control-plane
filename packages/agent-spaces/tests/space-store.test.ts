/**
 * Tests for SpaceStore
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Catalog } from '../src/catalog/index.js';
import { SpaceStore } from '../src/space/space-store.js';

describe('SpaceStore', () => {
	let testDir: string;
	let catalogDir: string;
	let spacesDir: string;
	let catalog: Catalog;

	before(async () => {
		testDir = await mkdtemp(join(tmpdir(), 'asp-space-test-'));
		catalogDir = join(testDir, 'catalog');
		spacesDir = join(testDir, 'spaces');
		catalog = new Catalog({ rootDir: catalogDir });

		// Add some items to catalog
		await catalog.skills.writeMarkdown('skill-a', '# Skill A\n\nFirst skill.');
		await catalog.skills.writeMarkdown('skill-b', '# Skill B\n\nSecond skill.');
		await catalog.hooks.writeHook({
			hookId: 'hook-a',
			name: 'hook-a',
			events: ['PreToolUse'],
			typescript: 'export default async () => ({ decision: "allow" });',
		});
	});

	after(async () => {
		await rm(testDir, { recursive: true, force: true });
	});

	describe('initialization', () => {
		it('should initialize a new space', async () => {
			const spaceDir = join(spacesDir, 'new-space');
			const store = new SpaceStore({
				name: 'new-space',
				rootDir: spaceDir,
				catalog,
			});

			assert.strictEqual(await store.exists(), false);

			await store.init({ description: 'Test space' });

			assert.strictEqual(await store.exists(), true);
			assert.strictEqual(store.description, 'Test space');
		});

		it('should load existing space', async () => {
			const spaceDir = join(spacesDir, 'existing-space');
			const store1 = new SpaceStore({
				name: 'existing-space',
				rootDir: spaceDir,
				catalog,
			});
			await store1.init({ description: 'Existing' });
			await store1.use('skill:skill-a');

			const store2 = new SpaceStore({
				name: 'existing-space',
				rootDir: spaceDir,
				catalog,
			});
			await store2.load();

			const refs = store2.listRefs();
			assert.strictEqual(refs.length, 1);
			assert.strictEqual(refs[0].catalog, 'skill:skill-a');
		});
	});

	describe('catalog references', () => {
		let store: SpaceStore;

		before(async () => {
			const spaceDir = join(spacesDir, 'refs-test');
			store = new SpaceStore({
				name: 'refs-test',
				rootDir: spaceDir,
				catalog,
			});
			await store.init();
		});

		it('should add catalog references', async () => {
			await store.use('skill:skill-a');
			const refs = store.listRefs();
			assert.strictEqual(refs.length, 1);
			assert.strictEqual(refs[0].catalog, 'skill:skill-a');
		});

		it('should add multiple refs at once', async () => {
			await store.use(['skill:skill-b', 'hook:hook-a']);
			const refs = store.listRefs();
			assert.strictEqual(refs.length, 3);
		});

		it('should not duplicate refs', async () => {
			await store.use('skill:skill-a');
			const refs = store.listRefs();
			const skillARefs = refs.filter((r) => r.catalog === 'skill:skill-a');
			assert.strictEqual(skillARefs.length, 1);
		});

		it('should drop refs', async () => {
			const dropped = await store.drop('skill:skill-a');
			assert.strictEqual(dropped, true);

			const refs = store.listRefs();
			assert.ok(!refs.some((r) => r.catalog === 'skill:skill-a'));
		});

		it('should fail for nonexistent catalog items', async () => {
			await assert.rejects(store.use('skill:nonexistent'), /not found/);
		});
	});

	describe('local items', () => {
		let store: SpaceStore;
		let spaceDir: string;

		before(async () => {
			spaceDir = join(spacesDir, 'local-test');
			store = new SpaceStore({
				name: 'local-test',
				rootDir: spaceDir,
				catalog,
			});
			await store.init();

			// Create local files
			await mkdir(join(spaceDir, 'skills', 'local-skill'), { recursive: true });
			await writeFile(join(spaceDir, 'skills', 'local-skill', 'SKILL.md'), '# Local Skill');
		});

		it('should add local skills', async () => {
			await store.addLocalSkill({
				name: 'local-skill',
				path: 'skills/local-skill/SKILL.md',
				description: 'A local skill',
			});

			const local = store.listLocal();
			assert.strictEqual(local.skills.length, 1);
			assert.strictEqual(local.skills[0].name, 'local-skill');
		});

		it('should remove local items', async () => {
			const removed = await store.removeLocal('local-skill');
			assert.strictEqual(removed, true);

			const local = store.listLocal();
			assert.strictEqual(local.skills.length, 0);
		});
	});

	describe('resolve', () => {
		let store: SpaceStore;

		before(async () => {
			const spaceDir = join(spacesDir, 'resolve-test');
			store = new SpaceStore({
				name: 'resolve-test',
				rootDir: spaceDir,
				catalog,
			});
			await store.init();
			await store.use(['skill:skill-a', 'hook:hook-a']);
		});

		it('should resolve catalog refs to code', async () => {
			const resolved = await store.resolve();

			assert.strictEqual(resolved.name, 'resolve-test');
			assert.strictEqual(resolved.skills.length, 1);
			assert.strictEqual(resolved.skills[0].name, 'skill-a');
			assert.ok(resolved.skills[0].markdown.includes('Skill A'));

			assert.strictEqual(resolved.hooks.length, 1);
			assert.strictEqual(resolved.hooks[0].name, 'hook-a');
			assert.deepStrictEqual(resolved.hooks[0].events, ['PreToolUse']);
		});
	});
});
