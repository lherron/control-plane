/**
 * CommandCatalogStore - manages slash commands in the global catalog
 */

import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommandMeta } from '../types.js';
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

export interface CommandWriteInput {
	commandId: string;
	name: string;
	description: string;
	markdown: string;
	allowedTools?: string[];
}

export class CommandCatalogStore {
	constructor(private readonly rootDir: string) {}

	private commandDir(commandId: string): string {
		return join(this.rootDir, 'commands', commandId);
	}

	private metaPath(commandId: string): string {
		return join(this.commandDir(commandId), 'meta.json');
	}

	private markdownPath(commandId: string): string {
		return join(this.commandDir(commandId), 'COMMAND.md');
	}

	/**
	 * Read a command's markdown and metadata
	 */
	async readCommand(commandId: string): Promise<{ markdown: string; meta: CommandMeta }> {
		try {
			const [markdown, metaJson] = await Promise.all([
				readFile(this.markdownPath(commandId), 'utf8'),
				readFile(this.metaPath(commandId), 'utf8'),
			]);
			return { markdown, meta: JSON.parse(metaJson) as CommandMeta };
		} catch {
			throw new CatalogNotFoundError('command', commandId);
		}
	}

	/**
	 * Check if a command exists
	 */
	async hasCommand(commandId: string): Promise<boolean> {
		try {
			await stat(this.metaPath(commandId));
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Write a command to the catalog
	 */
	async writeCommand(input: CommandWriteInput): Promise<CommandMeta> {
		const dir = this.commandDir(input.commandId);
		await ensureDir(dir);

		await atomicWrite(this.markdownPath(input.commandId), input.markdown);

		const existing = await readJsonOrNull<CommandMeta>(this.metaPath(input.commandId));
		const now = Date.now();
		const contentHash = computeContentHash(input.markdown);

		const meta: CommandMeta = {
			commandId: input.commandId,
			name: input.name,
			description: input.description,
			allowedTools: input.allowedTools,
			contentHash,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};

		await atomicWriteJson(this.metaPath(input.commandId), meta);
		return meta;
	}

	/**
	 * Get command metadata
	 */
	async getMeta(commandId: string): Promise<CommandMeta | null> {
		return readJsonOrNull<CommandMeta>(this.metaPath(commandId));
	}

	/**
	 * List all command IDs in the catalog
	 */
	async listCommands(): Promise<string[]> {
		try {
			const commandsDir = join(this.rootDir, 'commands');
			await ensureDir(commandsDir);
			const dirs = await listSubdirs(commandsDir);
			// Filter to only directories that have meta.json
			const commands: string[] = [];
			for (const dir of dirs) {
				if (await this.hasCommand(dir)) {
					commands.push(dir);
				}
			}
			return commands;
		} catch {
			return [];
		}
	}

	/**
	 * Remove a command from the catalog
	 */
	async removeCommand(commandId: string): Promise<boolean> {
		if (!(await this.hasCommand(commandId))) {
			return false;
		}
		await remove(this.commandDir(commandId));
		return true;
	}
}
