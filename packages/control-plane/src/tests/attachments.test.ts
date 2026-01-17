/**
 * Tests for attachment resolution and download handling.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import type { AttachmentRef } from '@lherron/shared';
import { resolveAttachmentRefs } from '../attachments.js';

const TEST_PROJECT_ID = 'project-1';
const TEST_RUN_ID = 'run-1';

let tempDir: string | null = null;

afterEach(() => {
	if (tempDir) {
		rmSync(tempDir, { recursive: true, force: true });
		tempDir = null;
	}
});

describe('resolveAttachmentRefs', () => {
	test('returns file attachment paths when they already exist', async () => {
		tempDir = mkdtempSync(join(tmpdir(), 'rex-attach-test-'));
		const sourcePath = join(tempDir, 'note.txt');
		writeFileSync(sourcePath, 'hello');

		const attachments: AttachmentRef[] = [{ kind: 'file', url: sourcePath, filename: 'note.txt' }];
		const resolved = await resolveAttachmentRefs(attachments, {
			stateDir: tempDir,
			projectId: TEST_PROJECT_ID,
			runId: TEST_RUN_ID,
		});

		assert.ok(resolved);
		assert.equal(resolved.length, 1);
		assert.equal(resolved[0]?.url, sourcePath);
	});

	test('downloads url attachments into stateDir/media/attachments', async () => {
		tempDir = mkdtempSync(join(tmpdir(), 'rex-attach-test-'));

		const url = 'https://example.test/file.txt';
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () =>
			new Response('downloaded', {
				status: 200,
				headers: { 'Content-Type': 'text/plain' },
			})) as unknown as typeof fetch;

		try {
			const attachments: AttachmentRef[] = [{ kind: 'url', url, filename: 'file.txt' }];
			const resolved = await resolveAttachmentRefs(attachments, {
				stateDir: tempDir,
				projectId: TEST_PROJECT_ID,
				runId: TEST_RUN_ID,
			});

			assert.ok(resolved);
			assert.equal(resolved.length, 1);
			const resolvedPath = resolved[0]?.url;
			assert.ok(resolvedPath);
			assert.ok(resolvedPath?.includes(join('media', 'attachments', TEST_RUN_ID)));
			assert.equal(readFileSync(resolvedPath!, 'utf8'), 'downloaded');
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
});
