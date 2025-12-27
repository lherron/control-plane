/**
 * ToolCatalogStore - manages tools in the global catalog
 */

import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { JSONSchema, ToolMeta } from '../types.js';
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

export interface ToolWriteInput {
	toolId: string;
	name: string;
	description: string;
	schema: JSONSchema;
	typescript: string;
}

export class ToolCatalogStore {
	constructor(private readonly rootDir: string) {}

	private toolDir(toolId: string): string {
		return join(this.rootDir, 'tools', toolId);
	}

	private metaPath(toolId: string): string {
		return join(this.toolDir(toolId), 'meta.json');
	}

	private sourcePath(toolId: string): string {
		return join(this.toolDir(toolId), 'tool.ts');
	}

	/**
	 * Read a tool's TypeScript source and metadata
	 */
	async readTool(toolId: string): Promise<{ typescript: string; meta: ToolMeta }> {
		try {
			const [typescript, metaJson] = await Promise.all([
				readFile(this.sourcePath(toolId), 'utf8'),
				readFile(this.metaPath(toolId), 'utf8'),
			]);
			return { typescript, meta: JSON.parse(metaJson) as ToolMeta };
		} catch {
			throw new CatalogNotFoundError('tool', toolId);
		}
	}

	/**
	 * Check if a tool exists
	 */
	async hasTool(toolId: string): Promise<boolean> {
		try {
			await stat(this.metaPath(toolId));
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Write a tool to the catalog
	 */
	async writeTool(input: ToolWriteInput): Promise<ToolMeta> {
		const dir = this.toolDir(input.toolId);
		await ensureDir(dir);

		await atomicWrite(this.sourcePath(input.toolId), input.typescript);

		const existing = await readJsonOrNull<ToolMeta>(this.metaPath(input.toolId));
		const now = Date.now();
		const contentHash = computeContentHash(input.typescript);

		const meta: ToolMeta = {
			toolId: input.toolId,
			name: input.name,
			description: input.description,
			schema: input.schema,
			contentHash,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};

		await atomicWriteJson(this.metaPath(input.toolId), meta);
		return meta;
	}

	/**
	 * Get tool metadata
	 */
	async getMeta(toolId: string): Promise<ToolMeta | null> {
		return readJsonOrNull<ToolMeta>(this.metaPath(toolId));
	}

	/**
	 * List all tool IDs in the catalog
	 */
	async listTools(): Promise<string[]> {
		try {
			const toolsDir = join(this.rootDir, 'tools');
			await ensureDir(toolsDir);
			const dirs = await listSubdirs(toolsDir);
			// Filter to only directories that have meta.json
			const tools: string[] = [];
			for (const dir of dirs) {
				if (await this.hasTool(dir)) {
					tools.push(dir);
				}
			}
			return tools;
		} catch {
			return [];
		}
	}

	/**
	 * Remove a tool from the catalog
	 */
	async removeTool(toolId: string): Promise<boolean> {
		if (!(await this.hasTool(toolId))) {
			return false;
		}
		await remove(this.toolDir(toolId));
		return true;
	}
}
