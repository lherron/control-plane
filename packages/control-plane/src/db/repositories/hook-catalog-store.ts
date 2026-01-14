/**
 * HookCatalogStoreDb: SQLite-backed implementation of hook catalog storage.
 *
 * This replaces the file-based HookCatalogStore for persistence while maintaining
 * the same public interface. Hooks are stored in the hook_catalog table.
 *
 * Key behaviors:
 * - Hook TypeScript source stored in hook_catalog.typescript
 * - Events array stored as JSON in hook_catalog.events_json
 * - Content hashes computed via SHA-256 of TypeScript source
 * - Metadata (name, timestamps) stored in DB columns
 */

import { createHash } from 'node:crypto';
import type { HookCatalogMeta } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type { IHookCatalogStore } from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Helper Functions
// =============================================================================

function hashBuffer(buffer: Buffer): string {
	return createHash('sha256').update(buffer).digest('hex');
}

// =============================================================================
// Row Types
// =============================================================================

interface HookRow {
	hook_id: string;
	name: string;
	events_json: string;
	typescript: string;
	content_hash: string;
	created_at: number;
	updated_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function hookRowToMeta(row: HookRow): HookCatalogMeta {
	return {
		hookId: row.hook_id,
		name: row.name,
		events: JSON.parse(row.events_json) as string[],
		contentHash: row.content_hash,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

// =============================================================================
// HookCatalogStoreDb Class
// =============================================================================

export class HookCatalogStoreDb implements IHookCatalogStore {
	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	async readHook(hookId: string): Promise<{ typescript: string; meta: HookCatalogMeta }> {
		const row = this.db.prepare('SELECT * FROM hook_catalog WHERE hook_id = ?').get(hookId) as
			| HookRow
			| undefined;

		if (!row) {
			throw new Error(`Hook not found: ${hookId}`);
		}

		return {
			typescript: row.typescript,
			meta: hookRowToMeta(row),
		};
	}

	async hasHook(hookId: string): Promise<boolean> {
		const row = this.db.prepare('SELECT 1 FROM hook_catalog WHERE hook_id = ?').get(hookId);

		return Boolean(row);
	}

	async writeHook(input: {
		hookId: string;
		name: string;
		events: string[];
		typescript: string;
	}): Promise<HookCatalogMeta> {
		const now = Date.now();
		const contentHash = hashBuffer(Buffer.from(input.typescript));
		const eventsJson = JSON.stringify(input.events);

		const existing = this.db
			.prepare('SELECT hook_id, created_at FROM hook_catalog WHERE hook_id = ?')
			.get(input.hookId) as { hook_id: string; created_at: number } | undefined;

		const createdAt = existing?.created_at ?? now;

		if (existing) {
			this.db
				.prepare(
					`UPDATE hook_catalog SET name = ?, events_json = ?, typescript = ?, content_hash = ?, updated_at = ?
					 WHERE hook_id = ?`,
				)
				.run(input.name, eventsJson, input.typescript, contentHash, now, input.hookId);
		} else {
			this.db
				.prepare(
					`INSERT INTO hook_catalog (hook_id, name, events_json, typescript, content_hash, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(input.hookId, input.name, eventsJson, input.typescript, contentHash, createdAt, now);
		}

		return {
			hookId: input.hookId,
			name: input.name,
			events: input.events,
			contentHash,
			createdAt,
			updatedAt: now,
		};
	}
}
