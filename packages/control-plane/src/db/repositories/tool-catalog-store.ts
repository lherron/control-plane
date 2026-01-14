/**
 * ToolCatalogStoreDb: SQLite-backed implementation of tool catalog storage.
 *
 * This replaces the file-based ToolCatalogStore for persistence while maintaining
 * the same public interface. Tools are stored in the tool_catalog table.
 *
 * Key behaviors:
 * - Tool TypeScript source stored in tool_catalog.typescript
 * - Schema stored as JSON in tool_catalog.schema_json
 * - Content hashes computed via SHA-256 of TypeScript source
 * - Metadata (name, description, timestamps) stored in DB columns
 */

import { createHash } from 'node:crypto';
import type { ToolCatalogMeta } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type { IToolCatalogStore } from '../../repository-interfaces.js';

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

interface ToolRow {
	tool_id: string;
	name: string;
	description: string;
	schema_json: string;
	typescript: string;
	content_hash: string;
	created_at: number;
	updated_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function toolRowToMeta(row: ToolRow): ToolCatalogMeta {
	return {
		toolId: row.tool_id,
		name: row.name,
		description: row.description,
		schema: JSON.parse(row.schema_json) as Record<string, unknown>,
		contentHash: row.content_hash,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

// =============================================================================
// ToolCatalogStoreDb Class
// =============================================================================

export class ToolCatalogStoreDb implements IToolCatalogStore {
	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	async readTool(toolId: string): Promise<{ typescript: string; meta: ToolCatalogMeta }> {
		const row = this.db.prepare('SELECT * FROM tool_catalog WHERE tool_id = ?').get(toolId) as
			| ToolRow
			| undefined;

		if (!row) {
			throw new Error(`Tool not found: ${toolId}`);
		}

		return {
			typescript: row.typescript,
			meta: toolRowToMeta(row),
		};
	}

	async hasTool(toolId: string): Promise<boolean> {
		const row = this.db.prepare('SELECT 1 FROM tool_catalog WHERE tool_id = ?').get(toolId);

		return Boolean(row);
	}

	async writeTool(input: {
		toolId: string;
		name: string;
		description: string;
		schema: Record<string, unknown>;
		typescript: string;
	}): Promise<ToolCatalogMeta> {
		const now = Date.now();
		const contentHash = hashBuffer(Buffer.from(input.typescript));
		const schemaJson = JSON.stringify(input.schema);

		const existing = this.db
			.prepare('SELECT tool_id, created_at FROM tool_catalog WHERE tool_id = ?')
			.get(input.toolId) as { tool_id: string; created_at: number } | undefined;

		const createdAt = existing?.created_at ?? now;

		if (existing) {
			this.db
				.prepare(
					`UPDATE tool_catalog SET name = ?, description = ?, schema_json = ?, typescript = ?, content_hash = ?, updated_at = ?
					 WHERE tool_id = ?`,
				)
				.run(
					input.name,
					input.description,
					schemaJson,
					input.typescript,
					contentHash,
					now,
					input.toolId,
				);
		} else {
			this.db
				.prepare(
					`INSERT INTO tool_catalog (tool_id, name, description, schema_json, typescript, content_hash, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					input.toolId,
					input.name,
					input.description,
					schemaJson,
					input.typescript,
					contentHash,
					createdAt,
					now,
				);
		}

		return {
			toolId: input.toolId,
			name: input.name,
			description: input.description,
			schema: input.schema,
			contentHash,
			createdAt,
			updatedAt: now,
		};
	}
}
