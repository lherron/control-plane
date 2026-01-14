/**
 * WrkqActorDirectoryDb: SQLite-backed implementation of wrkq actor directory.
 *
 * This replaces the file-based WrkqActorDirectory for persistence while maintaining
 * the same public interface. Actors are stored in the wrkq_actors table.
 *
 * Key behaviors:
 * - Slug uniqueness enforced at DB level (UNIQUE constraint)
 * - Slug normalization matching the file-based implementation
 * - In-memory cache for fast reads (write-through to DB)
 */

import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { WrkqConflictError, WrkqNotFoundError } from '../../services/wrkq-utils.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Types (matching WrkqActorDirectory interface)
// =============================================================================

export interface WrkqActorRecord {
	actor_id: string;
	slug: string;
	display_name?: string;
	role: 'human' | 'agent' | 'system';
	meta?: Record<string, unknown>;
	created_at: string;
	updated_at: string;
}

// =============================================================================
// Helper Functions
// =============================================================================

function normalizeSlug(input: string): string {
	return input
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

// =============================================================================
// Row Types
// =============================================================================

interface ActorRow {
	actor_id: string;
	slug: string;
	display_name: string | null;
	role: string;
	meta_json: string | null;
	created_at_ms: number;
	updated_at_ms: number;
	created_at_iso: string | null;
	updated_at_iso: string | null;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function actorRowToRecord(row: ActorRow): WrkqActorRecord {
	const record: WrkqActorRecord = {
		actor_id: row.actor_id,
		slug: row.slug,
		role: row.role as WrkqActorRecord['role'],
		created_at: row.created_at_iso || new Date(row.created_at_ms).toISOString(),
		updated_at: row.updated_at_iso || new Date(row.updated_at_ms).toISOString(),
	};

	if (row.display_name) {
		record.display_name = row.display_name;
	}
	if (row.meta_json) {
		record.meta = JSON.parse(row.meta_json);
	}

	return record;
}

// =============================================================================
// WrkqActorDirectoryDb Class
// =============================================================================

export class WrkqActorDirectoryDb {
	private actors = new Map<string, WrkqActorRecord>();
	private slugIndex = new Map<string, string>();

	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	/**
	 * Load actors from SQLite into memory cache.
	 */
	async load(): Promise<void> {
		const rows = this.db.prepare('SELECT * FROM wrkq_actors ORDER BY slug').all() as ActorRow[];

		this.actors.clear();
		this.slugIndex.clear();

		for (const row of rows) {
			const record = actorRowToRecord(row);
			this.actors.set(record.actor_id, record);
			this.slugIndex.set(record.slug, record.actor_id);
		}
	}

	list(): WrkqActorRecord[] {
		return [...this.actors.values()].sort((a, b) => a.slug.localeCompare(b.slug));
	}

	getById(actorId: string): WrkqActorRecord | null {
		return this.actors.get(actorId) ?? null;
	}

	getBySlug(slug: string): WrkqActorRecord | null {
		const normalized = normalizeSlug(slug);
		const id = this.slugIndex.get(normalized);
		return id ? (this.actors.get(id) ?? null) : null;
	}

	create(input: {
		slug: string;
		display_name?: string;
		role?: WrkqActorRecord['role'];
		meta?: Record<string, unknown>;
	}): WrkqActorRecord {
		const slug = normalizeSlug(input.slug);
		if (!slug) {
			throw new WrkqConflictError('Actor slug is required');
		}
		if (this.slugIndex.has(slug)) {
			throw new WrkqConflictError(`Actor slug already exists: ${slug}`);
		}

		const now = Date.now();
		const nowIso = new Date(now).toISOString();
		const actorId = randomUUID();

		const actor: WrkqActorRecord = {
			actor_id: actorId,
			slug,
			display_name: input.display_name,
			role: input.role ?? 'agent',
			meta: input.meta,
			created_at: nowIso,
			updated_at: nowIso,
		};

		// Insert into DB
		this.db
			.prepare(
				`
			INSERT INTO wrkq_actors (
				actor_id, slug, display_name, role, meta_json,
				created_at_ms, updated_at_ms, created_at_iso, updated_at_iso
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				actor.actor_id,
				actor.slug,
				actor.display_name ?? null,
				actor.role,
				actor.meta ? JSON.stringify(actor.meta) : null,
				now,
				now,
				nowIso,
				nowIso,
			);

		// Update cache
		this.actors.set(actor.actor_id, actor);
		this.slugIndex.set(actor.slug, actor.actor_id);

		return actor;
	}

	update(
		actorId: string,
		patch: {
			slug?: string;
			display_name?: string | null;
			role?: WrkqActorRecord['role'];
			meta?: Record<string, unknown> | null;
		},
	): WrkqActorRecord {
		const current = this.actors.get(actorId);
		if (!current) throw new WrkqNotFoundError('Actor not found');

		const nextSlug = patch.slug ? normalizeSlug(patch.slug) : current.slug;
		if (!nextSlug) {
			throw new WrkqConflictError('Actor slug is required');
		}
		if (nextSlug !== current.slug && this.slugIndex.has(nextSlug)) {
			throw new WrkqConflictError(`Actor slug already exists: ${nextSlug}`);
		}

		const now = Date.now();
		const nowIso = new Date(now).toISOString();

		const next: WrkqActorRecord = {
			...current,
			slug: nextSlug,
			display_name:
				patch.display_name === undefined ? current.display_name : (patch.display_name ?? undefined),
			role: patch.role ?? current.role,
			meta: patch.meta === undefined ? current.meta : (patch.meta ?? undefined),
			updated_at: nowIso,
		};

		// Update DB
		this.db
			.prepare(
				`
			UPDATE wrkq_actors SET
				slug = ?,
				display_name = ?,
				role = ?,
				meta_json = ?,
				updated_at_ms = ?,
				updated_at_iso = ?
			WHERE actor_id = ?
		`,
			)
			.run(
				next.slug,
				next.display_name ?? null,
				next.role,
				next.meta ? JSON.stringify(next.meta) : null,
				now,
				nowIso,
				actorId,
			);

		// Update cache
		this.actors.set(actorId, next);
		if (nextSlug !== current.slug) {
			this.slugIndex.delete(current.slug);
			this.slugIndex.set(nextSlug, actorId);
		}

		return next;
	}

	/**
	 * Delete an actor by ID.
	 * Returns true if the actor existed and was deleted.
	 */
	delete(actorId: string): boolean {
		const actor = this.actors.get(actorId);
		if (!actor) return false;

		// Delete from DB
		this.db.prepare('DELETE FROM wrkq_actors WHERE actor_id = ?').run(actorId);

		// Delete from cache
		this.actors.delete(actorId);
		this.slugIndex.delete(actor.slug);

		return true;
	}
}
