import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { SpaceRegistry } from '../../packages/control-plane/dist/registry.js';
import { SpaceCodeStore } from '../../packages/control-plane/dist/space-code-store.js';
import { HookCatalogStore } from '../../packages/control-plane/dist/catalog/hook-catalog-store.js';
import { SkillCatalogStore } from '../../packages/control-plane/dist/catalog/skill-catalog-store.js';
import { ToolCatalogStore } from '../../packages/control-plane/dist/catalog/tool-catalog-store.js';

let stateDir;
let registry;
let store;
let spaceId;
let rootDir;

before(async () => {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-space-code-store-'));
	registry = new SpaceRegistry(stateDir);
	await registry.load();
	rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-space-root-'));
	spaceId = `space-${randomUUID().slice(0, 8)}`;
	registry.upsertSpace({ spaceId, rootDir });
	store = new SpaceCodeStore(registry, {
		skills: new SkillCatalogStore(stateDir),
		hooks: new HookCatalogStore(stateDir),
		tools: new ToolCatalogStore(stateDir),
	});
});

after(async () => {
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (rootDir) await fs.rm(rootDir, { recursive: true, force: true });
});

test('space code store supports CRUD for skill/hook/tool', async () => {
	const skill = await store.create(spaceId, {
		kind: 'skill',
		name: 'deploy-workflow',
		description: 'Deploy workflow skill',
		markdown:
			'---\nname: deploy-workflow\ndescription: Deploy workflow skill\n---\nSkill content',
		actor: 'test',
	});

	const hook = await store.create(spaceId, {
		kind: 'hook',
		name: 'audit-hook',
		events: ['tool_call'],
		typescript: 'export default function(pi) { }',
		actor: 'test',
	});

	const tool = await store.create(spaceId, {
		kind: 'tool',
		name: 'echo-tool',
		description: 'Echo tool',
		schema: { type: 'object', properties: {}, required: [] },
		typescript: 'export default function(pi) { return { name: "echo", description: "Echo", parameters: { type: "object", properties: {}, required: [] }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) }; }',
		actor: 'test',
	});

	const list = store.list(spaceId);
	assert.equal(list.skills.length, 1);
	assert.equal(list.hooks.length, 1);
	assert.equal(list.tools.length, 1);

	const fetched = store.get(spaceId, hook.codeId);
	assert.equal(fetched?.kind, 'hook');

	const updated = await store.update(spaceId, skill.codeId, {
		description: 'Updated',
		markdown:
			'---\nname: deploy-workflow\ndescription: Updated\n---\nSkill content updated',
		actor: 'test',
	});
	assert.equal(updated.codeId, skill.codeId);

	const enabled = store.setEnabled(spaceId, tool.codeId, false);
	assert.equal(enabled.success, true);

	const removed = store.delete(spaceId, hook.codeId);
	assert.equal(removed.success, true);
});

test('space code store rejects duplicate enabled names', async () => {
	await store.create(spaceId, {
		kind: 'skill',
		name: 'dup-skill',
		description: 'One',
		markdown: '---\nname: dup-skill\ndescription: One\n---\nSkill content',
		actor: 'test',
	});

	await assert.rejects(
		store.create(spaceId, {
			kind: 'skill',
			name: 'dup-skill',
			description: 'Two',
			markdown: '---\nname: dup-skill\ndescription: Two\n---\nSkill content',
			actor: 'test',
		}),
		/duplicate skill name/i,
	);
});
