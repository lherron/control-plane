import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function ensureDir(path: string): void {
	mkdirSync(path, { recursive: true });
}

export function atomicWriteJson(path: string, data: unknown): void {
	ensureDir(dirname(path));
	const tmp = `${path}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
	renameSync(tmp, path);
}
