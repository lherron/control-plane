/**
 * SkillCatalogStore - manages skills in the global catalog
 */

import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { SkillMeta, SkillResource } from '../types.js';
import {
	atomicWrite,
	atomicWriteJson,
	computeContentHash,
	copyFile,
	ensureDir,
	readJsonOrNull,
	remove,
} from '../fs/atomic.js';
import { listFilesRecursive } from '../fs/utils.js';
import { CatalogNotFoundError } from '../errors.js';

export class SkillCatalogStore {
	constructor(private readonly rootDir: string) {}

	private skillDir(skillId: string): string {
		return join(this.rootDir, 'skills', skillId);
	}

	private metaPath(skillId: string): string {
		return join(this.skillDir(skillId), 'meta.json');
	}

	private markdownPath(skillId: string): string {
		return join(this.skillDir(skillId), 'SKILL.md');
	}

	/**
	 * Read the markdown content of a skill
	 */
	async readMarkdown(skillId: string): Promise<string> {
		try {
			return await readFile(this.markdownPath(skillId), 'utf8');
		} catch {
			throw new CatalogNotFoundError('skill', skillId);
		}
	}

	/**
	 * Write skill markdown and update metadata
	 */
	async writeMarkdown(
		skillId: string,
		markdown: string,
		options?: { name?: string; description?: string },
	): Promise<string> {
		const dir = this.skillDir(skillId);
		await ensureDir(dir);

		const contentHash = computeContentHash(markdown);
		await atomicWrite(this.markdownPath(skillId), markdown);

		// Update metadata
		const existing = await readJsonOrNull<SkillMeta>(this.metaPath(skillId));
		const now = Date.now();
		const meta: SkillMeta = {
			skillId,
			name: options?.name ?? existing?.name ?? skillId,
			description: options?.description ?? existing?.description,
			contentHash,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};
		await atomicWriteJson(this.metaPath(skillId), meta);

		return contentHash;
	}

	/**
	 * Write a resource file for a skill
	 */
	async writeResource(
		skillId: string,
		resourcePath: string,
		content: Buffer,
	): Promise<SkillResource> {
		const dir = this.skillDir(skillId);
		const fullPath = join(dir, resourcePath);
		await ensureDir(dirname(fullPath));
		await atomicWrite(fullPath, content);

		const stats = await stat(fullPath);
		return {
			path: resourcePath,
			contentHash: computeContentHash(content),
			sizeBytes: stats.size,
			lastUpdatedAt: Date.now(),
		};
	}

	/**
	 * List all resources for a skill (excluding SKILL.md and meta.json)
	 */
	async listResources(skillId: string): Promise<SkillResource[]> {
		const dir = this.skillDir(skillId);
		await ensureDir(dir);

		const files = await listFilesRecursive(dir);
		const resources: SkillResource[] = [];

		for (const file of files) {
			const rel = relative(dir, file).replace(/\\/g, '/');
			if (rel === 'SKILL.md' || rel === 'meta.json') continue;

			const content = await readFile(file);
			const stats = await stat(file);
			resources.push({
				path: rel,
				contentHash: computeContentHash(content),
				sizeBytes: stats.size,
				lastUpdatedAt: stats.mtimeMs,
			});
		}

		return resources;
	}

	/**
	 * Check if a skill exists
	 */
	async hasSkill(skillId: string): Promise<boolean> {
		try {
			await stat(this.markdownPath(skillId));
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Get skill metadata
	 */
	async getMeta(skillId: string): Promise<SkillMeta | null> {
		return readJsonOrNull<SkillMeta>(this.metaPath(skillId));
	}

	/**
	 * Copy a skill to a destination directory
	 */
	async copyToDir(skillId: string, destDir: string): Promise<void> {
		const sourceDir = this.skillDir(skillId);
		const files = await listFilesRecursive(sourceDir);

		for (const file of files) {
			const rel = relative(sourceDir, file);
			if (rel === 'meta.json') continue; // Don't copy metadata
			const destPath = join(destDir, rel);
			await copyFile(file, destPath);
		}
	}

	/**
	 * Sync a skill from a source directory
	 */
	async syncFromDir(
		skillId: string,
		sourceDir: string,
		options: { deleteMissing?: boolean } = {},
	): Promise<SkillResource[]> {
		const destDir = this.skillDir(skillId);
		await ensureDir(destDir);

		const sourceFiles = await listFilesRecursive(sourceDir);
		const sourceRelSet = new Set<string>();
		const resources: SkillResource[] = [];

		for (const file of sourceFiles) {
			const rel = relative(sourceDir, file).replace(/\\/g, '/');
			sourceRelSet.add(rel);

			const content = await readFile(file);
			const destPath = join(destDir, rel);
			await ensureDir(dirname(destPath));
			await writeFile(destPath, content);

			if (rel === 'SKILL.md') {
				// Update metadata for markdown
				const existing = await readJsonOrNull<SkillMeta>(this.metaPath(skillId));
				const now = Date.now();
				const meta: SkillMeta = {
					skillId,
					name: existing?.name ?? skillId,
					description: existing?.description,
					contentHash: computeContentHash(content),
					createdAt: existing?.createdAt ?? now,
					updatedAt: now,
				};
				await atomicWriteJson(this.metaPath(skillId), meta);
				continue;
			}

			const stats = await stat(file);
			resources.push({
				path: rel,
				contentHash: computeContentHash(content),
				sizeBytes: stats.size,
				lastUpdatedAt: stats.mtimeMs,
			});
		}

		if (options.deleteMissing) {
			const destFiles = await listFilesRecursive(destDir);
			for (const file of destFiles) {
				const rel = relative(destDir, file).replace(/\\/g, '/');
				if (rel === 'meta.json') continue;
				if (!sourceRelSet.has(rel)) {
					await remove(file);
				}
			}
		}

		return resources;
	}

	/**
	 * List all skill IDs in the catalog
	 */
	async listSkills(): Promise<string[]> {
		try {
			const skillsDir = join(this.rootDir, 'skills');
			await ensureDir(skillsDir);
			const { listSubdirs } = await import('../fs/utils.js');
			const dirs = await listSubdirs(skillsDir);
			// Filter to only directories that have SKILL.md
			const skills: string[] = [];
			for (const dir of dirs) {
				if (await this.hasSkill(dir)) {
					skills.push(dir);
				}
			}
			return skills;
		} catch {
			return [];
		}
	}

	/**
	 * Remove a skill from the catalog
	 */
	async removeSkill(skillId: string): Promise<boolean> {
		if (!(await this.hasSkill(skillId))) {
			return false;
		}
		await remove(this.skillDir(skillId));
		return true;
	}
}
