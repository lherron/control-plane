import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { HookCatalogStore } from '../../packages/control-plane/dist/catalog/hook-catalog-store.js';
import { SkillCatalogStore } from '../../packages/control-plane/dist/catalog/skill-catalog-store.js';
import { ToolCatalogStore } from '../../packages/control-plane/dist/catalog/tool-catalog-store.js';
import { SpaceRegistry } from '../../packages/control-plane/dist/registry.js';
import { SpaceCodeMaterializer } from '../../packages/control-plane/dist/space-code-materializer.js';
import { SpaceCodeStore } from '../../packages/control-plane/dist/space-code-store.js';

let stateDir;
let rootDir;
let registry;
let store;
let materializer;
let catalogs;
let projectId;
let skillId;

before(async () => {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-materialize-state-'));
	rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-materialize-root-'));
	projectId = `space-${randomUUID().slice(0, 8)}`;

	registry = new SpaceRegistry(stateDir);
	await registry.load();
	registry.upsertProject({
		projectId,
		rootDir,
		// ASP backend with pi-sdk harness; systemPrompt is now handled internally by ASP
		sessionBackend: { kind: 'asp', harness: 'pi-sdk' },
	});

	store = new SpaceCodeStore(registry, {
		skills: new SkillCatalogStore(stateDir),
		hooks: new HookCatalogStore(stateDir),
		tools: new ToolCatalogStore(stateDir),
	});
	catalogs = {
		skills: new SkillCatalogStore(stateDir),
		hooks: new HookCatalogStore(stateDir),
		tools: new ToolCatalogStore(stateDir),
	};
	materializer = new SpaceCodeMaterializer(registry, store, catalogs);

	skillId = `skill-${randomUUID().slice(0, 8)}`;
	await store.create(projectId, {
		kind: 'skill',
		name: 'deploy-skill',
		description: 'Deploy workflow',
		markdown: '---\nname: deploy-skill\ndescription: Deploy workflow\n---\nSkill body',
		skillId,
		actor: 'test',
	});

	await store.create(projectId, {
		kind: 'hook',
		name: 'audit-hook',
		events: ['PreToolUse'],
		typescript: 'export default function(pi) { pi.on("PreToolUse", () => {}); }',
		actor: 'test',
	});

	await store.create(projectId, {
		kind: 'tool',
		name: 'echo-tool',
		description: 'Echo tool',
		schema: { type: 'object', properties: {}, required: [] },
		typescript:
			'export default function() { return { name: "echo-tool", description: "Echo", parameters: { type: "object", properties: {}, required: [] }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) }; }',
		actor: 'test',
	});
});

after(async () => {
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (rootDir) await fs.rm(rootDir, { recursive: true, force: true });
});

test('materialize and dematerialize sync space code', async () => {
	const manifest = await materializer.materialize(projectId);
	const materializedDir = path.join(rootDir, 'materialized');
	const manifestPath = path.join(materializedDir, 'manifest.json');

	assert.equal(manifest.entries.length, 3);
	// systemPrompt is now handled internally by ASP, not synced via CP
	assert.equal(JSON.parse(await fs.readFile(manifestPath, 'utf8')).projectId, projectId);

	const skillEntry = manifest.entries.find((entry) => entry.kind === 'skill');
	const hookEntry = manifest.entries.find((entry) => entry.kind === 'hook');

	assert.ok(skillEntry);
	assert.ok(hookEntry);

	const skillPath = path.join(materializedDir, skillEntry.path);
	await fs.writeFile(
		skillPath,
		'---\nname: deploy-skill\ndescription: Updated\n---\nNew content',
		'utf8',
	);
	const resourcePath = path.join(materializedDir, 'skills', 'deploy-skill', 'references');
	await fs.mkdir(resourcePath, { recursive: true });
	await fs.writeFile(path.join(resourcePath, 'note.txt'), 'catalog resource', 'utf8');

	const hookPath = path.join(materializedDir, hookEntry.path);
	await fs.rm(hookPath, { force: true });

	const newToolPath = path.join(materializedDir, 'tools', 'lowercase-tool.ts');
	await fs.writeFile(
		newToolPath,
		'export default function() { return { name: "lowercase-tool", description: "Lowercase", parameters: { type: "object", properties: {}, required: [] }, execute: async () => ({ content: [{ type: "text", text: "ok" }] }) }; }',
		'utf8',
	);

	const result = await materializer.dematerialize(projectId);
	assert.ok(result.created.length >= 1);
	assert.ok(result.deleted.length >= 1);

	const catalogResourcePath = path.join(stateDir, 'skills', skillId, 'references', 'note.txt');
	assert.equal(await fs.readFile(catalogResourcePath, 'utf8'), 'catalog resource');

	// systemPrompt sync is no longer tested as ASP handles it internally
	const code = store.list(projectId);
	assert.equal(code.hooks.length, 0);
	assert.equal(code.tools.length, 2);
	assert.equal(code.skills[0].description, 'Updated');
	assert.ok(code.skills[0].markdown.includes('New content'));
});
