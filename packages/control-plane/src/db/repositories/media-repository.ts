/**
 * MediaRepositoryDb: SQLite-backed implementation of media storage.
 *
 * This provides a SQLite-backed alternative to the file-based media functions.
 * Media metadata is stored in the database with support for both file-backed
 * and database-backed binary storage.
 *
 * Key behaviors:
 * - File-backed (default): metadata in DB, binary on disk
 * - DB-backed (optional): both metadata and binary in DB for small files
 * - Cascade SET NULL when project or run is deleted
 * - Path validation to prevent directory traversal attacks
 *
 * Security considerations:
 * - relative_path must not contain ".." segments
 * - storage_root_kind maps to allowlisted directories only
 * - Never store absolute paths for serving
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { ProjectId, RunId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type {
	IMediaRepository,
	MediaMeta,
	MediaRecord,
	StoreMediaOptions,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// Maximum size for DB-backed storage (256KB)
const MAX_DB_STORAGE_SIZE = 256 * 1024;

// =============================================================================
// Row Types
// =============================================================================

interface MediaRow {
	media_id: string;
	filename: string | null;
	mime_type: string | null;
	size_bytes: number;
	created_at: number;
	storage_kind: 'file' | 'db';
	storage_root_kind: string | null;
	relative_path: string | null;
	data: Buffer | null;
	project_id: string | null;
	run_id: string | null;
}

// =============================================================================
// Helper Functions
// =============================================================================

function isValidMediaId(id: string): boolean {
	return /^[a-zA-Z0-9_-]+$/.test(id);
}

function getMediaDir(stateDir: string): string {
	return join(stateDir, 'media');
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
 */
function resolveStorageRoot(storageRootKind: string, stateDir: string): string | null {
	switch (storageRootKind) {
		case 'cp_media_dir':
			return getMediaDir(stateDir);
		case 'cp_state_dir':
			return stateDir;
		default:
			return null;
	}
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToMeta(row: MediaRow): MediaMeta {
	return {
		id: row.media_id,
		filename: row.filename ?? undefined,
		mimeType: row.mime_type ?? undefined,
		size: row.size_bytes,
		createdAt: row.created_at,
		projectId: (row.project_id as ProjectId) ?? undefined,
		runId: (row.run_id as RunId) ?? undefined,
	};
}

function rowToRecord(row: MediaRow, stateDir: string): MediaRecord {
	const meta = rowToMeta(row);

	if (row.storage_kind === 'db') {
		return {
			...meta,
			storageKind: 'db',
			data: row.data ?? undefined,
		};
	}

	// File-backed: resolve the absolute path
	const rootDir = resolveStorageRoot(row.storage_root_kind!, stateDir);
	const dataPath = rootDir && row.relative_path ? join(rootDir, row.relative_path) : undefined;

	return {
		...meta,
		storageKind: 'file',
		dataPath,
	};
}

// =============================================================================
// MediaRepositoryDb Class
// =============================================================================

export class MediaRepositoryDb implements IMediaRepository {
	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	/**
	 * Get a media record by ID.
	 */
	getMedia(mediaId: string): MediaRecord | null {
		if (!isValidMediaId(mediaId)) return null;

		const row = this.db.prepare('SELECT * FROM media WHERE media_id = ?').get(mediaId) as
			| MediaRow
			| undefined;

		if (!row) return null;
		return rowToRecord(row, this.stateDir);
	}

	/**
	 * List media metadata with optional filters.
	 */
	listMedia(options?: { projectId?: ProjectId; runId?: RunId; limit?: number }): MediaMeta[] {
		const conditions: string[] = [];
		const params: (string | number)[] = [];

		if (options?.projectId) {
			conditions.push('project_id = ?');
			params.push(options.projectId);
		}
		if (options?.runId) {
			conditions.push('run_id = ?');
			params.push(options.runId);
		}

		let sql = 'SELECT * FROM media';
		if (conditions.length > 0) {
			sql += ` WHERE ${conditions.join(' AND ')}`;
		}
		sql += ' ORDER BY created_at DESC';

		if (options?.limit) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as MediaRow[];
		return rows.map(rowToMeta);
	}

	/**
	 * Store media data and return the record.
	 */
	storeMedia(data: Buffer, options?: StoreMediaOptions): MediaRecord {
		const mediaId = randomUUID();
		const now = Date.now();
		const size = data.length;

		// Decide storage mode
		const useDbStorage = options?.preferDb && size <= MAX_DB_STORAGE_SIZE;

		if (useDbStorage) {
			// DB-backed storage
			this.db
				.prepare(
					`
				INSERT INTO media (
					media_id, filename, mime_type, size_bytes, created_at,
					storage_kind, storage_root_kind, relative_path, data,
					project_id, run_id
				) VALUES (?, ?, ?, ?, ?, 'db', NULL, NULL, ?, ?, ?)
			`,
				)
				.run(
					mediaId,
					options?.filename ?? null,
					options?.mimeType ?? null,
					size,
					now,
					data,
					options?.projectId ?? null,
					options?.runId ?? null,
				);

			log.info('media.stored.db', {
				message: 'Media stored in database',
				data: { mediaId, size },
			});

			return {
				id: mediaId,
				filename: options?.filename,
				mimeType: options?.mimeType,
				size,
				createdAt: now,
				projectId: options?.projectId,
				runId: options?.runId,
				storageKind: 'db',
				data,
			};
		}

		// File-backed storage (default)
		const mediaDir = getMediaDir(this.stateDir);
		mkdirSync(mediaDir, { recursive: true });

		const relativePath = `${mediaId}.bin`;
		const dataPath = join(mediaDir, relativePath);

		// Write binary data to file
		writeFileSync(dataPath, data);

		// Store metadata in DB
		this.db
			.prepare(
				`
			INSERT INTO media (
				media_id, filename, mime_type, size_bytes, created_at,
				storage_kind, storage_root_kind, relative_path, data,
				project_id, run_id
			) VALUES (?, ?, ?, ?, ?, 'file', 'cp_media_dir', ?, NULL, ?, ?)
		`,
			)
			.run(
				mediaId,
				options?.filename ?? null,
				options?.mimeType ?? null,
				size,
				now,
				relativePath,
				options?.projectId ?? null,
				options?.runId ?? null,
			);

		log.info('media.stored.file', {
			message: 'Media stored as file',
			data: { mediaId, size, path: dataPath },
		});

		return {
			id: mediaId,
			filename: options?.filename,
			mimeType: options?.mimeType,
			size,
			createdAt: now,
			projectId: options?.projectId,
			runId: options?.runId,
			storageKind: 'file',
			dataPath,
		};
	}

	/**
	 * Delete a media record and its file (if file-backed).
	 */
	deleteMedia(mediaId: string): boolean {
		if (!isValidMediaId(mediaId)) return false;

		const row = this.db.prepare('SELECT * FROM media WHERE media_id = ?').get(mediaId) as
			| MediaRow
			| undefined;

		if (!row) return false;

		// Delete from DB first
		this.db.prepare('DELETE FROM media WHERE media_id = ?').run(mediaId);

		// If file-backed, try to delete the file
		if (row.storage_kind === 'file' && row.storage_root_kind && row.relative_path) {
			if (validateRelativePath(row.relative_path)) {
				const rootDir = resolveStorageRoot(row.storage_root_kind, this.stateDir);
				if (rootDir) {
					const dataPath = join(rootDir, row.relative_path);
					try {
						if (existsSync(dataPath)) {
							unlinkSync(dataPath);
						}
					} catch (err) {
						log.warn('media.delete.file_failed', {
							message: 'Failed to delete media file',
							data: { mediaId, path: dataPath, error: String(err) },
						});
					}
				}
			}
		}

		log.info('media.deleted', {
			message: 'Media deleted',
			data: { mediaId },
		});

		return true;
	}

	/**
	 * Import a media record from legacy file storage.
	 * Called during import phase to migrate existing media.
	 */
	importFromFile(
		mediaId: string,
		meta: {
			filename?: string;
			mimeType?: string;
			size: number;
			createdAt: number;
		},
	): void {
		// Legacy files use the pattern: {mediaId}.bin and {mediaId}.json
		const relativePath = `${mediaId}.bin`;

		this.db
			.prepare(
				`
			INSERT OR IGNORE INTO media (
				media_id, filename, mime_type, size_bytes, created_at,
				storage_kind, storage_root_kind, relative_path, data,
				project_id, run_id
			) VALUES (?, ?, ?, ?, ?, 'file', 'cp_media_dir', ?, NULL, NULL, NULL)
		`,
			)
			.run(
				mediaId,
				meta.filename ?? null,
				meta.mimeType ?? null,
				meta.size,
				meta.createdAt,
				relativePath,
			);
	}
}

// =============================================================================
// File-based IMediaRepository adapter (for non-SQLite mode)
// =============================================================================

/**
 * File-based media repository that implements IMediaRepository using the
 * legacy file storage pattern for use when SQLite is not enabled.
 */
export class MediaRepositoryFile implements IMediaRepository {
	constructor(private readonly stateDir: string) {}

	getMedia(mediaId: string): MediaRecord | null {
		if (!isValidMediaId(mediaId)) return null;

		const mediaDir = getMediaDir(this.stateDir);
		const dataPath = join(mediaDir, `${mediaId}.bin`);
		const metaPath = join(mediaDir, `${mediaId}.json`);

		if (!existsSync(dataPath) || !existsSync(metaPath)) return null;

		try {
			const meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
			const size = meta.size ?? statSync(dataPath).size;

			return {
				id: meta.id,
				filename: meta.filename,
				mimeType: meta.mimeType,
				size,
				createdAt: meta.createdAt,
				storageKind: 'file',
				dataPath,
			};
		} catch {
			return null;
		}
	}

	listMedia(options?: { projectId?: ProjectId; runId?: RunId; limit?: number }): MediaMeta[] {
		// File-based implementation doesn't track project/run associations
		// List all media files in the directory
		const mediaDir = getMediaDir(this.stateDir);

		if (!existsSync(mediaDir)) return [];

		const result: MediaMeta[] = [];
		const { readdirSync } = require('node:fs');
		const files = readdirSync(mediaDir) as string[];

		for (const file of files) {
			if (!file.endsWith('.json')) continue;

			const mediaId = file.replace('.json', '');
			if (!isValidMediaId(mediaId)) continue;

			try {
				const metaPath = join(mediaDir, file);
				const meta = JSON.parse(readFileSync(metaPath, 'utf-8'));

				result.push({
					id: meta.id,
					filename: meta.filename,
					mimeType: meta.mimeType,
					size: meta.size,
					createdAt: meta.createdAt,
				});
			} catch {
				// Skip invalid files
			}
		}

		// Sort by createdAt descending
		result.sort((a, b) => b.createdAt - a.createdAt);

		if (options?.limit) {
			return result.slice(0, options.limit);
		}

		return result;
	}

	storeMedia(data: Buffer, options?: StoreMediaOptions): MediaRecord {
		const mediaId = randomUUID();
		const mediaDir = getMediaDir(this.stateDir);
		mkdirSync(mediaDir, { recursive: true });

		const dataPath = join(mediaDir, `${mediaId}.bin`);
		const metaPath = join(mediaDir, `${mediaId}.json`);

		writeFileSync(dataPath, data);

		const meta = {
			id: mediaId,
			filename: options?.filename,
			mimeType: options?.mimeType,
			size: data.length,
			createdAt: Date.now(),
		};

		writeFileSync(metaPath, JSON.stringify(meta));

		return {
			...meta,
			storageKind: 'file' as const,
			dataPath,
		};
	}

	deleteMedia(mediaId: string): boolean {
		if (!isValidMediaId(mediaId)) return false;

		const mediaDir = getMediaDir(this.stateDir);
		const dataPath = join(mediaDir, `${mediaId}.bin`);
		const metaPath = join(mediaDir, `${mediaId}.json`);

		let deleted = false;

		try {
			if (existsSync(dataPath)) {
				unlinkSync(dataPath);
				deleted = true;
			}
			if (existsSync(metaPath)) {
				unlinkSync(metaPath);
				deleted = true;
			}
		} catch {
			// Ignore delete errors
		}

		return deleted;
	}
}
