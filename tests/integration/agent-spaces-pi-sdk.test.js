/**
 * Agent-spaces pi-sdk materialization integration test.
 *
 * Why: Ensures control-plane can materialize pi-sdk bundles for execution-plane sessions.
 *
 * NOTE: This test is SKIPPED pending deletion of AgentSpacesService (Phase 3 of ASP-CP refactor).
 * The AgentSpacesService class is marked for removal - all materialization should go through
 * the new AspClientBackend which uses the public createAgentSpacesClient API.
 * See IMPLEMENTATION_PLAN.md Phase 3.1 for details.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { AgentSpacesService } from '../../packages/control-plane/dist/agent-spaces-integration.js';

const REGISTRY_FIXTURE = path.resolve(
	process.cwd(),
	'..',
	'..',
	'agents',
	'spaces',
	'integration-tests',
	'fixtures',
	'sample-registry',
);

test(
	'AgentSpacesService materializes pi-sdk bundle',
	{ skip: 'AgentSpacesService pending deletion - Phase 3' },
	async () => {
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-agent-spaces-pi-'));
		const aspHome = path.join(tmpRoot, 'asp-home');
		const lockDir = path.join(tmpRoot, 'locks');
		const projectRoot = path.join(tmpRoot, 'project');
		fs.mkdirSync(projectRoot, { recursive: true });

		const service = new AgentSpacesService({
			aspHome,
			registryPath: REGISTRY_FIXTURE,
			lockDir,
			materializeTtlMs: 60000,
			fetchRegistry: false,
			refresh: true,
		});

		service.start();

		try {
			const project = {
				projectId: 'pi-sdk-test',
				rootDir: projectRoot,
				createdAt: Date.now(),
				agentSpaces: ['base'],
				code: { skills: [], hooks: [], tools: [] },
			};

			const result = await service.materializePiSdkForProject(project);
			assert.ok(result, 'expected pi-sdk materialization');
			assert.ok(fs.existsSync(path.join(result.bundleRoot, 'bundle.json')));

			const manifest = JSON.parse(
				fs.readFileSync(path.join(result.bundleRoot, 'bundle.json'), 'utf8'),
			);
			assert.equal(manifest.harnessId, 'pi-sdk');
		} finally {
			service.stop();
			fs.rmSync(tmpRoot, { recursive: true, force: true });
		}
	},
);
