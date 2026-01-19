/**
 * SessionOutputsRepositoryDb: SQLite-backed implementation of session outputs storage.
 *
 * Session outputs track file-backed artifacts (transcripts, pi sessions, etc.)
 * associated with sessions. The actual content remains on disk; this table
 * stores metadata and paths for secure resolution.
 *
 * Key design decisions:
 * - storage_root_kind + relative_path enable secure file serving
 * - path_abs is for debugging only; never used for serving
 * - content_hash allows ETag generation for caching
 * - Foreign key to sessions with CASCADE delete
 *
 * Security considerations:
 * - relative_path must not contain ".." segments
 * - storage_root_kind maps to allowlisted directories only
 * - Never store absolute paths for serving
 */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SessionId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type {
	CreateSessionOutputOptions,
	ISessionOutputsRepository,
	SessionOutputMeta,
	SessionOutputRecord,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface SessionOutputRow {
	output_id: string;
	session_id: string;
	kind: string;
	storage_root_kind: string;
	relative_path: string;
	path_abs: string | null;
	size_bytes: number | null;
	content_hash: string | null;
	created_at: number;
	last_seen_at: number | null;
}

// =============================================================================
// Helper Functions
// =============================================================================

function isValidOutputId(id: string): boolean {
	return /^[a-zA-Z0-9_-]+$/.test(id);
}

/**
 * Validate that a relative path does not contain directory traversal.
 */
function validateRelativePath(path: string): boolean {
	if (!path || path.includes('..') || path.startsWith('/')) {
		return false;
	}
	return true;
}

/**
 * Resolve a storage root kind to an absolute directory path.
 *
 * Allowlisted roots:
 * - cp_state_dir: ${stateDir}
 * - cp_transcripts_dir: ${stateDir}/transcripts
 * - pi_sessions_dir: ${stateDir}/pi-sessions (or configured equivalent)
 */
export function resolveStorageRoot(
	storageRootKind: string,
	stateDir: string,
	piSessionsDir?: string,
): string | null {
	switch (storageRootKind) {
		case 'cp_state_dir':
			return stateDir;
		case 'cp_transcripts_dir':
			return join(stateDir, 'transcripts');
		case 'cp_media_dir':
			return join(stateDir, 'media');
		case 'cp_recordings_dir':
			return join(stateDir, 'recordings');
		case 'pi_sessions_dir':
			return piSessionsDir ?? join(stateDir, 'pi-sessions');
		default:
			return null;
	}
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToMeta(row: SessionOutputRow): SessionOutputMeta {
	return {
		outputId: row.output_id,
		sessionId: row.session_id as SessionId,
		kind: row.kind,
		storageRootKind: row.storage_root_kind,
		relativePath: row.relative_path,
		pathAbs: row.path_abs ?? undefined,
		sizeBytes: row.size_bytes ?? undefined,
		contentHash: row.content_hash ?? undefined,
		createdAt: row.created_at,
		lastSeenAt: row.last_seen_at ?? undefined,
	};
}

function rowToRecord(
	row: SessionOutputRow,
	stateDir: string,
	piSessionsDir?: string,
): SessionOutputRecord {
	const meta = rowToMeta(row);

	// Resolve the absolute path for serving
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
// SessionOutputsRepositoryDb Class
// =============================================================================

export class SessionOutputsRepositoryDb implements ISessionOutputsRepository {
	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
		private readonly piSessionsDir?: string,
	) {}

	/**
	 * Get a session output by ID.
	 */
	getOutput(outputId: string): SessionOutputRecord | null {
		if (!isValidOutputId(outputId)) return null;

		const row = this.db
			.prepare('SELECT * FROM session_outputs WHERE output_id = ?')
			.get(outputId) as SessionOutputRow | undefined;

		if (!row) return null;
		return rowToRecord(row, this.stateDir, this.piSessionsDir);
	}

	/**
	 * List session output metadata with optional filters.
	 */
	listOutputs(options?: {
		sessionId?: SessionId;
		kind?: string;
		limit?: number;
	}): SessionOutputMeta[] {
		const conditions: string[] = [];
		const params: (string | number)[] = [];

		if (options?.sessionId) {
			conditions.push('session_id = ?');
			params.push(options.sessionId);
		}
		if (options?.kind) {
			conditions.push('kind = ?');
			params.push(options.kind);
		}

		let sql = 'SELECT * FROM session_outputs';
		if (conditions.length > 0) {
			sql += ` WHERE ${conditions.join(' AND ')}`;
		}
		sql += ' ORDER BY created_at DESC';

		if (options?.limit) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as SessionOutputRow[];
		return rows.map(rowToMeta);
	}

	/**
	 * Get a session output by session ID and relative path.
	 */
	getOutputByPath(sessionId: SessionId, relativePath: string): SessionOutputRecord | null {
		if (!validateRelativePath(relativePath)) return null;

		const row = this.db
			.prepare('SELECT * FROM session_outputs WHERE session_id = ? AND relative_path = ?')
			.get(sessionId, relativePath) as SessionOutputRow | undefined;

		if (!row) return null;
		return rowToRecord(row, this.stateDir, this.piSessionsDir);
	}

	/**
	 * Get a session output by session ID and kind.
	 */
	getOutputByKind(sessionId: SessionId, kind: string): SessionOutputRecord | null {
		const row = this.db
			.prepare('SELECT * FROM session_outputs WHERE session_id = ? AND kind = ? LIMIT 1')
			.get(sessionId, kind) as SessionOutputRow | undefined;

		if (!row) return null;
		return rowToRecord(row, this.stateDir, this.piSessionsDir);
	}

	/**
	 * Create a new session output.
	 */
	createOutput(options: CreateSessionOutputOptions): SessionOutputRecord {
		const outputId = randomUUID();
		const now = Date.now();

		// Validate relative path
		if (!validateRelativePath(options.relativePath)) {
			throw new Error(`Invalid relative path: ${options.relativePath}`);
		}

		this.db
			.prepare(
				`
			INSERT INTO session_outputs (
				output_id, session_id, kind, storage_root_kind, relative_path,
				path_abs, size_bytes, content_hash, created_at, last_seen_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
		`,
			)
			.run(
				outputId,
				options.sessionId,
				options.kind,
				options.storageRootKind,
				options.relativePath,
				options.pathAbs ?? null,
				options.sizeBytes ?? null,
				options.contentHash ?? null,
				now,
			);

		log.info('session_output.created', {
			message: 'Session output created',
			data: { outputId, sessionId: options.sessionId, kind: options.kind },
		});

		const record = this.getOutput(outputId);
		if (!record) {
			throw new Error('Failed to retrieve created session output');
		}
		return record;
	}

	/**
	 * Update a session output.
	 */
	updateOutput(
		outputId: string,
		patch: {
			sizeBytes?: number;
			contentHash?: string;
			lastSeenAt?: number;
		},
	): SessionOutputRecord {
		if (!isValidOutputId(outputId)) {
			throw new Error(`Invalid output ID: ${outputId}`);
		}

		const existing = this.getOutput(outputId);
		if (!existing) {
			throw new Error(`Session output not found: ${outputId}`);
		}

		const updates: string[] = [];
		const params: (string | number | null)[] = [];

		if (patch.sizeBytes !== undefined) {
			updates.push('size_bytes = ?');
			params.push(patch.sizeBytes);
		}
		if (patch.contentHash !== undefined) {
			updates.push('content_hash = ?');
			params.push(patch.contentHash);
		}
		if (patch.lastSeenAt !== undefined) {
			updates.push('last_seen_at = ?');
			params.push(patch.lastSeenAt);
		}

		if (updates.length > 0) {
			params.push(outputId);
			this.db
				.prepare(`UPDATE session_outputs SET ${updates.join(', ')} WHERE output_id = ?`)
				.run(...params);
		}

		const record = this.getOutput(outputId);
		if (!record) {
			throw new Error('Failed to retrieve updated session output');
		}
		return record;
	}

	/**
	 * Delete a session output.
	 */
	deleteOutput(outputId: string): boolean {
		if (!isValidOutputId(outputId)) return false;

		const result = this.db.prepare('DELETE FROM session_outputs WHERE output_id = ?').run(outputId);

		if (result.changes > 0) {
			log.info('session_output.deleted', {
				message: 'Session output deleted',
				data: { outputId },
			});
			return true;
		}
		return false;
	}

	/**
	 * Delete all outputs for a session.
	 */
	deleteOutputsForSession(sessionId: SessionId): number {
		const result = this.db
			.prepare('DELETE FROM session_outputs WHERE session_id = ?')
			.run(sessionId);

		if (result.changes > 0) {
			log.info('session_outputs.deleted_for_session', {
				message: 'Session outputs deleted for session',
				data: { sessionId, count: result.changes },
			});
		}

		return result.changes;
	}
}
