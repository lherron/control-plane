import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	renderActionsToCustomIds,
	renderFrameToDiscordContent,
	splitIntoChunks,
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
	const actions = renderActionsToCustomIds(
		'proj1',
		'run1',
		[{ id: 'perm:req:allow', kind: 'approve', label: 'Approve', style: 'primary' }],
		{ prefix: 'blaster' },
	);
	assert.equal(actions.length, 1);
	assert.equal(actions[0].customId, 'blaster:proj1:run1:perm:req:allow');
});

test('splitIntoChunks wraps prose in code blocks by default', () => {
	const content = 'Hello world\nThis is some text';
	const chunks = splitIntoChunks(content, 2000);

	assert.equal(chunks.length, 1);
	assert.ok(chunks[0].startsWith('```\n'), 'Should start with code fence');
	assert.ok(chunks[0].endsWith('\n```'), 'Should end with code fence');
	assert.ok(chunks[0].includes('Hello world'), 'Should contain the text');
});

test('splitIntoChunks wraps prose in block-quotes when useBlockQuotes is true', () => {
	const content = 'Hello world\nThis is some text';
	const chunks = splitIntoChunks(content, 2000, { useBlockQuotes: true });

	assert.equal(chunks.length, 1);
	assert.ok(chunks[0].startsWith('> '), 'Should start with block-quote prefix');
	assert.ok(chunks[0].includes('> Hello world'), 'Should have block-quote on first line');
	assert.ok(chunks[0].includes('> This is some text'), 'Should have block-quote on second line');
	assert.ok(!chunks[0].includes('```'), 'Should not contain code fences');
});

test('splitIntoChunks preserves real code blocks with block-quotes enabled', () => {
	const content = 'Some prose\n\n```javascript\nconst x = 1;\n```\n\nMore prose';
	const chunks = splitIntoChunks(content, 2000, { useBlockQuotes: true });

	// Should have prose as block-quotes and code block preserved
	const joined = chunks.join('\n');
	assert.ok(joined.includes('> Some prose'), 'Prose should be block-quoted');
	assert.ok(joined.includes('```javascript'), 'Code block should be preserved');
	assert.ok(joined.includes('const x = 1'), 'Code content should be preserved');
	assert.ok(joined.includes('> More prose'), 'Trailing prose should be block-quoted');
});
