/**
 * CLI configuration and path resolution
 */

import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { stat } from 'node:fs/promises';

export interface AspConfig {
	catalogDir: string;
	spacesDir: string;
	tempDir: string;
}

/**
 * Get configuration from environment or defaults
 */
export function getConfig(): AspConfig {
	const home = homedir();
	const aspHome = join(home, '.asp');

	return {
		catalogDir: process.env.ASP_CATALOG_DIR ?? join(aspHome, 'catalog'),
		spacesDir: process.env.ASP_SPACES_DIR ?? join(aspHome, 'spaces'),
		tempDir: process.env.ASP_TEMP_DIR ?? join(aspHome, 'tmp'),
	};
}

/**
 * Resolve a space name to a directory path
 * Resolution order:
 * 1. Named spaces: ~/.asp/spaces/<name>/
 * 2. Local paths: ./path/to/space/
 * 3. Absolute paths: /path/to/space/
 */
export async function resolveSpacePath(nameOrPath: string): Promise<string> {
	const config = getConfig();

	// Try as named space first
	const namedPath = join(config.spacesDir, nameOrPath);
	try {
		const stats = await stat(namedPath);
		if (stats.isDirectory()) {
			return namedPath;
		}
	} catch {
		// Not found as named space
	}

	// Try as relative or absolute path
	const resolvedPath = isAbsolute(nameOrPath) ? nameOrPath : resolve(process.cwd(), nameOrPath);
	try {
		const stats = await stat(resolvedPath);
		if (stats.isDirectory()) {
			return resolvedPath;
		}
	} catch {
		// Not found
	}

	// Return the named space path (will be created by init)
	return namedPath;
}

/**
 * Parse comma-separated space list
 */
export function parseSpaceList(input: string): string[] {
	return input
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

/**
 * Get the name from a path
 */
export function getSpaceName(path: string): string {
	const parts = path.split('/').filter(Boolean);
	return parts[parts.length - 1] ?? 'unnamed';
}
