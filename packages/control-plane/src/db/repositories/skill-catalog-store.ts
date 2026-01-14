/**
 * SkillCatalogStoreDb: SQLite-backed implementation of skill catalog storage.
 *
 * This replaces the file-based SkillCatalogStore for persistence while maintaining
 * the same public interface. Skills are stored in skill_catalog table with resources
 * in skill_resources table.
 *
 * Key behaviors:
 * - Skill markdown stored in skill_catalog.markdown
 * - Resources stored as BLOBs in skill_resources table
 * - Content hashes computed via SHA-256
 * - copyToDir exports DB content to filesystem
 * - syncFromDir imports filesystem content to DB
 */

import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { ProjectSkillResource } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type { ISkillCatalogStore } from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Helper Functions
// =============================================================================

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

// =============================================================================
// Row Types
// =============================================================================

interface SkillRow {
	skill_id: string;
	markdown: string;
	frontmatter_json: string | null;
	content_hash: string;
	created_at: number;
	updated_at: number;
}

interface ResourceRow {
	skill_id: string;
	path: string;
	content: Buffer;
	content_hash: string;
	size_bytes: number;
	mime_type: string | null;
	last_updated_at: number;
}

// =============================================================================
// SkillCatalogStoreDb Class
// =============================================================================

export class SkillCatalogStoreDb implements ISkillCatalogStore {
	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	async readMarkdown(skillId: string): Promise<string> {
		const row = this.db
			.prepare('SELECT markdown FROM skill_catalog WHERE skill_id = ?')
			.get(skillId) as SkillRow | undefined;

		if (!row) {
			throw new Error(`Skill not found: ${skillId}`);
		}

		return row.markdown;
	}

	async writeMarkdown(skillId: string, markdown: string): Promise<string> {
		const now = Date.now();
		const contentHash = hashBuffer(Buffer.from(markdown));

		const existing = this.db
			.prepare('SELECT skill_id, created_at FROM skill_catalog WHERE skill_id = ?')
			.get(skillId) as { skill_id: string; created_at: number } | undefined;

		if (existing) {
			this.db
				.prepare(
					'UPDATE skill_catalog SET markdown = ?, content_hash = ?, updated_at = ? WHERE skill_id = ?',
				)
				.run(markdown, contentHash, now, skillId);
		} else {
			this.db
				.prepare(
					`INSERT INTO skill_catalog (skill_id, markdown, frontmatter_json, content_hash, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.run(skillId, markdown, null, contentHash, now, now);
		}

		return contentHash;
	}

	async writeResource(
		skillId: string,
		resourcePath: string,
		content: Buffer,
	): Promise<ProjectSkillResource> {
		const now = Date.now();
		const contentHash = hashBuffer(content);
		const sizeBytes = content.length;

		// Ensure skill exists first
		const skillExists = this.db
			.prepare('SELECT 1 FROM skill_catalog WHERE skill_id = ?')
			.get(skillId);

		if (!skillExists) {
			throw new Error(`Skill not found: ${skillId}. Cannot add resource.`);
		}

		// Upsert resource
		this.db
			.prepare(
				`INSERT OR REPLACE INTO skill_resources (skill_id, path, content, content_hash, size_bytes, mime_type, last_updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(skillId, resourcePath, content, contentHash, sizeBytes, null, now);

		return {
			path: resourcePath,
			contentHash,
			sizeBytes,
			lastUpdatedAt: now,
		};
	}

	async listResources(skillId: string): Promise<ProjectSkillResource[]> {
		const rows = this.db
			.prepare(
				'SELECT path, content_hash, size_bytes, mime_type, last_updated_at FROM skill_resources WHERE skill_id = ?',
			)
			.all(skillId) as Array<{
			path: string;
			content_hash: string;
			size_bytes: number;
			mime_type: string | null;
			last_updated_at: number;
		}>;

		return rows.map((row) => ({
			path: row.path,
			contentHash: row.content_hash,
			sizeBytes: row.size_bytes,
			mimeType: row.mime_type ?? undefined,
			lastUpdatedAt: row.last_updated_at,
		}));
	}

	async hasSkill(skillId: string): Promise<boolean> {
		const row = this.db.prepare('SELECT 1 FROM skill_catalog WHERE skill_id = ?').get(skillId);

		return Boolean(row);
	}

	async copyToDir(skillId: string, destDir: string): Promise<void> {
		// Get skill markdown
		const skillRow = this.db
			.prepare('SELECT markdown FROM skill_catalog WHERE skill_id = ?')
			.get(skillId) as SkillRow | undefined;

		if (!skillRow) {
			throw new Error(`Skill not found: ${skillId}`);
		}

		// Write SKILL.md
		await mkdir(destDir, { recursive: true });
		await writeFile(join(destDir, 'SKILL.md'), skillRow.markdown, 'utf8');

		// Get and write resources
		const resourceRows = this.db
			.prepare('SELECT path, content FROM skill_resources WHERE skill_id = ?')
			.all(skillId) as Array<{ path: string; content: Buffer }>;

		for (const row of resourceRows) {
			const destPath = join(destDir, row.path);
			await mkdir(dirname(destPath), { recursive: true });
			await writeFile(destPath, row.content);
		}
	}

	async syncFromDir(
		skillId: string,
		sourceDir: string,
		options: { deleteMissing: boolean },
	): Promise<ProjectSkillResource[]> {
		const sourceFiles = await listFiles(sourceDir);
		const sourceRelSet = new Set<string>();
		const resources: ProjectSkillResource[] = [];
		const now = Date.now();

		// Process all files from source directory
		for (const file of sourceFiles) {
			const rel = relative(sourceDir, file).replace(/\\/g, '/');
			sourceRelSet.add(rel);

			const content = await readFile(file);
			const contentHash = hashBuffer(content);
			const stats = await stat(file);

			if (rel === 'SKILL.md') {
				// Handle markdown file
				const markdown = content.toString('utf8');
				const existing = this.db
					.prepare('SELECT skill_id, created_at FROM skill_catalog WHERE skill_id = ?')
					.get(skillId) as { skill_id: string; created_at: number } | undefined;

				if (existing) {
					this.db
						.prepare(
							'UPDATE skill_catalog SET markdown = ?, content_hash = ?, updated_at = ? WHERE skill_id = ?',
						)
						.run(markdown, contentHash, now, skillId);
				} else {
					this.db
						.prepare(
							`INSERT INTO skill_catalog (skill_id, markdown, frontmatter_json, content_hash, created_at, updated_at)
							 VALUES (?, ?, ?, ?, ?, ?)`,
						)
						.run(skillId, markdown, null, contentHash, now, now);
				}
			} else {
				// Ensure skill exists before adding resources
				const skillExists = this.db
					.prepare('SELECT 1 FROM skill_catalog WHERE skill_id = ?')
					.get(skillId);

				if (!skillExists) {
					// Create a placeholder skill entry if it doesn't exist yet
					// This can happen if we're syncing resources before SKILL.md
					this.db
						.prepare(
							`INSERT INTO skill_catalog (skill_id, markdown, frontmatter_json, content_hash, created_at, updated_at)
							 VALUES (?, ?, ?, ?, ?, ?)`,
						)
						.run(skillId, '', null, '', now, now);
				}

				// Handle resource file
				this.db
					.prepare(
						`INSERT OR REPLACE INTO skill_resources (skill_id, path, content, content_hash, size_bytes, mime_type, last_updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?)`,
					)
					.run(skillId, rel, content, contentHash, stats.size, null, stats.mtimeMs);

				resources.push({
					path: rel,
					contentHash,
					sizeBytes: stats.size,
					lastUpdatedAt: stats.mtimeMs,
				});
			}
		}

		// Delete missing resources if requested
		if (options.deleteMissing) {
			const existingResources = this.db
				.prepare('SELECT path FROM skill_resources WHERE skill_id = ?')
				.all(skillId) as Array<{ path: string }>;

			for (const row of existingResources) {
				if (!sourceRelSet.has(row.path)) {
					this.db
						.prepare('DELETE FROM skill_resources WHERE skill_id = ? AND path = ?')
						.run(skillId, row.path);
				}
			}
		}

		return resources;
	}
}
