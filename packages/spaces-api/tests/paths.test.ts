import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveWithinRoot, assertSafeRelativePath, sanitizeSpaceName } from '../src/paths.js';

const root = '/tmp/asp-root';

test('assertSafeRelativePath rejects absolute and parent paths', () => {
	assert.throws(() => assertSafeRelativePath('/etc/passwd'));
	assert.throws(() => assertSafeRelativePath('../escape'));
	assert.throws(() => assertSafeRelativePath('nested/../escape'));
});

test('resolveWithinRoot returns full path', () => {
	const resolved = resolveWithinRoot(root, 'skills/demo/SKILL.md');
	assert.equal(resolved, `${root}/skills/demo/SKILL.md`);
});

test('sanitizeSpaceName enforces safe names', () => {
	assert.equal(sanitizeSpaceName('alpha-01'), 'alpha-01');
	assert.throws(() => sanitizeSpaceName('alpha/../beta'));
	assert.throws(() => sanitizeSpaceName(''));
});
