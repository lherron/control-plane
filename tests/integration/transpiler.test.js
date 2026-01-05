import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	transpileExtensionFactory,
	transpileToolFactory,
} from '../../packages/session-pi/dist/transpiler/index.js';

test('transpileExtensionFactory returns extension factory', async () => {
	const result = await transpileExtensionFactory('export default function(pi) { }');
	assert.equal(typeof result.module, 'function');
	assert.ok(result.contentHash);
});

test('transpileToolFactory returns tool factory', async () => {
	const result = await transpileToolFactory('export default function(pi) { return []; }');
	assert.equal(typeof result.module, 'function');
	assert.ok(result.contentHash);
});

test('transpileExtensionFactory rejects missing default export', async () => {
	await assert.rejects(async () => {
		await transpileExtensionFactory('export const x = 1;');
	});
});
