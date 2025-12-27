import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	transpileHookFactory,
	transpileToolFactory,
} from '../../packages/session-pi/dist/transpiler/index.js';

test('transpileHookFactory returns hook factory', async () => {
	const result = await transpileHookFactory('export default function(pi) { }');
	assert.equal(typeof result.module, 'function');
	assert.ok(result.contentHash);
});

test('transpileToolFactory returns tool factory', async () => {
	const result = await transpileToolFactory('export default function(pi) { return []; }');
	assert.equal(typeof result.module, 'function');
	assert.ok(result.contentHash);
});

test('transpileHookFactory rejects missing default export', async () => {
	await assert.rejects(async () => {
		await transpileHookFactory('export const x = 1;');
	});
});
