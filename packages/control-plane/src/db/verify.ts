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

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type {
	Binding,
	ProjectConfig,
	RunDetail,
	SessionRecord,
	SessionsIndex,
} from '@lherron/shared';
import type Database from 'better-sqlite3';
import type { RecordingIndexFileV1, RecordingSummary } from '../recordings/types.js';
import type { RunHistoryIndexEntry } from '../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Legacy File Types
// =============================================================================

type ProjectsFile = { projects: Record<string, ProjectConfig> };
type BindingsFile = { bindings: Binding[] };
type RunHistoryIndexFile = { v: 1; runs: RunHistoryIndexEntry[] };

// =============================================================================
// Verification Result Types
// =============================================================================

export type VerifiableEntity =
	| 'projects'
	| 'bindings'
	| 'sessions'
	| 'runs'
	| 'recordings'
	| 'wrkqActors'
	| 'media';

export interface CountVerificationResult {
	entity: VerifiableEntity;
	legacyCount: number;
	dbCount: number;
	match: boolean;
	skipped: number; // Records skipped during import (e.g., orphaned bindings)
}

export interface SampleVerificationResult {
	entity: VerifiableEntity;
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
// Run Verification (Task 3.8)
// =============================================================================

/**
 * Count runs in legacy files vs database.
 * Runs are stored as individual JSON files in runs/<runId>.json with an index at runs/index.json.
 * Note: Some runs may be skipped if their project doesn't exist.
 */
export function countRuns(db: SqliteDatabase, stateDir: string): CountVerificationResult {
	const runsDir = join(stateDir, 'runs');
	const indexPath = join(runsDir, 'index.json');
	let legacyCount = 0;
	let skipped = 0;

	if (existsSync(indexPath)) {
		const raw = JSON.parse(readFileSync(indexPath, 'utf-8')) as RunHistoryIndexFile;
		const runs = raw.v === 1 && Array.isArray(raw.runs) ? raw.runs : [];
		legacyCount = runs.length;

		// Count how many have valid projects
		const projectsPath = join(stateDir, 'projects.json');
		if (existsSync(projectsPath)) {
			const projectsRaw = JSON.parse(readFileSync(projectsPath, 'utf-8')) as ProjectsFile;
			const projectIds = new Set(Object.keys(projectsRaw.projects ?? {}));
			skipped = runs.filter((r) => !projectIds.has(r.projectId)).length;
		}
	}

	const row = db.prepare('SELECT COUNT(*) as count FROM runs').get() as { count: number };
	const dbCount = row.count;

	return {
		entity: 'runs',
		legacyCount,
		dbCount,
		match: legacyCount - skipped === dbCount,
		skipped,
	};
}

/**
 * Sample and verify run records.
 * Reads individual run JSON files to compare with database records.
 */
export function sampleRuns(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): SampleVerificationResult {
	const runsDir = join(stateDir, 'runs');
	const indexPath = join(runsDir, 'index.json');
	const mismatches: string[] = [];

	if (!existsSync(indexPath)) {
		return { entity: 'runs', sampleSize: 0, matches: 0, mismatches };
	}

	const raw = JSON.parse(readFileSync(indexPath, 'utf-8')) as RunHistoryIndexFile;
	const runs = raw.v === 1 && Array.isArray(raw.runs) ? raw.runs : [];
	const sample = runs.slice(0, sampleSize);

	for (const entry of sample) {
		// Read individual run file for full details
		const runPath = join(runsDir, `${entry.runId}.json`);
		if (!existsSync(runPath)) {
			// Run file might be pruned but index not updated - skip
			continue;
		}

		const legacy = JSON.parse(readFileSync(runPath, 'utf-8')) as RunDetail;

		const row = db
			.prepare(
				'SELECT run_id, project_id, session_id, status, created_at FROM runs WHERE run_id = ?',
			)
			.get(entry.runId) as
			| {
					run_id: string;
					project_id: string;
					session_id: string | null;
					status: string;
					created_at: number;
			  }
			| undefined;

		if (!row) {
			// May have been skipped due to missing project
			const projectExists = db
				.prepare('SELECT 1 FROM projects WHERE project_id = ?')
				.get(legacy.projectId);
			if (!projectExists) {
				continue; // Expected skip
			}
			mismatches.push(`${legacy.runId}: not found in DB`);
			continue;
		}

		if (row.project_id !== legacy.projectId) {
			mismatches.push(`${legacy.runId}: projectId mismatch`);
		}
		if (row.status !== legacy.status) {
			mismatches.push(`${legacy.runId}: status mismatch (${row.status} vs ${legacy.status})`);
		}
		if (legacy.sessionId && row.session_id !== legacy.sessionId) {
			// Session may have been deleted (SET NULL behavior)
			const sessionExists = db
				.prepare('SELECT 1 FROM sessions WHERE session_id = ?')
				.get(legacy.sessionId);
			if (sessionExists) {
				mismatches.push(`${legacy.runId}: sessionId mismatch`);
			}
		}
	}

	return {
		entity: 'runs',
		sampleSize: sample.length,
		matches: sample.length - mismatches.length,
		mismatches,
	};
}

// =============================================================================
// Recording Verification
// =============================================================================

/**
 * Count recordings in legacy files vs database.
 * Recordings have metadata in recordings/index.json.
 * Note: Some recordings may be skipped if their project doesn't exist.
 */
export function countRecordings(db: SqliteDatabase, stateDir: string): CountVerificationResult {
	const recordingsDir = join(stateDir, 'recordings');
	const indexPath = join(recordingsDir, 'index.json');
	let legacyCount = 0;
	let skipped = 0;

	if (existsSync(indexPath)) {
		const raw = JSON.parse(readFileSync(indexPath, 'utf-8')) as RecordingIndexFileV1;
		const recordings = raw.v === 1 && Array.isArray(raw.recordings) ? raw.recordings : [];
		legacyCount = recordings.length;

		// Count how many have valid projects
		const projectsPath = join(stateDir, 'projects.json');
		if (existsSync(projectsPath)) {
			const projectsRaw = JSON.parse(readFileSync(projectsPath, 'utf-8')) as ProjectsFile;
			const projectIds = new Set(Object.keys(projectsRaw.projects ?? {}));
			skipped = recordings.filter((r) => !projectIds.has(r.projectId)).length;
		}
	}

	const row = db.prepare('SELECT COUNT(*) as count FROM recordings').get() as { count: number };
	const dbCount = row.count;

	return {
		entity: 'recordings',
		legacyCount,
		dbCount,
		match: legacyCount - skipped === dbCount,
		skipped,
	};
}

/**
 * Sample and verify recording records.
 */
export function sampleRecordings(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): SampleVerificationResult {
	const recordingsDir = join(stateDir, 'recordings');
	const indexPath = join(recordingsDir, 'index.json');
	const mismatches: string[] = [];

	if (!existsSync(indexPath)) {
		return { entity: 'recordings', sampleSize: 0, matches: 0, mismatches };
	}

	const raw = JSON.parse(readFileSync(indexPath, 'utf-8')) as RecordingIndexFileV1;
	const recordings = raw.v === 1 && Array.isArray(raw.recordings) ? raw.recordings : [];
	const sample = recordings.slice(0, sampleSize);

	for (const legacy of sample) {
		const row = db
			.prepare(
				'SELECT recording_id, project_id, status, started_at, event_count FROM recordings WHERE recording_id = ?',
			)
			.get(legacy.recordingId) as
			| {
					recording_id: string;
					project_id: string;
					status: string;
					started_at: number;
					event_count: number;
			  }
			| undefined;

		if (!row) {
			// May have been skipped due to missing project
			const projectExists = db
				.prepare('SELECT 1 FROM projects WHERE project_id = ?')
				.get(legacy.projectId);
			if (!projectExists) {
				continue; // Expected skip
			}
			mismatches.push(`${legacy.recordingId}: not found in DB`);
			continue;
		}

		if (row.project_id !== legacy.projectId) {
			mismatches.push(`${legacy.recordingId}: projectId mismatch`);
		}
		if (row.status !== legacy.status) {
			mismatches.push(`${legacy.recordingId}: status mismatch (${row.status} vs ${legacy.status})`);
		}
	}

	return {
		entity: 'recordings',
		sampleSize: sample.length,
		matches: sample.length - mismatches.length,
		mismatches,
	};
}

// =============================================================================
// Wrkq Actors Verification (Task 4.6)
// =============================================================================

/**
 * Legacy wrkq actors file format.
 */
interface WrkqActorsFile {
	v: number;
	actors: Array<{
		actor_id: string;
		slug: string;
		display_name?: string;
		role: string;
		meta?: Record<string, unknown>;
		created_at: string;
		updated_at: string;
	}>;
}

/**
 * Count wrkq actors in legacy file vs database.
 */
export function countWrkqActors(db: SqliteDatabase, stateDir: string): CountVerificationResult {
	const actorsPath = join(stateDir, 'wrkq-actors.json');
	let legacyCount = 0;

	if (existsSync(actorsPath)) {
		try {
			const raw = JSON.parse(readFileSync(actorsPath, 'utf-8')) as WrkqActorsFile;
			if (raw.v === 1 && Array.isArray(raw.actors)) {
				legacyCount = raw.actors.length;
			}
		} catch {
			// File may be malformed - treat as 0
		}
	}

	const row = db.prepare('SELECT COUNT(*) as count FROM wrkq_actors').get() as { count: number };
	const dbCount = row.count;

	return {
		entity: 'wrkqActors',
		legacyCount,
		dbCount,
		match: legacyCount === dbCount,
		skipped: 0,
	};
}

/**
 * Sample and verify wrkq actor records.
 */
export function sampleWrkqActors(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): SampleVerificationResult {
	const actorsPath = join(stateDir, 'wrkq-actors.json');
	const mismatches: string[] = [];

	if (!existsSync(actorsPath)) {
		return { entity: 'wrkqActors', sampleSize: 0, matches: 0, mismatches };
	}

	let raw: WrkqActorsFile;
	try {
		raw = JSON.parse(readFileSync(actorsPath, 'utf-8')) as WrkqActorsFile;
	} catch {
		return { entity: 'wrkqActors', sampleSize: 0, matches: 0, mismatches };
	}

	if (raw.v !== 1 || !Array.isArray(raw.actors)) {
		return { entity: 'wrkqActors', sampleSize: 0, matches: 0, mismatches };
	}

	const sample = raw.actors.slice(0, sampleSize);

	for (const legacy of sample) {
		const row = db
			.prepare('SELECT actor_id, slug, role FROM wrkq_actors WHERE actor_id = ?')
			.get(legacy.actor_id) as { actor_id: string; slug: string; role: string } | undefined;

		if (!row) {
			mismatches.push(`${legacy.actor_id}: not found in DB`);
			continue;
		}

		if (row.slug !== legacy.slug) {
			mismatches.push(`${legacy.actor_id}: slug mismatch (${row.slug} vs ${legacy.slug})`);
		}
		if (row.role !== legacy.role) {
			mismatches.push(`${legacy.actor_id}: role mismatch (${row.role} vs ${legacy.role})`);
		}
	}

	return {
		entity: 'wrkqActors',
		sampleSize: sample.length,
		matches: sample.length - mismatches.length,
		mismatches,
	};
}

// =============================================================================
// Media Verification (Task 6.8)
// =============================================================================

/**
 * Legacy media metadata file format.
 */
interface MediaMetaFile {
	id: string;
	filename?: string;
	mimeType?: string;
	size: number;
	createdAt: number;
}

/**
 * Count media items in legacy files vs database.
 * Media is stored as {mediaId}.json + {mediaId}.bin pairs in the media/ directory.
 */
export function countMedia(db: SqliteDatabase, stateDir: string): CountVerificationResult {
	const mediaDir = join(stateDir, 'media');
	let legacyCount = 0;
	let skipped = 0;

	if (existsSync(mediaDir)) {
		const metaFiles = readdirSync(mediaDir).filter((f) => f.endsWith('.json'));
		legacyCount = metaFiles.length;

		// Count how many have corresponding .bin files
		for (const metaFile of metaFiles) {
			const mediaId = metaFile.replace('.json', '');
			const dataPath = join(mediaDir, `${mediaId}.bin`);
			if (!existsSync(dataPath)) {
				skipped++;
			}
		}
	}

	const row = db.prepare('SELECT COUNT(*) as count FROM media').get() as { count: number };
	const dbCount = row.count;

	// Legacy count minus skipped (missing .bin files) should match DB count
	return {
		entity: 'media',
		legacyCount,
		dbCount,
		match: legacyCount - skipped === dbCount,
		skipped,
	};
}

/**
 * Sample and verify media records.
 * Compares media metadata from JSON files with database records.
 */
export function sampleMedia(
	db: SqliteDatabase,
	stateDir: string,
	sampleSize = 5,
): SampleVerificationResult {
	const mediaDir = join(stateDir, 'media');
	const mismatches: string[] = [];

	if (!existsSync(mediaDir)) {
		return { entity: 'media', sampleSize: 0, matches: 0, mismatches };
	}

	const metaFiles = readdirSync(mediaDir).filter((f) => f.endsWith('.json'));
	const sample = metaFiles.slice(0, sampleSize);

	for (const metaFile of sample) {
		try {
			const mediaId = metaFile.replace('.json', '');
			const metaPath = join(mediaDir, metaFile);
			const dataPath = join(mediaDir, `${mediaId}.bin`);

			// Skip if data file doesn't exist (these are skipped during import)
			if (!existsSync(dataPath)) {
				continue;
			}

			const legacy = JSON.parse(readFileSync(metaPath, 'utf-8')) as MediaMetaFile;

			const row = db
				.prepare(
					'SELECT media_id, filename, mime_type, size_bytes, created_at, storage_kind, relative_path FROM media WHERE media_id = ?',
				)
				.get(legacy.id) as
				| {
						media_id: string;
						filename: string | null;
						mime_type: string | null;
						size_bytes: number;
						created_at: number;
						storage_kind: string;
						relative_path: string;
				  }
				| undefined;

			if (!row) {
				mismatches.push(`${legacy.id}: not found in DB`);
				continue;
			}

			// Compare key fields
			if ((legacy.filename ?? null) !== row.filename) {
				mismatches.push(`${legacy.id}: filename mismatch (${legacy.filename} vs ${row.filename})`);
			}
			if ((legacy.mimeType ?? null) !== row.mime_type) {
				mismatches.push(`${legacy.id}: mimeType mismatch (${legacy.mimeType} vs ${row.mime_type})`);
			}
			if (legacy.size !== row.size_bytes) {
				mismatches.push(`${legacy.id}: size mismatch (${legacy.size} vs ${row.size_bytes})`);
			}
			if (row.storage_kind !== 'file') {
				mismatches.push(`${legacy.id}: storage_kind should be 'file' but is '${row.storage_kind}'`);
			}
			if (row.relative_path !== `${legacy.id}.bin`) {
				mismatches.push(
					`${legacy.id}: relative_path should be '${legacy.id}.bin' but is '${row.relative_path}'`,
				);
			}
		} catch (err) {
			const mediaId = metaFile.replace('.json', '');
			mismatches.push(
				`${mediaId}: parse error - ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		entity: 'media',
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
		countRuns(db, stateDir),
		countRecordings(db, stateDir),
		countWrkqActors(db, stateDir),
		countMedia(db, stateDir),
	];

	const samples: SampleVerificationResult[] = [
		sampleProjects(db, stateDir, sampleSize),
		sampleBindings(db, stateDir, sampleSize),
		sampleSessions(db, stateDir, sampleSize),
		sampleRuns(db, stateDir, sampleSize),
		sampleRecordings(db, stateDir, sampleSize),
		sampleWrkqActors(db, stateDir, sampleSize),
		sampleMedia(db, stateDir, sampleSize),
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

/**
 * Get count of runs directly from database.
 */
export function getRunCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM runs').get() as { count: number };
	return row.count;
}

/**
 * Get count of runs for a specific project.
 */
export function getRunCountForProject(db: SqliteDatabase, projectId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM runs WHERE project_id = ?')
		.get(projectId) as { count: number };
	return row.count;
}

/**
 * Get count of runs for a specific session.
 */
export function getRunCountForSession(db: SqliteDatabase, sessionId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM runs WHERE session_id = ?')
		.get(sessionId) as { count: number };
	return row.count;
}

/**
 * Get count of recordings directly from database.
 */
export function getRecordingCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM recordings').get() as { count: number };
	return row.count;
}

/**
 * Get count of recordings for a specific project.
 */
export function getRecordingCountForProject(db: SqliteDatabase, projectId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM recordings WHERE project_id = ?')
		.get(projectId) as { count: number };
	return row.count;
}

/**
 * Get count of wrkq actors directly from database.
 */
export function getWrkqActorCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM wrkq_actors').get() as { count: number };
	return row.count;
}

/**
 * Get count of media items directly from database.
 */
export function getMediaCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM media').get() as { count: number };
	return row.count;
}

/**
 * Get count of media items for a specific project.
 */
export function getMediaCountForProject(db: SqliteDatabase, projectId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM media WHERE project_id = ?')
		.get(projectId) as { count: number };
	return row.count;
}

/**
 * Get count of media items for a specific run.
 */
export function getMediaCountForRun(db: SqliteDatabase, runId: string): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM media WHERE run_id = ?').get(runId) as {
		count: number;
	};
	return row.count;
}

/**
 * Get count of session outputs directly from database.
 */
export function getSessionOutputCount(db: SqliteDatabase): number {
	const row = db.prepare('SELECT COUNT(*) as count FROM session_outputs').get() as {
		count: number;
	};
	return row.count;
}

/**
 * Get count of session outputs for a specific session.
 */
export function getSessionOutputCountForSession(db: SqliteDatabase, sessionId: string): number {
	const row = db
		.prepare('SELECT COUNT(*) as count FROM session_outputs WHERE session_id = ?')
		.get(sessionId) as { count: number };
	return row.count;
}
