/**
 * Tests for archive pack/unpack
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { packSpace, unpackSpace, validateArchive } from '../src/archive/index.js';
import { ensureDir } from '../src/fs/atomic.js';

describe('Archive', () => {
	let testDir: string;

	before(async () => {
		testDir = await mkdtemp(join(tmpdir(), 'asp-archive-test-'));
	});

	after(async () => {
		await rm(testDir, { recursive: true, force: true });
	});

	describe('packSpace', () => {
		it('should pack a space directory', async () => {
			const spaceDir = join(testDir, 'pack-test');
			await ensureDir(join(spaceDir, '.asp'));
			await ensureDir(join(spaceDir, 'skills', 'test-skill'));

			await writeFile(
				join(spaceDir, '.asp', 'space.json'),
				JSON.stringify({ version: 1, name: 'pack-test', refs: [], local: { skills: [], hooks: [], tools: [], commands: [] } }),
			);
			await writeFile(join(spaceDir, 'skills', 'test-skill', 'SKILL.md'), '# Test Skill');

			const archivePath = join(testDir, 'pack-test.aspk');
			await packSpace(spaceDir, archivePath);

			// Validate the archive
			const result = await validateArchive(archivePath);
			assert.strictEqual(result.valid, true);
			assert.ok(result.meta?.version);
			assert.ok(result.meta?.createdAt);
			assert.ok(result.meta?.checksum);
		});
	});

	describe('unpackSpace', () => {
		it('should unpack an archive', async () => {
			// First pack a space
			const sourceDir = join(testDir, 'unpack-source');
			await ensureDir(join(sourceDir, '.asp'));
			await ensureDir(join(sourceDir, 'skills', 'skill-a'));

			await writeFile(
				join(sourceDir, '.asp', 'space.json'),
				JSON.stringify({ version: 1, name: 'unpack-test', refs: [], local: { skills: [], hooks: [], tools: [], commands: [] } }),
			);
			await writeFile(join(sourceDir, 'skills', 'skill-a', 'SKILL.md'), '# Skill A\n\nContent here.');

			const archivePath = join(testDir, 'unpack-test.aspk');
			await packSpace(sourceDir, archivePath);

			// Now unpack
			const destDir = join(testDir, 'unpack-dest');
			const result = await unpackSpace(archivePath, destDir);

			assert.ok(result.files.length > 0);
			assert.ok(result.files.includes('skills/skill-a/SKILL.md'));

			// Check content matches
			const unpackedContent = await readFile(join(destDir, 'skills', 'skill-a', 'SKILL.md'), 'utf8');
			assert.strictEqual(unpackedContent, '# Skill A\n\nContent here.');
		});
	});

	describe('validateArchive', () => {
		it('should detect invalid archives', async () => {
			const invalidPath = join(testDir, 'invalid.aspk');
			await writeFile(invalidPath, 'not a valid archive');

			const result = await validateArchive(invalidPath);
			assert.strictEqual(result.valid, false);
			assert.ok(result.error);
		});
	});

	describe('roundtrip', () => {
		it('should preserve all files in pack/unpack roundtrip', async () => {
			const sourceDir = join(testDir, 'roundtrip-source');
			await ensureDir(join(sourceDir, '.asp'));
			await ensureDir(join(sourceDir, 'skills', 'nested', 'deep'));
			await ensureDir(join(sourceDir, 'hooks', 'src'));

			// Create various files
			await writeFile(join(sourceDir, '.asp', 'space.json'), '{"version":1}');
			await writeFile(join(sourceDir, 'skills', 'nested', 'deep', 'SKILL.md'), '# Deep Skill');
			await writeFile(join(sourceDir, 'hooks', 'src', 'hook.ts'), 'export default () => {}');

			const archivePath = join(testDir, 'roundtrip.aspk');
			await packSpace(sourceDir, archivePath);

			const destDir = join(testDir, 'roundtrip-dest');
			await unpackSpace(archivePath, destDir);

			// Verify all files exist with correct content
			const spaceJson = await readFile(join(destDir, '.asp', 'space.json'), 'utf8');
			assert.strictEqual(spaceJson, '{"version":1}');

			const skillMd = await readFile(join(destDir, 'skills', 'nested', 'deep', 'SKILL.md'), 'utf8');
			assert.strictEqual(skillMd, '# Deep Skill');

			const hookTs = await readFile(join(destDir, 'hooks', 'src', 'hook.ts'), 'utf8');
			assert.strictEqual(hookTs, 'export default () => {}');
		});
	});
});
