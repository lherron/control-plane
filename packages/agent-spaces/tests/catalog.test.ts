/**
 * Tests for Catalog stores
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Catalog } from '../src/catalog/index.js';

describe('Catalog', () => {
	let testDir: string;
	let catalog: Catalog;

	before(async () => {
		testDir = await mkdtemp(join(tmpdir(), 'asp-test-'));
		catalog = new Catalog({ rootDir: testDir });
	});

	after(async () => {
		await rm(testDir, { recursive: true, force: true });
	});

	describe('SkillCatalogStore', () => {
		it('should write and read skill markdown', async () => {
			const markdown = '# Test Skill\n\nThis is a test skill.';
			const hash = await catalog.skills.writeMarkdown('test-skill', markdown, {
				name: 'test-skill',
				description: 'A test skill',
			});

			assert.ok(hash, 'Should return content hash');
			assert.strictEqual(hash.length, 64, 'Hash should be SHA-256 hex');

			const read = await catalog.skills.readMarkdown('test-skill');
			assert.strictEqual(read, markdown);
		});

		it('should check skill existence', async () => {
			assert.strictEqual(await catalog.skills.hasSkill('test-skill'), true);
			assert.strictEqual(await catalog.skills.hasSkill('nonexistent'), false);
		});

		it('should list skills', async () => {
			const skills = await catalog.skills.listSkills();
			assert.ok(skills.includes('test-skill'));
		});

		it('should remove skills', async () => {
			await catalog.skills.writeMarkdown('to-remove', '# Remove Me');
			assert.strictEqual(await catalog.skills.hasSkill('to-remove'), true);

			const removed = await catalog.skills.removeSkill('to-remove');
			assert.strictEqual(removed, true);
			assert.strictEqual(await catalog.skills.hasSkill('to-remove'), false);
		});
	});

	describe('HookCatalogStore', () => {
		it('should write and read hooks', async () => {
			const typescript = `
/**
 * @hook
 * @events PreToolUse
 */
export default async function hook(input: any) {
  return { decision: 'allow' };
}
`;
			const meta = await catalog.hooks.writeHook({
				hookId: 'test-hook',
				name: 'test-hook',
				events: ['PreToolUse'],
				typescript,
				description: 'A test hook',
			});

			assert.strictEqual(meta.hookId, 'test-hook');
			assert.deepStrictEqual(meta.events, ['PreToolUse']);

			const { typescript: read, meta: readMeta } = await catalog.hooks.readHook('test-hook');
			assert.strictEqual(read, typescript);
			assert.strictEqual(readMeta.name, 'test-hook');
		});

		it('should check hook existence', async () => {
			assert.strictEqual(await catalog.hooks.hasHook('test-hook'), true);
			assert.strictEqual(await catalog.hooks.hasHook('nonexistent'), false);
		});
	});

	describe('ToolCatalogStore', () => {
		it('should write and read tools', async () => {
			const typescript = `
export const definition = { name: 'test-tool', description: 'Test' };
export default async function execute(input: any) {
  return { success: true };
}
`;
			const meta = await catalog.tools.writeTool({
				toolId: 'test-tool',
				name: 'test-tool',
				description: 'A test tool',
				schema: { type: 'object' },
				typescript,
			});

			assert.strictEqual(meta.toolId, 'test-tool');

			const { typescript: read } = await catalog.tools.readTool('test-tool');
			assert.strictEqual(read, typescript);
		});
	});

	describe('CommandCatalogStore', () => {
		it('should write and read commands', async () => {
			const markdown = `---
name: test-cmd
description: A test command
allowed_tools:
  - Bash
---

# Test Command

This is a test command.
`;
			const meta = await catalog.commands.writeCommand({
				commandId: 'test-cmd',
				name: 'test-cmd',
				description: 'A test command',
				markdown,
				allowedTools: ['Bash'],
			});

			assert.strictEqual(meta.commandId, 'test-cmd');
			assert.deepStrictEqual(meta.allowedTools, ['Bash']);

			const { markdown: read } = await catalog.commands.readCommand('test-cmd');
			assert.strictEqual(read, markdown);
		});
	});

	describe('Catalog facade', () => {
		it('should check item existence by ref', async () => {
			assert.strictEqual(await catalog.has('skill:test-skill'), true);
			assert.strictEqual(await catalog.has('hook:test-hook'), true);
			assert.strictEqual(await catalog.has('tool:test-tool'), true);
			assert.strictEqual(await catalog.has('command:test-cmd'), true);
			assert.strictEqual(await catalog.has('skill:nonexistent'), false);
		});

		it('should list all items', async () => {
			const items = await catalog.listAll();
			assert.ok(items.some((i) => i.type === 'skill' && i.id === 'test-skill'));
			assert.ok(items.some((i) => i.type === 'hook' && i.id === 'test-hook'));
			assert.ok(items.some((i) => i.type === 'tool' && i.id === 'test-tool'));
			assert.ok(items.some((i) => i.type === 'command' && i.id === 'test-cmd'));
		});
	});
});
