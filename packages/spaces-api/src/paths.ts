import { resolve, relative, isAbsolute } from 'node:path';

export function normalizePath(value: string): string {
	return resolve(value);
}

export function assertSafeRelativePath(value: string, label = 'path'): void {
	if (!value) {
		throw new Error(`${label} is required`);
	}
	if (isAbsolute(value)) {
		throw new Error(`${label} must be relative`);
	}
	const normalized = value.replace(/\\/g, '/');
	if (normalized.includes('..')) {
		throw new Error(`${label} may not include ..`);
	}
}

export function resolveWithinRoot(rootDir: string, relativePath: string): string {
	assertSafeRelativePath(relativePath);
	const fullPath = resolve(rootDir, relativePath);
	const rel = relative(rootDir, fullPath);
	if (rel.startsWith('..') || rel.startsWith('../')) {
		throw new Error('path escapes root');
	}
	return fullPath;
}

export function assertWithinRoots(path: string, roots: string[]): void {
	const resolved = resolve(path);
	for (const root of roots) {
		const rel = relative(root, resolved);
		if (!rel.startsWith('..') && !rel.startsWith('../')) {
			return;
		}
	}
	throw new Error('path outside allowed roots');
}

export function sanitizeSpaceName(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) throw new Error('space name is required');
	if (!/^[a-zA-Z0-9._-]+$/.test(trimmed)) {
		throw new Error('space name contains invalid characters');
	}
	return trimmed;
}
