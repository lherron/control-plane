import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HookCatalogMeta } from '@lherron/shared';

function hashBuffer(buffer: Buffer): string {
	return createHash('sha256').update(buffer).digest('hex');
}

async function readMeta(path: string): Promise<HookCatalogMeta | null> {
	try {
		const raw = await readFile(path, 'utf8');
		return JSON.parse(raw) as HookCatalogMeta;
	} catch {
		return null;
	}
}

export class HookCatalogStore {
	constructor(private readonly stateDir: string) {}

	private hookDir(hookId: string): string {
		return join(this.stateDir, 'hooks', hookId);
	}

	async readHook(hookId: string): Promise<{ typescript: string; meta: HookCatalogMeta }> {
		const dir = this.hookDir(hookId);
		const [typescript, meta] = await Promise.all([
			readFile(join(dir, 'hook.ts'), 'utf8'),
			readFile(join(dir, 'meta.json'), 'utf8'),
		]);
		return { typescript, meta: JSON.parse(meta) as HookCatalogMeta };
	}

	async hasHook(hookId: string): Promise<boolean> {
		try {
			await readFile(join(this.hookDir(hookId), 'meta.json'), 'utf8');
			return true;
		} catch {
			return false;
		}
	}

	async writeHook(input: {
		hookId: string;
		name: string;
		events: string[];
		typescript: string;
	}): Promise<HookCatalogMeta> {
		const dir = this.hookDir(input.hookId);
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, 'hook.ts'), input.typescript, 'utf8');
		const existing = await readMeta(join(dir, 'meta.json'));
		const now = Date.now();
		const contentHash = hashBuffer(Buffer.from(input.typescript));
		const meta: HookCatalogMeta = {
			hookId: input.hookId,
			name: input.name,
			events: input.events,
			contentHash,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};
		await writeFile(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
		return meta;
	}
}
