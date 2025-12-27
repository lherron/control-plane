import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { CatalogIntegrityChecker } from '../../packages/control-plane/dist/catalog-integrity.js';
import { HookCatalogStore } from '../../packages/control-plane/dist/catalog/hook-catalog-store.js';
import { SkillCatalogStore } from '../../packages/control-plane/dist/catalog/skill-catalog-store.js';
import { ToolCatalogStore } from '../../packages/control-plane/dist/catalog/tool-catalog-store.js';
import { ProjectRegistry } from '../../packages/control-plane/dist/registry.js';

let stateDir;
let rootDir;
let registry;
let projectId;

before(async () => {
	stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-integrity-state-'));
	rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rex-integrity-root-'));
	projectId = `proj-${randomUUID().slice(0, 8)}`;
	registry = new ProjectRegistry(stateDir);
	await registry.load();

	const now = Date.now();
	registry.upsertProject({
		projectId,
		rootDir,
		code: {
			skills: [
				{
					kind: 'skill',
					codeId: 'skill-1',
					name: 'dup-skill',
					description: 'Skill',
					markdown: '---\nname: dup-skill\ndescription: Skill\n---\nBody',
					contentHash: 'hash',
					skillId: 'missing-skill',
					enabled: true,
					priority: 100,
					createdAt: now,
					createdBy: 'test',
					updatedAt: now,
					updatedBy: 'test',
				},
				{
					kind: 'skill',
					codeId: 'skill-2',
					name: 'dup-skill',
					description: 'Skill',
					markdown: '---\nname: dup-skill\ndescription: Skill\n---\nBody',
					contentHash: 'hash',
					enabled: true,
					priority: 100,
					createdAt: now,
					createdBy: 'test',
					updatedAt: now,
					updatedBy: 'test',
				},
			],
			hooks: [
				{
					kind: 'hook',
					codeId: 'hook-1',
					name: 'audit-hook',
					events: ['PreToolUse'],
					typescript: 'export default function(){}',
					contentHash: 'hash',
					hookId: 'missing-hook',
					enabled: true,
					priority: 100,
					createdAt: now,
					createdBy: 'test',
					updatedAt: now,
					updatedBy: 'test',
				},
			],
			tools: [
				{
					kind: 'tool',
					codeId: 'tool-1',
					name: 'tool-a',
					description: 'Tool',
					schema: { type: 'object', properties: {}, required: [] },
					typescript: 'export default function(){}',
					contentHash: 'hash',
					toolId: 'missing-tool',
					enabled: true,
					priority: 100,
					createdAt: now,
					createdBy: 'test',
					updatedAt: now,
					updatedBy: 'test',
				},
			],
		},
	});
});

after(async () => {
	if (stateDir) await fs.rm(stateDir, { recursive: true, force: true });
	if (rootDir) await fs.rm(rootDir, { recursive: true, force: true });
});

test('catalog integrity checker reports dangling refs and duplicates', async () => {
	const checker = new CatalogIntegrityChecker(registry, {
		skills: new SkillCatalogStore(stateDir),
		hooks: new HookCatalogStore(stateDir),
		tools: new ToolCatalogStore(stateDir),
	});

	const result = await checker.checkProject(projectId);
	const codes = result.issues.map((issue) => issue.code);
	assert.ok(codes.includes('dangling-skill-ref'));
	assert.ok(codes.includes('dangling-hook-ref'));
	assert.ok(codes.includes('dangling-tool-ref'));
	assert.ok(codes.includes('duplicate-skill-name'));
});
