/**
 * RunHistoryRepositoryDb: SQLite-backed implementation of run history storage.
 *
 * This replaces the file-based RunHistoryRepository for persistence while
 * maintaining the same public interface. Runs are stored in a SQLite table
 * with JSON columns for complex nested structures.
 *
 * Key behaviors:
 * - SQL-based retention pruning via maxRuns option
 * - Foreign key to projects with CASCADE delete
 * - Foreign key to sessions with SET NULL (runs persist even if session deleted)
 * - In-memory cache for fast reads (write-through to DB)
 */

import type {
	ProjectId,
	RunDetail,
	RunId,
	RunStatus,
	RunSummary,
	SessionId,
} from '@lherron/shared';
import type Database from 'better-sqlite3';
import type { IRunHistoryRepository, RunHistoryIndexEntry } from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// Row Types
// =============================================================================

interface RunRow {
	run_id: string;
	project_id: string;
	session_id: string | null;
	status: string;
	created_at: number;
	completed_at: number | null;
	input_content: string;
	input_truncated: number | null;
	input_attachments_json: string | null;
	input_preview: string | null;
	progress_json: string | null;
	tool_history_json: string | null;
	response_content: string | null;
	response_truncated: number | null;
	error_json: string | null;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function runRowToDetail(row: RunRow): RunDetail {
	const detail: RunDetail = {
		runId: row.run_id as RunId,
		projectId: row.project_id as ProjectId,
		status: row.status as RunStatus,
		createdAt: row.created_at,
		input: {
			content: row.input_content,
		},
	};

	if (row.session_id) {
		detail.sessionId = row.session_id as SessionId;
	}
	if (row.completed_at !== null) {
		detail.completedAt = row.completed_at;
	}
	if (row.input_truncated !== null) {
		detail.input.truncated = row.input_truncated === 1;
	}
	if (row.input_attachments_json) {
		detail.input.attachments = JSON.parse(row.input_attachments_json);
	}
	if (row.progress_json) {
		detail.progress = JSON.parse(row.progress_json);
	}
	if (row.tool_history_json) {
		detail.toolHistory = JSON.parse(row.tool_history_json);
	}
	if (row.response_content) {
		detail.response = {
			content: row.response_content,
			truncated: row.response_truncated === 1,
		};
	}
	if (row.error_json) {
		detail.error = JSON.parse(row.error_json);
	}

	return detail;
}

function runRowToSummary(row: RunRow): RunSummary {
	return {
		runId: row.run_id as RunId,
		sessionId: row.session_id ? (row.session_id as SessionId) : undefined,
		status: row.status as RunSummary['status'],
		createdAt: row.created_at,
		completedAt: row.completed_at ?? undefined,
		inputPreview: row.input_preview ?? undefined,
	};
}

// =============================================================================
// Index Entry Conversion
// =============================================================================

function runRowToIndexEntry(row: RunRow): RunHistoryIndexEntry {
	return {
		runId: row.run_id as RunId,
		projectId: row.project_id as ProjectId,
		sessionId: row.session_id ? (row.session_id as SessionId) : undefined,
		status: row.status as RunStatus,
		createdAt: row.created_at,
		completedAt: row.completed_at ?? undefined,
		inputPreview: row.input_preview ?? undefined,
	};
}

// =============================================================================
// RunHistoryRepositoryDb Class
// =============================================================================

export interface RunHistoryOptions {
	maxRuns: number;
}

export class RunHistoryRepositoryDb implements IRunHistoryRepository {
	private runs = new Map<RunId, RunDetail>();

	constructor(
		private readonly db: SqliteDatabase,
		private readonly stateDir: string,
		private readonly options: RunHistoryOptions,
	) {}

	/**
	 * Load runs from SQLite into memory cache.
	 */
	async load(): Promise<void> {
		const rows = this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC').all() as RunRow[];

		for (const row of rows) {
			const detail = runRowToDetail(row);
			this.runs.set(detail.runId, detail);
		}
	}

	getRunDetail(runId: RunId): RunDetail | undefined {
		return this.runs.get(runId);
	}

	listRunSummaries(
		options: {
			projectId?: ProjectId;
			sessionId?: SessionId;
			status?: RunStatus;
			limit?: number;
		} = {},
	): RunSummary[] {
		const { projectId, sessionId, status, limit } = options;

		let query = 'SELECT * FROM runs WHERE 1=1';
		const params: (string | number)[] = [];

		if (projectId) {
			query += ' AND project_id = ?';
			params.push(projectId);
		}
		if (sessionId) {
			query += ' AND session_id = ?';
			params.push(sessionId);
		}
		if (status) {
			query += ' AND status = ?';
			params.push(status);
		}

		query += ' ORDER BY created_at DESC';

		if (limit && limit > 0) {
			query += ' LIMIT ?';
			params.push(limit);
		}

		const rows = this.db.prepare(query).all(...params) as RunRow[];
		return rows.map(runRowToSummary);
	}

	listIndexEntries(
		options: {
			projectId?: ProjectId;
			sessionId?: SessionId;
			status?: RunStatus;
			limit?: number;
		} = {},
	): RunHistoryIndexEntry[] {
		const { projectId, sessionId, status, limit } = options;

		let query = 'SELECT * FROM runs WHERE 1=1';
		const params: (string | number)[] = [];

		if (projectId) {
			query += ' AND project_id = ?';
			params.push(projectId);
		}
		if (sessionId) {
			query += ' AND session_id = ?';
			params.push(sessionId);
		}
		if (status) {
			query += ' AND status = ?';
			params.push(status);
		}

		query += ' ORDER BY created_at DESC';

		if (limit && limit > 0) {
			query += ' LIMIT ?';
			params.push(limit);
		}

		const rows = this.db.prepare(query).all(...params) as RunRow[];
		return rows.map(runRowToIndexEntry);
	}

	saveRunDetail(detail: RunDetail): void {
		if (this.options.maxRuns <= 0) return;

		const preview = detail.input.content.slice(0, 100);

		// Upsert run
		this.db
			.prepare(
				`
			INSERT OR REPLACE INTO runs (
				run_id, project_id, session_id, status,
				created_at, completed_at,
				input_content, input_truncated, input_attachments_json, input_preview,
				progress_json, tool_history_json,
				response_content, response_truncated, error_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				detail.runId,
				detail.projectId,
				detail.sessionId ?? null,
				detail.status,
				detail.createdAt,
				detail.completedAt ?? null,
				detail.input.content,
				detail.input.truncated !== undefined ? (detail.input.truncated ? 1 : 0) : null,
				detail.input.attachments ? JSON.stringify(detail.input.attachments) : null,
				preview,
				detail.progress ? JSON.stringify(detail.progress) : null,
				detail.toolHistory ? JSON.stringify(detail.toolHistory) : null,
				detail.response?.content ?? null,
				detail.response?.truncated !== undefined ? (detail.response.truncated ? 1 : 0) : null,
				detail.error ? JSON.stringify(detail.error) : null,
			);

		// Update in-memory cache
		this.runs.set(detail.runId, detail);

		// Prune if over limit
		this.prune();
	}

	/**
	 * Prune old runs to stay within maxRuns limit.
	 * Uses SQL DELETE for efficiency.
	 */
	private prune(): void {
		if (this.options.maxRuns <= 0) return;

		// Delete runs beyond the limit, keeping the newest ones
		// This uses a subquery to find runs to delete
		const deleteStmt = this.db.prepare(`
			DELETE FROM runs WHERE run_id IN (
				SELECT run_id FROM runs
				ORDER BY created_at DESC
				LIMIT -1 OFFSET ?
			)
		`);

		const result = deleteStmt.run(this.options.maxRuns);

		// If we deleted any, refresh the in-memory cache
		if (result.changes > 0) {
			const rows = this.db.prepare('SELECT * FROM runs ORDER BY created_at DESC').all() as RunRow[];
			this.runs.clear();
			for (const row of rows) {
				const detail = runRowToDetail(row);
				this.runs.set(detail.runId, detail);
			}
		}
	}

	/**
	 * Get count of runs (useful for verification)
	 */
	getRunCount(): number {
		const row = this.db.prepare('SELECT COUNT(*) as count FROM runs').get() as { count: number };
		return row.count;
	}

	/**
	 * Get count of runs for a project (useful for verification)
	 */
	getRunCountForProject(projectId: ProjectId): number {
		const row = this.db
			.prepare('SELECT COUNT(*) as count FROM runs WHERE project_id = ?')
			.get(projectId) as { count: number };
		return row.count;
	}
}
