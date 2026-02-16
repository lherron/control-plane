/**
 * RunOutputsRepositoryDb: SQLite-backed implementation of run outputs storage.
 *
 * Run outputs track file-backed artifacts (events.jsonl, diffs, reports) associated
 * with a run. Paths are resolved against allowlisted storage roots.
 */

import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { RunId, RunOutput, RunOutputId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type {
	CreateRunOutputOptions,
	IRunOutputsRepository,
	RunOutputRecord,
	UpdateRunOutputOptions,
} from '../../repository-interfaces.js';
import { resolveStorageRoot } from './session-outputs-repository.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface RunOutputRow {
	output_id: string;
	run_id: string;
	kind: string;
	storage_root_kind: string;
	relative_path: string;
	size_bytes: number | null;
	content_hash: string | null;
	created_at: number;
}

// =============================================================================
// Helper Functions
// =============================================================================

function isValidOutputId(id: string): boolean {
	return /^[a-zA-Z0-9_-]+$/.test(id);
}

function validateRelativePath(path: string): boolean {
	if (!path || path.includes('..') || path.startsWith('/')) {
		return false;
	}
	return true;
}

function rowToMeta(row: RunOutputRow): RunOutput {
	return {
		outputId: row.output_id as RunOutputId,
		runId: row.run_id as RunId,
		kind: row.kind,
		storageRootKind: row.storage_root_kind,
		relativePath: row.relative_path,
		sizeBytes: row.size_bytes ?? undefined,
		contentHash: row.content_hash ?? undefined,
		createdAt: row.created_at,
	};
}

function rowToRecord(row: RunOutputRow, stateDir: string, piSessionsDir?: string): RunOutputRecord {
	const meta = rowToMeta(row);
	const rootDir = resolveStorageRoot(row.storage_root_kind, stateDir, piSessionsDir);
	const resolvedPath =
		rootDir && validateRelativePath(row.relative_path)
			? join(rootDir, row.relative_path)
			: undefined;

	return {
		...meta,
		resolvedPath,
	};
}

// =============================================================================
// RunOutputsRepositoryDb Class
// =============================================================================

export class RunOutputsRepositoryDb implements IRunOutputsRepository {
	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
		private readonly piSessionsDir?: string,
	) {}

	getOutput(outputId: RunOutputId): RunOutputRecord | null {
		if (!isValidOutputId(outputId)) return null;

		const row = this.db.prepare('SELECT * FROM run_outputs WHERE output_id = ?').get(outputId) as
			| RunOutputRow
			| undefined;

		return row ? rowToRecord(row, this.stateDir, this.piSessionsDir) : null;
	}

	listOutputs(options?: { runId?: RunId; kind?: string; limit?: number }): RunOutput[] {
		const conditions: string[] = [];
		const params: (string | number)[] = [];

		if (options?.runId) {
			conditions.push('run_id = ?');
			params.push(options.runId);
		}
		if (options?.kind) {
			conditions.push('kind = ?');
			params.push(options.kind);
		}

		let sql = 'SELECT * FROM run_outputs';
		if (conditions.length > 0) {
			sql += ` WHERE ${conditions.join(' AND ')}`;
		}
		sql += ' ORDER BY created_at DESC';

		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as RunOutputRow[];
		return rows.map(rowToMeta);
	}

	createOutput(options: CreateRunOutputOptions): RunOutputRecord {
		const outputId = (options.outputId ?? randomUUID()) as RunOutputId;
		const createdAt = options.createdAt ?? Date.now();

		if (!validateRelativePath(options.relativePath)) {
			throw new Error(`Invalid relative path: ${options.relativePath}`);
		}

		this.db
			.prepare(
				`
			INSERT INTO run_outputs (
				output_id, run_id, kind, storage_root_kind, relative_path,
				size_bytes, content_hash, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				outputId,
				options.runId,
				options.kind,
				options.storageRootKind,
				options.relativePath,
				options.sizeBytes ?? null,
				options.contentHash ?? null,
				createdAt,
			);

		log.info('run_output.created', {
			message: 'Run output created',
			data: { runId: options.runId, outputId, kind: options.kind },
		});

		const record = this.getOutput(outputId);
		if (!record) {
			throw new Error('Failed to retrieve created run output');
		}
		return record;
	}

	updateOutput(outputId: RunOutputId, patch: UpdateRunOutputOptions): RunOutputRecord {
		if (!isValidOutputId(outputId)) {
			throw new Error(`Invalid output ID: ${outputId}`);
		}

		const existing = this.getOutput(outputId);
		if (!existing) {
			throw new Error(`Run output not found: ${outputId}`);
		}

		const updates: string[] = [];
		const params: (string | number)[] = [];

		if (patch.sizeBytes !== undefined) {
			updates.push('size_bytes = ?');
			params.push(patch.sizeBytes);
		}
		if (patch.contentHash !== undefined) {
			updates.push('content_hash = ?');
			params.push(patch.contentHash);
		}

		if (updates.length > 0) {
			params.push(outputId);
			this.db
				.prepare(`UPDATE run_outputs SET ${updates.join(', ')} WHERE output_id = ?`)
				.run(...params);
		}

		const record = this.getOutput(outputId);
		if (!record) {
			throw new Error('Failed to retrieve updated run output');
		}
		return record;
	}

	deleteOutput(outputId: RunOutputId): boolean {
		if (!isValidOutputId(outputId)) return false;

		const result = this.db.prepare('DELETE FROM run_outputs WHERE output_id = ?').run(outputId);
		if (result.changes > 0) {
			log.info('run_output.deleted', {
				message: 'Run output deleted',
				data: { outputId },
			});
			return true;
		}
		return false;
	}

	deleteOutputsForRun(runId: RunId): number {
		const result = this.db.prepare('DELETE FROM run_outputs WHERE run_id = ?').run(runId);
		if (result.changes > 0) {
			log.info('run_outputs.deleted_for_run', {
				message: 'Run outputs deleted for run',
				data: { runId, count: result.changes },
			});
		}
		return result.changes;
	}
}
