import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { ProjectRegistry } from '../../packages/control-plane/dist/registry.js';
import { ProjectCodeStore } from '../../packages/control-plane/dist/project-code-store.js';
import { HookCatalogStore } from '../../packages/control-plane/dist/catalog/hook-catalog-store.js';
import { SkillCatalogStore } from '../../packages/control-plane/dist/catalog/skill-catalog-store.js';
import { ToolCatalogStore } from '../../packages/control-plane/dist/catalog/tool-catalog-store.js';

let stateDir;
let registry;
let store;
let projectId;
let rootDir;

before(async () => {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-project-code-store-'));
	registry = new ProjectRegistry(stateDir);
	await registry.load();
	rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-project-root-'));
	projectId = `proj-${randomUUID().slice(0, 8)}`;
	registry.upsertProject({ projectId, rootDir });
	store = new ProjectCodeStore(registry, {
		skills: new SkillCatalogStore(stateDir),
		hooks: new HookCatalogStore(stateDir),
		tools: new ToolCatalogStore(stateDir),
	});
});

after(async () => {
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (rootDir) await fs.rm(rootDir, { recursive: true, force: true });
});

test('project code store supports CRUD for skill/hook/tool', async () => {
	const skill = await store.create(projectId, {
		kind: 'skill',
		name: 'deploy-workflow',
		description: 'Deploy workflow skill',
		markdown:
			'---\nname: deploy-workflow\ndescription: Deploy workflow skill\n---\nSkill content',
		actor: 'test',
	});

	const hook = await store.create(projectId, {
		kind: 'hook',
		name: 'audit-hook',
		events: ['tool_call'],
		typescript: 'export default function(pi) { }',
		actor: 'test',
	});

	const tool = await store.create(projectId, {
		kind: 'tool',
		name: 'echo-tool',
		description: 'Echo tool',
		schema: { type: 'object', properties: {}, required: [] },
		typescript: 'export default function(pi) { return { name: "echo", description: "Echo", parameters: { type: "object", properties: {}, required: [] }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) }; }',
		actor: 'test',
	});

	const list = store.list(projectId);
	assert.equal(list.skills.length, 1);
	assert.equal(list.hooks.length, 1);
	assert.equal(list.tools.length, 1);

	const fetched = store.get(projectId, hook.codeId);
	assert.equal(fetched?.kind, 'hook');

	const updated = await store.update(projectId, skill.codeId, {
		description: 'Updated',
		markdown:
			'---\nname: deploy-workflow\ndescription: Updated\n---\nSkill content updated',
		actor: 'test',
	});
	assert.equal(updated.codeId, skill.codeId);

	const enabled = store.setEnabled(projectId, tool.codeId, false);
	assert.equal(enabled.success, true);

	const removed = store.delete(projectId, hook.codeId);
	assert.equal(removed.success, true);
});

test('project code store rejects duplicate enabled names', async () => {
	await store.create(projectId, {
		kind: 'skill',
		name: 'dup-skill',
		description: 'One',
		markdown: '---\nname: dup-skill\ndescription: One\n---\nSkill content',
		actor: 'test',
	});

	await assert.rejects(
		store.create(projectId, {
			kind: 'skill',
			name: 'dup-skill',
			description: 'Two',
			markdown: '---\nname: dup-skill\ndescription: Two\n---\nSkill content',
			actor: 'test',
		}),
		/duplicate skill name/i,
	);
});
