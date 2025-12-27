/**
 * Additional filesystem utilities
 */

import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

/**
 * Recursively list all files in a directory
 */
export async function listFilesRecursive(root: string): Promise<string[]> {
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

/**
 * List files in a directory with relative paths
 */
export async function listFilesRelative(root: string): Promise<string[]> {
	const files = await listFilesRecursive(root);
	return files.map((f) => relative(root, f).replace(/\\/g, '/'));
}

/**
 * List immediate subdirectories
 */
export async function listSubdirs(root: string): Promise<string[]> {
	try {
		const entries = (await readdir(root, { withFileTypes: true, encoding: 'utf8' })) as Dirent[];
		return entries.filter((e) => e.isDirectory()).map((e) => e.name);
	} catch {
		return [];
	}
}

/**
 * Get file stats, returning null if file doesn't exist
 */
export async function getStats(filePath: string): Promise<{
	size: number;
	mtime: number;
	isDirectory: boolean;
	isFile: boolean;
} | null> {
	try {
		const stats = await stat(filePath);
		return {
			size: stats.size,
			mtime: stats.mtimeMs,
			isDirectory: stats.isDirectory(),
			isFile: stats.isFile(),
		};
	} catch {
		return null;
	}
}
