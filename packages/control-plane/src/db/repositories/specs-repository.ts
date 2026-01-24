import { randomUUID } from 'node:crypto';
import type { ProjectId, SpecDocument, SpecManifest, SpecSection } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type {
	CreateSpecOptions,
	ISpecsRepository,
	UpdateSpecOptions,
} from '../../repository-interfaces.js';
import { SpecRevisionConflictError, SpecSlugConflictError } from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

interface SpecRow {
	id: string;
	project_id: string;
	slug: string;
	title: string;
	version: string;
	rev: number;
	overview: string;
	sections: string;
	schema_version: number;
	session_id: string | null;
	created_at: number;
	updated_at: number;
	created_by: string | null;
	updated_by: string | null;
}

/**
 * Generate default sections with fresh UUIDs.
 * Each call returns new sections with unique IDs.
 */
function createDefaultSections(): SpecSection[] {
	return [
		{ id: randomUUID(), kind: 'goals', label: 'Goals', order: 0, items: [] },
		{ id: randomUUID(), kind: 'non-goals', label: 'Non-Goals', order: 1, items: [] },
		{ id: randomUUID(), kind: 'features', label: 'Features', order: 2, items: [] },
		{ id: randomUUID(), kind: 'constraints', label: 'Constraints', order: 3, items: [] },
		{ id: randomUUID(), kind: 'open-questions', label: 'Open Questions', order: 4, items: [] },
	];
}

/**
 * Convert a title to a URL-friendly slug.
 * Lowercase, replace spaces with hyphens, remove non-alphanumeric characters.
 */
function slugify(title: string): string {
	return title
		.toLowerCase()
		.trim()
		.replace(/\s+/g, '-')
		.replace(/[^a-z0-9-]/g, '')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');
}

/**
 * Convert a database row to a SpecDocument.
 */
function rowToSpec(row: SpecRow): SpecDocument {
	return {
		schemaVersion: 1,
		id: row.id,
		slug: row.slug,
		title: row.title,
		version: row.version,
		rev: row.rev,
		overview: row.overview,
		sections: JSON.parse(row.sections) as SpecSection[],
		metadata: {
			projectId: row.project_id,
			sessionId: row.session_id ?? undefined,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
			createdBy: row.created_by ?? undefined,
			updatedBy: row.updated_by ?? undefined,
		},
	};
}

/**
 * Convert a database row to a SpecManifest (lightweight summary).
 */
function rowToManifest(row: SpecRow): SpecManifest {
	return {
		id: row.id,
		slug: row.slug,
		title: row.title,
		version: row.version,
		rev: row.rev,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/**
 * SQLite-backed specs repository implementation.
 *
 * Stores spec documents with sections serialized as JSON.
 * Supports optimistic concurrency control via revision numbers.
 */
export class SpecsRepositoryDb implements ISpecsRepository {
	constructor(private readonly db: SqliteDatabase) {}

	getSpec(projectId: ProjectId, slug: string): SpecDocument | null {
		const row = this.db
			.prepare(
				`SELECT id, project_id, slug, title, version, rev, overview, sections,
					   schema_version, session_id, created_at, updated_at, created_by, updated_by
				FROM specs
				WHERE project_id = ? AND slug = ?`,
			)
			.get(projectId, slug) as SpecRow | undefined;
		return row ? rowToSpec(row) : null;
	}

	listSpecs(projectId: ProjectId): SpecManifest[] {
		const rows = this.db
			.prepare(
				`SELECT id, project_id, slug, title, version, rev, overview, sections,
					   schema_version, session_id, created_at, updated_at, created_by, updated_by
				FROM specs
				WHERE project_id = ?
				ORDER BY updated_at DESC`,
			)
			.all(projectId) as SpecRow[];
		return rows.map(rowToManifest);
	}

	createSpec(options: CreateSpecOptions): SpecDocument {
		const id = randomUUID();
		const now = Date.now();
		const slug = options.slug ?? slugify(options.title);
		const version = options.version ?? '0.1.0';
		const overview = options.overview ?? '';
		const sections = options.sections ?? createDefaultSections();

		// Check for slug conflict
		const existing = this.db
			.prepare('SELECT 1 FROM specs WHERE project_id = ? AND slug = ?')
			.get(options.projectId, slug);
		if (existing) {
			throw new SpecSlugConflictError(options.projectId, slug);
		}

		this.db
			.prepare(
				`INSERT INTO specs (id, project_id, slug, title, version, rev, overview, sections,
								   schema_version, session_id, created_at, updated_at, created_by, updated_by)
				VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				options.projectId,
				slug,
				options.title,
				version,
				overview,
				JSON.stringify(sections),
				options.sessionId ?? null,
				now,
				now,
				options.createdBy ?? null,
				options.createdBy ?? null,
			);

		return {
			schemaVersion: 1,
			id,
			slug,
			title: options.title,
			version,
			rev: 0,
			overview,
			sections,
			metadata: {
				projectId: options.projectId,
				sessionId: options.sessionId,
				createdAt: now,
				updatedAt: now,
				createdBy: options.createdBy,
				updatedBy: options.createdBy,
			},
		};
	}

	updateSpec(
		projectId: ProjectId,
		slug: string,
		expectedRev: number,
		patch: UpdateSpecOptions,
	): SpecDocument {
		const existing = this.getSpec(projectId, slug);
		if (!existing) {
			throw new Error(`Spec not found: ${projectId}/${slug}`);
		}

		// Check revision
		if (existing.rev !== expectedRev) {
			throw new SpecRevisionConflictError(existing.rev, expectedRev);
		}

		const now = Date.now();
		const title = patch.title ?? existing.title;
		const version = patch.version ?? existing.version;
		const overview = patch.overview ?? existing.overview;
		const sections = patch.sections ?? existing.sections;
		// Allow setting sessionId if provided, otherwise preserve existing
		const sessionId = patch.sessionId ?? existing.metadata.sessionId;

		const result = this.db
			.prepare(
				`UPDATE specs
				SET title = ?, version = ?, overview = ?, sections = ?, session_id = ?,
					updated_at = ?, updated_by = ?, rev = rev + 1
				WHERE project_id = ? AND slug = ? AND rev = ?`,
			)
			.run(
				title,
				version,
				overview,
				JSON.stringify(sections),
				sessionId ?? null,
				now,
				patch.updatedBy ?? null,
				projectId,
				slug,
				expectedRev,
			);

		if (result.changes === 0) {
			// Race condition: someone else updated it
			const current = this.getSpec(projectId, slug);
			throw new SpecRevisionConflictError(current?.rev ?? -1, expectedRev);
		}

		return {
			schemaVersion: 1,
			id: existing.id,
			slug,
			title,
			version,
			rev: expectedRev + 1,
			overview,
			sections,
			metadata: {
				projectId,
				sessionId,
				createdAt: existing.metadata.createdAt,
				updatedAt: now,
				createdBy: existing.metadata.createdBy,
				updatedBy: patch.updatedBy,
			},
		};
	}

	deleteSpec(projectId: ProjectId, slug: string): boolean {
		const result = this.db
			.prepare('DELETE FROM specs WHERE project_id = ? AND slug = ?')
			.run(projectId, slug);
		return result.changes > 0;
	}
}
