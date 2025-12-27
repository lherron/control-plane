import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { HookCatalogStore } from '../../packages/control-plane/dist/catalog/hook-catalog-store.js';
import { SkillCatalogStore } from '../../packages/control-plane/dist/catalog/skill-catalog-store.js';
import { ToolCatalogStore } from '../../packages/control-plane/dist/catalog/tool-catalog-store.js';

let stateDir;

before(async () => {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-catalog-store-'));
});

after(async () => {
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
});

test('skill catalog store writes markdown and resources', async () => {
	const store = new SkillCatalogStore(stateDir);
	const skillId = `skill-${randomUUID().slice(0, 8)}`;
	const markdown = '---\nname: catalog-skill\n---\nHello';
	const hash = await store.writeMarkdown(skillId, markdown);
	const expectedHash = createHash('sha256').update(markdown).digest('hex');
	assert.equal(hash, expectedHash);

	const resourceContent = Buffer.from('reference-data');
	const resource = await store.writeResource(skillId, 'references/info.txt', resourceContent);
	const expectedResourceHash = createHash('sha256').update(resourceContent).digest('hex');
	assert.equal(resource.contentHash, expectedResourceHash);

	const resources = await store.listResources(skillId);
	assert.equal(resources.length, 1);
	assert.equal(resources[0].path, 'references/info.txt');
});

test('hook and tool catalog stores write meta', async () => {
	const hookStore = new HookCatalogStore(stateDir);
	const hookId = `hook-${randomUUID().slice(0, 8)}`;
	const hookTs = 'export default function() { return { on: () => {} }; }';
	const hookMeta = await hookStore.writeHook({
		hookId,
		name: 'audit-hook',
		events: ['PreToolUse'],
		typescript: hookTs,
	});
	assert.equal(hookMeta.hookId, hookId);
	assert.equal(
		hookMeta.contentHash,
		createHash('sha256').update(hookTs).digest('hex'),
	);

	const readHook = await hookStore.readHook(hookId);
	assert.equal(readHook.meta.name, 'audit-hook');
	assert.equal(readHook.typescript, hookTs);

	const toolStore = new ToolCatalogStore(stateDir);
	const toolId = `tool-${randomUUID().slice(0, 8)}`;
	const toolTs =
		'export default function() { return { name: "echo", description: "Echo", parameters: { type: "object", properties: {}, required: [] }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) }; }';
	const toolMeta = await toolStore.writeTool({
		toolId,
		name: 'echo-tool',
		description: 'Echo tool',
		schema: { type: 'object', properties: {}, required: [] },
		typescript: toolTs,
	});
	assert.equal(toolMeta.toolId, toolId);
	assert.equal(
		toolMeta.contentHash,
		createHash('sha256').update(toolTs).digest('hex'),
	);

	const readTool = await toolStore.readTool(toolId);
	assert.equal(readTool.meta.name, 'echo-tool');
	assert.equal(readTool.typescript, toolTs);
});
