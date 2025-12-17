import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	renderActionsToCustomIds,
	renderFrameToDiscordContent,
} from '../../packages/gateway-discord/dist/render.js';

test('gateway-discord renderer maps RenderFrame → message content', () => {
	const content = renderFrameToDiscordContent(
		{
			runId: 'run1',
			projectId: 'proj1',
			phase: 'permission',
			title: 'Permission required',
			statusLine: 'awaiting approval',
			blocks: [
				{ t: 'markdown', md: 'Hello' },
				{ t: 'code', lang: 'txt', code: 'world' },
				{ t: 'kv', items: [{ k: 'tool', v: 'Bash' }] },
			],
			actions: [{ id: 'a1', kind: 'approve', label: 'Approve', style: 'primary' }],
			updatedAt: Date.now(),
		},
		2000,
	);

	assert.match(content, /Permission required/);
	assert.match(content, /awaiting approval/);
	assert.match(content, /Hello/);
	assert.match(content, /```txt/);
	assert.match(content, /\*\*tool:\*\* Bash/);
});

test('gateway-discord renderer maps actions to stable customIds', () => {
	const actions = renderActionsToCustomIds('proj1', 'run1', [
		{ id: 'perm:req:allow', kind: 'approve', label: 'Approve', style: 'primary' },
	]);
	assert.equal(actions.length, 1);
	assert.equal(actions[0].customId, 'rex:proj1:run1:perm:req:allow');
});
