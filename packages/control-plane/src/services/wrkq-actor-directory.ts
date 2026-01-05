import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson, ensureDir } from '../fs.js';
import { WrkqConflictError, WrkqNotFoundError } from './wrkq-utils.js';

export interface WrkqActorRecord {
	actor_id: string;
	slug: string;
	display_name?: string;
	role: 'human' | 'agent' | 'system';
	meta?: Record<string, unknown>;
	created_at: string;
	updated_at: string;
}

interface WrkqActorDirectoryFile {
	v: 1;
	actors: WrkqActorRecord[];
}

function normalizeSlug(input: string): string {
	return input
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

export class WrkqActorDirectory {
	private actors = new Map<string, WrkqActorRecord>();
	private slugIndex = new Map<string, string>();

	constructor(private readonly stateDir: string) {}

	private filePath(): string {
		return join(this.stateDir, 'wrkq-actors.json');
	}

	async load(): Promise<void> {
		ensureDir(this.stateDir);
		if (!existsSync(this.filePath())) return;
		try {
			const raw = JSON.parse(readFileSync(this.filePath(), 'utf-8')) as WrkqActorDirectoryFile;
			if (raw.v !== 1 || !Array.isArray(raw.actors)) return;
			this.actors.clear();
			this.slugIndex.clear();
			for (const actor of raw.actors) {
				this.actors.set(actor.actor_id, actor);
				this.slugIndex.set(actor.slug, actor.actor_id);
			}
		} catch (err) {
			console.error('[WrkqActorDirectory] Failed to load actor directory:', err);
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
		const now = new Date().toISOString();
		const actor: WrkqActorRecord = {
			actor_id: randomUUID(),
			slug,
			display_name: input.display_name,
			role: input.role ?? 'agent',
			meta: input.meta,
			created_at: now,
			updated_at: now,
		};
		this.actors.set(actor.actor_id, actor);
		this.slugIndex.set(actor.slug, actor.actor_id);
		this.persist();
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
		const next: WrkqActorRecord = {
			...current,
			slug: nextSlug,
			display_name:
				patch.display_name === undefined ? current.display_name : (patch.display_name ?? undefined),
			role: patch.role ?? current.role,
			meta: patch.meta === undefined ? current.meta : (patch.meta ?? undefined),
			updated_at: new Date().toISOString(),
		};
		this.actors.set(actorId, next);
		if (nextSlug !== current.slug) {
			this.slugIndex.delete(current.slug);
			this.slugIndex.set(nextSlug, actorId);
		}
		this.persist();
		return next;
	}

	private persist(): void {
		const payload: WrkqActorDirectoryFile = {
			v: 1,
			actors: [...this.actors.values()],
		};
		atomicWriteJson(this.filePath(), payload);
	}
}
