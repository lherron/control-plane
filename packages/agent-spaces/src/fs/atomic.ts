/**
 * Atomic filesystem utilities for safe file operations
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Compute SHA-256 hash of content
 */
export function computeContentHash(content: string | Buffer): string {
	const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
	return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Ensure a directory exists, creating it if necessary
 */
export async function ensureDir(dirPath: string): Promise<void> {
	await mkdir(dirPath, { recursive: true });
}

/**
 * Write a file atomically by writing to a temp file first, then renaming
 */
export async function atomicWrite(filePath: string, content: string | Buffer): Promise<void> {
	const dir = dirname(filePath);
	await ensureDir(dir);

	const tempPath = join(dir, `.tmp-${randomUUID()}`);
	try {
		if (typeof content === 'string') {
			await writeFile(tempPath, content, 'utf8');
		} else {
			await writeFile(tempPath, content);
		}
		await rename(tempPath, filePath);
	} catch (error) {
		// Clean up temp file if rename fails
		try {
			await rm(tempPath, { force: true });
		} catch {
			// Ignore cleanup errors
		}
		throw error;
	}
}

/**
 * Write JSON atomically with pretty formatting
 */
export async function atomicWriteJson<T>(filePath: string, data: T): Promise<void> {
	const content = `${JSON.stringify(data, null, 2)}\n`;
	await atomicWrite(filePath, content);
}

/**
 * Read JSON from a file
 */
export async function readJson<T>(filePath: string): Promise<T> {
	const content = await readFile(filePath, 'utf8');
	return JSON.parse(content) as T;
}

/**
 * Read JSON from a file, returning null if it doesn't exist
 */
export async function readJsonOrNull<T>(filePath: string): Promise<T | null> {
	try {
		return await readJson<T>(filePath);
	} catch {
		return null;
	}
}

/**
 * Check if a file exists
 */
export async function fileExists(filePath: string): Promise<boolean> {
	try {
		await stat(filePath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Check if a directory exists
 */
export async function dirExists(dirPath: string): Promise<boolean> {
	try {
		const stats = await stat(dirPath);
		return stats.isDirectory();
	} catch {
		return false;
	}
}

/**
 * Remove a file or directory recursively
 */
export async function remove(path: string): Promise<void> {
	await rm(path, { recursive: true, force: true });
}

/**
 * Copy a file
 */
export async function copyFile(src: string, dest: string): Promise<void> {
	const content = await readFile(src);
	await atomicWrite(dest, content);
}
