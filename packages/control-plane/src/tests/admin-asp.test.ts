import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AspSpecSchema } from '../admin-router/asp.js';

describe('AspSpecSchema', () => {
	test('accepts spaces spec', () => {
		const result = AspSpecSchema.safeParse({ spec: { spaces: ['core'] } });
		assert.equal(result.success, true);
	});

	test('rejects empty spaces', () => {
		const result = AspSpecSchema.safeParse({ spec: { spaces: [] } });
		assert.equal(result.success, false);
	});

	test('accepts target spec with absolute dir', () => {
		const result = AspSpecSchema.safeParse({
			spec: { target: { targetName: 'default', targetDir: '/tmp/project' } },
		});
		assert.equal(result.success, true);
	});

	test('rejects target spec with relative dir', () => {
		const result = AspSpecSchema.safeParse({
			spec: { target: { targetName: 'default', targetDir: 'relative/path' } },
		});
		assert.equal(result.success, false);
	});
});
