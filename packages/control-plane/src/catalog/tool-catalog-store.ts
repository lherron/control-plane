import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolCatalogMeta } from '@lherron/shared';

function hashBuffer(buffer: Buffer): string {
	return createHash('sha256').update(buffer).digest('hex');
}

async function readMeta(path: string): Promise<ToolCatalogMeta | null> {
	try {
		const raw = await readFile(path, 'utf8');
		return JSON.parse(raw) as ToolCatalogMeta;
	} catch {
		return null;
	}
}

export class ToolCatalogStore {
	constructor(private readonly stateDir: string) {}

	private toolDir(toolId: string): string {
		return join(this.stateDir, 'tools', toolId);
	}

	async readTool(toolId: string): Promise<{ typescript: string; meta: ToolCatalogMeta }> {
		const dir = this.toolDir(toolId);
		const [typescript, meta] = await Promise.all([
			readFile(join(dir, 'tool.ts'), 'utf8'),
			readFile(join(dir, 'meta.json'), 'utf8'),
		]);
		return { typescript, meta: JSON.parse(meta) as ToolCatalogMeta };
	}

	async hasTool(toolId: string): Promise<boolean> {
		try {
			await readFile(join(this.toolDir(toolId), 'meta.json'), 'utf8');
			return true;
		} catch {
			return false;
		}
	}

	async writeTool(input: {
		toolId: string;
		name: string;
		description: string;
		schema: Record<string, unknown>;
		typescript: string;
	}): Promise<ToolCatalogMeta> {
		const dir = this.toolDir(input.toolId);
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, 'tool.ts'), input.typescript, 'utf8');
		const existing = await readMeta(join(dir, 'meta.json'));
		const now = Date.now();
		const contentHash = hashBuffer(Buffer.from(input.typescript));
		const meta: ToolCatalogMeta = {
			toolId: input.toolId,
			name: input.name,
			description: input.description,
			schema: input.schema,
			contentHash,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};
		await writeFile(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
		return meta;
	}
}
