import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { ProjectSkillResource } from '@lherron/shared';
import { ensureDir } from '../fs.js';

function hashBuffer(buffer: Buffer): string {
	return createHash('sha256').update(buffer).digest('hex');
}

async function listFiles(root: string): Promise<string[]> {
	const files: string[] = [];
	const queue: string[] = [root];
	while (queue.length > 0) {
		const dir = queue.pop();
		if (!dir) continue;
		let entries: Dirent[];
		try {
			entries = (await readdir(dir, { withFileTypes: true, encoding: 'utf8' })) as Dirent[];
		} catch {
			continue;
		}
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				queue.push(full);
			} else if (entry.isFile()) {
				files.push(full);
			}
		}
	}
	return files;
}

export class SkillCatalogStore {
	constructor(private readonly stateDir: string) {}

	private skillDir(skillId: string): string {
		return join(this.stateDir, 'skills', skillId);
	}

	async readMarkdown(skillId: string): Promise<string> {
		const path = join(this.skillDir(skillId), 'SKILL.md');
		return readFile(path, 'utf8');
	}

	async writeMarkdown(skillId: string, markdown: string): Promise<string> {
		const path = join(this.skillDir(skillId), 'SKILL.md');
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, markdown, 'utf8');
		return hashBuffer(Buffer.from(markdown));
	}

	async writeResource(
		skillId: string,
		resourcePath: string,
		content: Buffer,
	): Promise<ProjectSkillResource> {
		const dir = this.skillDir(skillId);
		const fullPath = join(dir, resourcePath);
		await mkdir(dirname(fullPath), { recursive: true });
		await writeFile(fullPath, content);
		const stats = await stat(fullPath);
		return {
			path: resourcePath,
			contentHash: hashBuffer(content),
			sizeBytes: stats.size,
			lastUpdatedAt: Date.now(),
		};
	}

	async listResources(skillId: string): Promise<ProjectSkillResource[]> {
		const dir = this.skillDir(skillId);
		ensureDir(dir);
		const files = await listFiles(dir);
		const resources: ProjectSkillResource[] = [];
		for (const file of files) {
			const rel = relative(dir, file).replace(/\\/g, '/');
			if (rel === 'SKILL.md') continue;
			const content = await readFile(file);
			const stats = await stat(file);
			resources.push({
				path: rel,
				contentHash: hashBuffer(content),
				sizeBytes: stats.size,
				lastUpdatedAt: stats.mtimeMs,
			});
		}
		return resources;
	}

	async hasSkill(skillId: string): Promise<boolean> {
		try {
			await stat(join(this.skillDir(skillId), 'SKILL.md'));
			return true;
		} catch {
			return false;
		}
	}

	async copyToDir(skillId: string, destDir: string): Promise<void> {
		const sourceDir = this.skillDir(skillId);
		const files = await listFiles(sourceDir);
		for (const file of files) {
			const rel = relative(sourceDir, file);
			const destPath = join(destDir, rel);
			await mkdir(dirname(destPath), { recursive: true });
			const content = await readFile(file);
			await writeFile(destPath, content);
		}
	}

	async syncFromDir(
		skillId: string,
		sourceDir: string,
		options: { deleteMissing: boolean },
	): Promise<ProjectSkillResource[]> {
		const destDir = this.skillDir(skillId);
		ensureDir(destDir);
		const sourceFiles = await listFiles(sourceDir);
		const sourceRelSet = new Set<string>();
		const resources: ProjectSkillResource[] = [];
		for (const file of sourceFiles) {
			const rel = relative(sourceDir, file).replace(/\\/g, '/');
			sourceRelSet.add(rel);
			const content = await readFile(file);
			const destPath = join(destDir, rel);
			await mkdir(dirname(destPath), { recursive: true });
			await writeFile(destPath, content);
			if (rel === 'SKILL.md') continue;
			const stats = await stat(file);
			resources.push({
				path: rel,
				contentHash: hashBuffer(content),
				sizeBytes: stats.size,
				lastUpdatedAt: stats.mtimeMs,
			});
		}

		if (options.deleteMissing) {
			const destFiles = await listFiles(destDir);
			for (const file of destFiles) {
				const rel = relative(destDir, file).replace(/\\/g, '/');
				if (!sourceRelSet.has(rel)) {
					await rm(file, { force: true });
				}
			}
		}

		return resources;
	}
}
