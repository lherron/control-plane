/**
 * RecordingsRepositoryDb: SQLite-backed implementation of recordings storage.
 *
 * This replaces the file-based RecordingsRepository for metadata persistence
 * while keeping event storage as file-backed JSONL files.
 *
 * Key behaviors:
 * - Recording metadata stored in SQLite
 * - Events remain file-backed (events.jsonl) for append performance
 * - events_storage='jsonl' and events_path reference the file location
 * - Foreign key to projects with CASCADE delete
 * - Same interface as RecordingsRepository for RecordingsManager compatibility
 */

import { join } from 'node:path';
import type { ProjectId } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type {
	IRecordingsRepository,
	RecordingStatus,
	RecordingSummary,
} from '../../recordings/types.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Row Types
// =============================================================================

interface RecordingRow {
	recording_id: string;
	project_id: string;
	name: string;
	status: string;
	started_at: number;
	stopped_at: number | null;
	event_count: number;
	hook_counts_json: string | null;
	events_storage: string;
	events_root_kind: string | null;
	events_path: string | null;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function recordingRowToSummary(row: RecordingRow): RecordingSummary {
	return {
		recordingId: row.recording_id,
		projectId: row.project_id as ProjectId,
		name: row.name,
		status: row.status as RecordingStatus,
		startedAt: row.started_at,
		stoppedAt: row.stopped_at ?? undefined,
		eventCount: row.event_count,
	};
}

// =============================================================================
// RecordingsRepositoryDb Class
// =============================================================================

export class RecordingsRepositoryDb implements IRecordingsRepository {
	private recordings = new Map<string, RecordingSummary>();

	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
	) {}

	/**
	 * Load recordings from SQLite into memory cache.
	 */
	async load(): Promise<void> {
		const rows = this.db
			.prepare('SELECT * FROM recordings ORDER BY started_at DESC')
			.all() as RecordingRow[];

		for (const row of rows) {
			const summary = recordingRowToSummary(row);
			this.recordings.set(summary.recordingId, summary);
		}
	}

	/**
	 * Base directory for recordings (for file path helpers).
	 */
	private baseDir(): string {
		return join(this.stateDir, 'recordings');
	}

	/**
	 * Directory for a specific recording.
	 */
	recordingDir(recordingId: string): string {
		return join(this.baseDir(), recordingId);
	}

	/**
	 * Path to the meta.json file for a recording.
	 */
	metaPath(recordingId: string): string {
		return join(this.recordingDir(recordingId), 'meta.json');
	}

	/**
	 * Path to the events.jsonl file for a recording.
	 */
	eventsPath(recordingId: string): string {
		return join(this.recordingDir(recordingId), 'events.jsonl');
	}

	/**
	 * List all recordings, sorted by startedAt descending.
	 */
	list(): RecordingSummary[] {
		return [...this.recordings.values()].sort((a, b) => b.startedAt - a.startedAt);
	}

	/**
	 * Get a recording by ID.
	 */
	get(recordingId: string): RecordingSummary | undefined {
		return this.recordings.get(recordingId);
	}

	/**
	 * Get the active recording for a project/space.
	 */
	getActiveForSpace(projectId: ProjectId): RecordingSummary | undefined {
		for (const recording of this.recordings.values()) {
			if (recording.projectId === projectId && recording.status === 'recording') {
				return recording;
			}
		}
		return undefined;
	}

	/**
	 * Insert or update a recording.
	 */
	upsert(summary: RecordingSummary): RecordingSummary {
		// Calculate relative path for events file
		const eventsRelativePath = `${summary.recordingId}/events.jsonl`;

		this.db
			.prepare(
				`
			INSERT OR REPLACE INTO recordings (
				recording_id, project_id, name, status,
				started_at, stopped_at, event_count,
				hook_counts_json, events_storage, events_root_kind, events_path
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				summary.recordingId,
				summary.projectId,
				summary.name,
				summary.status,
				summary.startedAt,
				summary.stoppedAt ?? null,
				summary.eventCount,
				null, // hook_counts_json is only set when stopping via meta.json
				'jsonl',
				'cp_recordings_dir',
				eventsRelativePath,
			);

		this.recordings.set(summary.recordingId, summary);
		return summary;
	}

	/**
	 * Update hook counts for a recording (called when stopping).
	 */
	updateHookCounts(recordingId: string, hookCounts: Record<string, number>): void {
		this.db
			.prepare('UPDATE recordings SET hook_counts_json = ? WHERE recording_id = ?')
			.run(JSON.stringify(hookCounts), recordingId);
	}

	/**
	 * Get recording count (useful for verification).
	 */
	getRecordingCount(): number {
		const row = this.db.prepare('SELECT COUNT(*) as count FROM recordings').get() as {
			count: number;
		};
		return row.count;
	}

	/**
	 * Get recording count for a project (useful for verification).
	 */
	getRecordingCountForProject(projectId: ProjectId): number {
		const row = this.db
			.prepare('SELECT COUNT(*) as count FROM recordings WHERE project_id = ?')
			.get(projectId) as { count: number };
		return row.count;
	}
}
