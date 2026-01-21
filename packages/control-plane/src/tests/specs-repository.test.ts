/**
 * Tests for specs repository storage.
 *
 * Why: Specs are structured documents that support optimistic concurrency control
 * via revision numbers. This ensures data integrity when multiple users edit specs.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ProjectRepositoryDb } from '../db/repositories/project-repository.js';
import { SpecsRepositoryDb } from '../db/repositories/specs-repository.js';
import { SqliteState } from '../db/sqlite-state.js';
import { SpecRevisionConflictError, SpecSlugConflictError } from '../repository-interfaces.js';

let stateDir: string;
let sqliteState: SqliteState | null = null;
let projectId: string;

before(() => {
	stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rex-specs-test-'));
});

after(() => {
	sqliteState?.close();
	if (stateDir) {
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
});

function cleanupDb() {
	sqliteState?.close();
	sqliteState = null;
	const dbPath = path.join(stateDir, 'control-plane.db');
	if (fs.existsSync(dbPath)) fs.rmSync(dbPath);
	if (fs.existsSync(`${dbPath}-wal`)) fs.rmSync(`${dbPath}-wal`);
	if (fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-shm`);
}

function setupDb(): void {
	cleanupDb();
	sqliteState = SqliteState.open({ stateDir });
	projectId = 'test-project-specs';
	const projectRepo = new ProjectRepositoryDb(sqliteState.db, stateDir);
	projectRepo.upsertProject({ projectId, rootDir: path.join(stateDir, projectId) });
}

describe('SpecsRepositoryDb', () => {
	test('creates a spec with auto-generated slug', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const spec = repo.createSpec({
			projectId,
			title: 'My Test Spec',
		});

		assert.equal(spec.slug, 'my-test-spec');
		assert.equal(spec.title, 'My Test Spec');
		assert.equal(spec.version, '0.1.0');
		assert.equal(spec.rev, 0);
		assert.equal(spec.schemaVersion, 1);
		assert.equal(spec.metadata.projectId, projectId);
		assert.ok(spec.sections.length >= 5); // default sections
	});

	test('creates a spec with explicit slug', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const spec = repo.createSpec({
			projectId,
			title: 'Custom Spec Title',
			slug: 'custom-slug',
			version: '1.0.0',
			overview: 'This is a custom overview',
		});

		assert.equal(spec.slug, 'custom-slug');
		assert.equal(spec.title, 'Custom Spec Title');
		assert.equal(spec.version, '1.0.0');
		assert.equal(spec.overview, 'This is a custom overview');
	});

	test('creates a spec with custom sections', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const spec = repo.createSpec({
			projectId,
			title: 'Spec with Custom Sections',
			sections: [
				{ id: 'sec-1', kind: 'goals', label: 'My Goals', order: 0, items: [] },
				{
					id: 'sec-2',
					kind: 'features',
					label: 'Key Features',
					order: 1,
					items: [
						{ id: 'item-1', summary: 'Feature 1', status: 'draft', order: 0 },
						{
							id: 'item-2',
							summary: 'Feature 2',
							body: 'Details here',
							status: 'approved',
							order: 1,
						},
					],
				},
			],
		});

		assert.equal(spec.sections.length, 2);
		assert.equal(spec.sections[0].kind, 'goals');
		assert.equal(spec.sections[1].items.length, 2);
		assert.equal(spec.sections[1].items[1].status, 'approved');
	});

	test('throws SpecSlugConflictError on duplicate slug', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		repo.createSpec({
			projectId,
			title: 'First Spec',
			slug: 'unique-slug',
		});

		assert.throws(
			() =>
				repo.createSpec({
					projectId,
					title: 'Second Spec',
					slug: 'unique-slug',
				}),
			SpecSlugConflictError,
		);
	});

	test('gets spec by slug', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const created = repo.createSpec({
			projectId,
			title: 'Retrievable Spec',
		});

		const fetched = repo.getSpec(projectId, created.slug);
		assert.ok(fetched);
		assert.equal(fetched.id, created.id);
		assert.equal(fetched.title, 'Retrievable Spec');
	});

	test('returns null for non-existent spec', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const fetched = repo.getSpec(projectId, 'non-existent');
		assert.equal(fetched, null);
	});

	test('lists specs for project (empty)', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const specs = repo.listSpecs(projectId);
		assert.equal(specs.length, 0);
	});

	test('lists specs for project (with specs)', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		repo.createSpec({ projectId, title: 'Spec A' });
		repo.createSpec({ projectId, title: 'Spec B' });
		repo.createSpec({ projectId, title: 'Spec C' });

		const specs = repo.listSpecs(projectId);
		assert.equal(specs.length, 3);

		// Should be ordered by updated_at DESC
		const titles = specs.map((s) => s.title);
		assert.ok(titles.includes('Spec A'));
		assert.ok(titles.includes('Spec B'));
		assert.ok(titles.includes('Spec C'));
	});

	test('updates spec successfully', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const created = repo.createSpec({
			projectId,
			title: 'Original Title',
		});

		const updated = repo.updateSpec(projectId, created.slug, 0, {
			title: 'Updated Title',
			overview: 'New overview content',
			updatedBy: 'test-user',
		});

		assert.equal(updated.title, 'Updated Title');
		assert.equal(updated.overview, 'New overview content');
		assert.equal(updated.rev, 1);
		assert.equal(updated.metadata.updatedBy, 'test-user');
	});

	test('throws SpecRevisionConflictError on rev mismatch', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const created = repo.createSpec({
			projectId,
			title: 'Conflict Test',
		});

		// Update once to change rev from 0 to 1
		repo.updateSpec(projectId, created.slug, 0, { title: 'First Update' });

		// Try to update with stale rev (0 instead of 1)
		assert.throws(
			() => repo.updateSpec(projectId, created.slug, 0, { title: 'Stale Update' }),
			SpecRevisionConflictError,
		);
	});

	test('throws error when updating non-existent spec', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		assert.throws(
			() => repo.updateSpec(projectId, 'non-existent', 0, { title: 'Test' }),
			/Spec not found/,
		);
	});

	test('updates spec sections', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const created = repo.createSpec({
			projectId,
			title: 'Sections Test',
		});

		const newSections = [
			{ id: 'sec-new', kind: 'goals' as const, label: 'Updated Goals', order: 0, items: [] },
		];

		const updated = repo.updateSpec(projectId, created.slug, 0, {
			sections: newSections,
		});

		assert.equal(updated.sections.length, 1);
		assert.equal(updated.sections[0].label, 'Updated Goals');
	});

	test('deletes spec successfully', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		repo.createSpec({
			projectId,
			title: 'Deletable Spec',
			slug: 'deletable',
		});

		const deleted = repo.deleteSpec(projectId, 'deletable');
		assert.equal(deleted, true);

		const fetched = repo.getSpec(projectId, 'deletable');
		assert.equal(fetched, null);
	});

	test('returns false when deleting non-existent spec', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const deleted = repo.deleteSpec(projectId, 'non-existent');
		assert.equal(deleted, false);
	});

	test('tracks audit fields (createdBy, sessionId)', () => {
		setupDb();

		const repo = new SpecsRepositoryDb(sqliteState!.db);
		const spec = repo.createSpec({
			projectId,
			title: 'Audited Spec',
			createdBy: 'author@example.com',
			sessionId: 'session-123',
		});

		assert.equal(spec.metadata.createdBy, 'author@example.com');
		assert.equal(spec.metadata.sessionId, 'session-123');
		assert.ok(spec.metadata.createdAt > 0);
		assert.ok(spec.metadata.updatedAt > 0);
	});
});
