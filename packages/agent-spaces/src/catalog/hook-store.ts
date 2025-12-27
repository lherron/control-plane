/**
 * HookCatalogStore - manages hooks in the global catalog
 */

import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { HookMeta } from '../types.js';
import {
	atomicWrite,
	atomicWriteJson,
	computeContentHash,
	ensureDir,
	readJsonOrNull,
	remove,
} from '../fs/atomic.js';
import { listSubdirs } from '../fs/utils.js';
import { CatalogNotFoundError } from '../errors.js';

export interface HookWriteInput {
	hookId: string;
	name: string;
	events: string[];
	typescript: string;
	description?: string;
	timeout?: number;
}

export class HookCatalogStore {
	constructor(private readonly rootDir: string) {}

	private hookDir(hookId: string): string {
		return join(this.rootDir, 'hooks', hookId);
	}

	private metaPath(hookId: string): string {
		return join(this.hookDir(hookId), 'meta.json');
	}

	private sourcePath(hookId: string): string {
		return join(this.hookDir(hookId), 'hook.ts');
	}

	/**
	 * Read a hook's TypeScript source and metadata
	 */
	async readHook(hookId: string): Promise<{ typescript: string; meta: HookMeta }> {
		const dir = this.hookDir(hookId);
		try {
			const [typescript, metaJson] = await Promise.all([
				readFile(this.sourcePath(hookId), 'utf8'),
				readFile(this.metaPath(hookId), 'utf8'),
			]);
			return { typescript, meta: JSON.parse(metaJson) as HookMeta };
		} catch {
			throw new CatalogNotFoundError('hook', hookId);
		}
	}

	/**
	 * Check if a hook exists
	 */
	async hasHook(hookId: string): Promise<boolean> {
		try {
			await stat(this.metaPath(hookId));
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Write a hook to the catalog
	 */
	async writeHook(input: HookWriteInput): Promise<HookMeta> {
		const dir = this.hookDir(input.hookId);
		await ensureDir(dir);

		await atomicWrite(this.sourcePath(input.hookId), input.typescript);

		const existing = await readJsonOrNull<HookMeta>(this.metaPath(input.hookId));
		const now = Date.now();
		const contentHash = computeContentHash(input.typescript);

		const meta: HookMeta = {
			hookId: input.hookId,
			name: input.name,
			events: input.events,
			description: input.description,
			timeout: input.timeout,
			contentHash,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};

		await atomicWriteJson(this.metaPath(input.hookId), meta);
		return meta;
	}

	/**
	 * Get hook metadata
	 */
	async getMeta(hookId: string): Promise<HookMeta | null> {
		return readJsonOrNull<HookMeta>(this.metaPath(hookId));
	}

	/**
	 * List all hook IDs in the catalog
	 */
	async listHooks(): Promise<string[]> {
		try {
			const hooksDir = join(this.rootDir, 'hooks');
			await ensureDir(hooksDir);
			const dirs = await listSubdirs(hooksDir);
			// Filter to only directories that have meta.json
			const hooks: string[] = [];
			for (const dir of dirs) {
				if (await this.hasHook(dir)) {
					hooks.push(dir);
				}
			}
			return hooks;
		} catch {
			return [];
		}
	}

	/**
	 * Remove a hook from the catalog
	 */
	async removeHook(hookId: string): Promise<boolean> {
		if (!(await this.hasHook(hookId))) {
			return false;
		}
		await remove(this.hookDir(hookId));
		return true;
	}
}
