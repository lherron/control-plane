/**
 * Verification utilities for SQLite import.
 *
 * This module provides functions to verify that data imported from legacy JSON files
 * matches what's stored in the SQLite database. It compares counts and samples
 * records to ensure data integrity.
 *
 * Why: Count verification ensures the import process didn't miss or duplicate records.
 * Sample verification catches data corruption or transformation errors.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Binding, ProjectConfig, SessionRecord, SessionsIndex } from '@lherron/shared';
import type Database from 'better-sqlite3';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Legacy File Types
// =============================================================================

type ProjectsFile = { projects: Record<string, ProjectConfig> };
type BindingsFile = { bindings: Binding[] };

// =============================================================================
// Verification Result Types
// =============================================================================

export interface CountVerificationResult {
	entity: 'projects' | 'bindings' | 'sessions';
	legacyCount: number;
	dbCount: number;
	match: boolean;
	skipped: number; // Records skipped during import (e.g., orphaned bindings)
}

export interface SampleVerificationResult {
	entity: 'projects' | 'bindings' | 'sessions';
	sampleSize: number;
	matches: number;
	mismatches: string[]; // IDs of mismatched records
}

export interface VerificationReport {
	counts: CountVerificationResult[];
	samples: SampleVerificationResult[];
	allPassed: boolean;
	timestamp: number;
}

// =============================================================================
// Count Verification
// =============================================================================

/**
 * Count projects in legacy file vs database.
 */
export function countProjects(db: SqliteDatabase, stateDir: string): CountVerificationResult {
	const projectsPath = join(stateDir, 'projects.json');
	let legacyCount = 0;

	if (existsSync(projectsPath)) {
		const raw = JSON.parse(readFileSync(projectsPath, 'utf-8')) as ProjectsFile;
		legacyCount = Object.keys(raw.projects ?? {}).length;
	}

	const row = db.prepare('SELECT COUNT(*) as count FROM projects').get() as { count: number };
	const dbCount = row.count;

	return {
		entity: 'projects',
		legacyCount,
		dbCount,
		match: legacyCount === dbCount,
		skipped: 0,
	};
}

/**
 * Count bindings in legacy file vs database.
 * Note: Some bindings may be skipped if their project doesn't exist.
 */
export function countBindings(db: SqliteDatabase, stateDir: string): CountVerificationResult {
	const bindingsPath = join(stateDir, 'bindings.json');
	let legacyCount = 0;
	let skipped = 0;

	if (existsSync(bindingsPath)) {
		const raw = JSON.parse(readFileSync(bindingsPath, 'utf-8')) as BindingsFile;
		const bindings = raw.bindings ?? [];
		legacyCount = bindings.length;

		// Count how many have valid projects
		const projectsPath = join(stateDir, 'projects.json');
		if (existsSync(projectsPath)) {
			const projectsRaw = JSON.parse(readFileSync(projectsPath, 'utf-8')) as ProjectsFile;
			const projectIds = new Set(Object.keys(projectsRaw.projects ?? {}));
			skipped = bindings.filter((b) => !projectIds.has(b.projectId)).length;
		}
	}

	const row = db.prepare('SELECT COUNT(*) as count FROM bindings').get() as { count: number };
	const dbCount = row.count;

	return {
		entity: 'bindings',
		legacyCount,
		dbCount,
		match: legacyCount - skipped === dbCount,
		skipped,
	};
}

/**
 * Count sessions in legacy file vs database.
 * Note: Some sessions may be skipped if their project doesn't exist.
 */
export function countSessions(db: SqliteDatabase, stateDir: string): CountVerificationResult {
	const sessionsPath = join(stateDir, 'sessions', 'index.json');
	let legacyCount = 0;
	let skipped = 0;

	if (existsSync(sessionsPath)) {
		const raw = JSON.parse(readFileSync(sessionsPath, 'utf-8')) as SessionsIndex;
		const sessions = raw.v === 1 && Array.isArray(raw.sessions) ? raw.sessions : [];
		legacyCount = sessions.length;

		// Count how many have valid projects
		const projectsPath = join(stateDir, 'projects.json');
		if (existsSync(projectsPath)) {
			const projectsRaw = JSON.parse(readFileSync(projectsPath, 'utf-8')) as ProjectsFile;
			const projectIds = new Set(Object.keys(projectsRaw.projects ?? {}));
			skipped = sessions.filter((s) => !projectIds.has(s.projectId)).length;
		}
	}

	const row = db.prepare('SELECT COUNT(*) as count FROM sessions').get() as { count: number };
	const dbCount = row.count;

	return {
		entity: 'sessions',
		legacyCount,
		dbCount,
		match: legacyCount - skipped === dbCount,
		skipped,
	};
}

// =============================================================================
// Sample Verification
// =============================================================================

/**
 * Sample and verify project records.
 */
export function sampleProjects(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): SampleVerificationResult {
	const projectsPath = join(stateDir, 'projects.json');
	const mismatches: string[] = [];

	if (!existsSync(projectsPath)) {
		return { entity: 'projects', sampleSize: 0, matches: 0, mismatches };
	}

	const raw = JSON.parse(readFileSync(projectsPath, 'utf-8')) as ProjectsFile;
	const legacyProjects = Object.entries(raw.projects ?? {});
	const sample = legacyProjects.slice(0, sampleSize);

	for (const [id, legacy] of sample) {
		const row = db
			.prepare('SELECT project_id, root_dir FROM projects WHERE project_id = ?')
			.get(id) as { project_id: string; root_dir: string } | undefined;

		if (!row) {
			mismatches.push(`${id}: not found in DB`);
			continue;
		}

		// Compare key fields (rootDir normalization may differ, so compare base name)
		const legacyBase = legacy.rootDir.replace(/\/+$/, '').split('/').pop();
		const dbBase = row.root_dir.replace(/\/+$/, '').split('/').pop();

		if (legacyBase !== dbBase) {
			mismatches.push(`${id}: rootDir mismatch (${legacyBase} vs ${dbBase})`);
		}
	}

	return {
		entity: 'projects',
		sampleSize: sample.length,
		matches: sample.length - mismatches.length,
		mismatches,
	};
}

/**
 * Sample and verify binding records.
 */
export function sampleBindings(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): SampleVerificationResult {
	const bindingsPath = join(stateDir, 'bindings.json');
	const mismatches: string[] = [];

	if (!existsSync(bindingsPath)) {
		return { entity: 'bindings', sampleSize: 0, matches: 0, mismatches };
	}

	const raw = JSON.parse(readFileSync(bindingsPath, 'utf-8')) as BindingsFile;
	const bindings = raw.bindings ?? [];
	const sample = bindings.slice(0, sampleSize);

	for (const legacy of sample) {
		const row = db
			.prepare(
				'SELECT binding_id, gateway_id, project_id, conversation_key FROM bindings WHERE binding_id = ?',
			)
			.get(legacy.bindingId) as
			| { binding_id: string; gateway_id: string; project_id: string; conversation_key: string }
			| undefined;

		if (!row) {
			// May have been skipped due to missing project
			const projectExists = db
				.prepare('SELECT 1 FROM projects WHERE project_id = ?')
				.get(legacy.projectId);
			if (!projectExists) {
				continue; // Expected skip
			}
			mismatches.push(`${legacy.bindingId}: not found in DB`);
			continue;
		}

		if (row.gateway_id !== legacy.gatewayId) {
			mismatches.push(`${legacy.bindingId}: gatewayId mismatch`);
		}
		if (row.project_id !== legacy.projectId) {
			mismatches.push(`${legacy.bindingId}: projectId mismatch`);
		}
	}

	return {
		entity: 'bindings',
		sampleSize: sample.length,
		matches: sample.length - mismatches.length,
		mismatches,
	};
}

/**
 * Sample and verify session records.
 */
export function sampleSessions(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): SampleVerificationResult {
	const sessionsPath = join(stateDir, 'sessions', 'index.json');
	const mismatches: string[] = [];

	if (!existsSync(sessionsPath)) {
		return { entity: 'sessions', sampleSize: 0, matches: 0, mismatches };
	}

	const raw = JSON.parse(readFileSync(sessionsPath, 'utf-8')) as SessionsIndex;
	const sessions = raw.v === 1 && Array.isArray(raw.sessions) ? raw.sessions : [];
	const sample = sessions.slice(0, sampleSize);

	for (const legacy of sample) {
		const row = db
			.prepare(
				'SELECT session_id, project_id, status, backend_kind FROM sessions WHERE session_id = ?',
			)
			.get(legacy.sessionId) as
			| { session_id: string; project_id: string; status: string; backend_kind: string }
			| undefined;

		if (!row) {
			// May have been skipped due to missing project
			const projectExists = db
				.prepare('SELECT 1 FROM projects WHERE project_id = ?')
				.get(legacy.projectId);
			if (!projectExists) {
				continue; // Expected skip
			}
			mismatches.push(`${legacy.sessionId}: not found in DB`);
			continue;
		}

		if (row.project_id !== legacy.projectId) {
			mismatches.push(`${legacy.sessionId}: projectId mismatch`);
		}
		if (row.status !== legacy.status) {
			mismatches.push(`${legacy.sessionId}: status mismatch (${row.status} vs ${legacy.status})`);
		}
		if (row.backend_kind !== legacy.backendKind) {
			mismatches.push(`${legacy.sessionId}: backendKind mismatch`);
		}
	}

	return {
		entity: 'sessions',
		sampleSize: sample.length,
		matches: sample.length - mismatches.length,
		mismatches,
	};
}

// =============================================================================
// Full Verification
// =============================================================================

/**
 * Run full verification of imported data.
 *
 * @param db SQLite database instance
 * @param stateDir Path to CP_STATE_DIR containing legacy files
 * @param sampleSize Number of records to sample for each entity type
 * @returns Full verification report
 */
export function verifyImport(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): VerificationReport {
	const counts: CountVerificationResult[] = [
		countProjects(db, stateDir),
		countBindings(db, stateDir),
		countSessions(db, stateDir),
	];

	const samples: SampleVerificationResult[] = [
		sampleProjects(db, stateDir, sampleSize),
		sampleBindings(db, stateDir, sampleSize),
		sampleSessions(db, stateDir, sampleSize),
	];

	const countsMatch = counts.every((c) => c.match);
	const samplesMatch = samples.every((s) => s.mismatches.length === 0);

	return {
		counts,
		samples,
		allPassed: countsMatch && samplesMatch,
		timestamp: Date.now(),
	};
}

// =============================================================================
// Direct Count Queries (for repositories without loading all data)
// =============================================================================

/**
 * Get count of projects directly from database.
 */
export function getProjectCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM projects').get() as { count: number };
	return row.count;
}

/**
 * Get count of bindings directly from database.
 */
export function getBindingCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM bindings').get() as { count: number };
	return row.count;
}

/**
 * Get count of sessions directly from database.
 */
export function getSessionCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM sessions').get() as { count: number };
	return row.count;
}

/**
 * Get count of bindings for a specific project.
 */
export function getBindingCountForProject(db: SqliteDatabase, projectId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM bindings WHERE project_id = ?')
		.get(projectId) as { count: number };
	return row.count;
}

/**
 * Get count of sessions for a specific project.
 */
export function getSessionCountForProject(db: SqliteDatabase, projectId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM sessions WHERE project_id = ?')
		.get(projectId) as { count: number };
	return row.count;
}

/**
 * Get count of active sessions for a specific project.
 */
export function getActiveSessionCountForProject(db: SqliteDatabase, projectId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM sessions WHERE project_id = ? AND status = ?')
		.get(projectId, 'active') as { count: number };
	return row.count;
}
