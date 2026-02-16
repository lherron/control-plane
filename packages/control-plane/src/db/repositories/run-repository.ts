/**
 * RunHistoryRepositoryDb: SQLite-backed implementation of run history storage.
 *
 * Runs are stored in a SQLite table with JSON columns for complex nested
 * structures.
 *
 * Key behaviors:
 * - SQL-based retention pruning via maxRuns option
 * - Foreign key to projects with CASCADE delete
 * - Foreign key to sessions with SET NULL (runs persist even if session deleted)
 * - In-memory cache for fast reads (write-through to DB)
 */

import type { Database } from 'bun:sqlite';
import type {
	HarnessProcessId,
	ProjectId,
	RunDetail,
	RunId,
	RunKind,
	RunStatus,
	RunSummary,
	SessionId,
	WorkItemId,
	WorkItemLockRequest,
	WorkItemRoleName,
	WorkspaceId,
} from '@lherron/shared';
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
	// Work item fields (migration 017)
	work_item_id: string | null;
	kind: string | null;
	role_name: string | null;
	agent_id: string | null;
	parent_run_id: string | null;
	workspace_id: string | null;
	required_locks_json: string | null;
	last_heartbeat_at: number | null;
	// Harness process link (migration 029)
	harness_process_id: string | null;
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

	// Work item fields (migration 017)
	if (row.work_item_id) {
		detail.workItemId = row.work_item_id as WorkItemId;
	}
	if (row.kind) {
		detail.kind = row.kind as RunKind;
	}
	if (row.role_name) {
		detail.roleName = row.role_name as WorkItemRoleName;
	}
	if (row.agent_id) {
		detail.agentId = row.agent_id;
	}
	if (row.parent_run_id) {
		detail.parentRunId = row.parent_run_id as RunId;
	}
	if (row.workspace_id) {
		detail.workspaceId = row.workspace_id as WorkspaceId;
	}
	if (row.required_locks_json) {
		detail.requiredLocks = JSON.parse(row.required_locks_json) as WorkItemLockRequest[];
	}
	if (row.last_heartbeat_at !== null) {
		detail.lastHeartbeatAt = row.last_heartbeat_at;
	}

	// Harness process link (migration 029)
	if (row.harness_process_id) {
		detail.harnessProcessId = row.harness_process_id as HarnessProcessId;
	}

	return detail;
}

function runRowToSummary(row: RunRow): RunSummary {
	return {
		runId: row.run_id as RunId,
		sessionId: row.session_id ? (row.session_id as SessionId) : undefined,
		workItemId: row.work_item_id ? (row.work_item_id as WorkItemId) : undefined,
		kind: row.kind ? (row.kind as RunKind) : undefined,
		roleName: row.role_name ? (row.role_name as WorkItemRoleName) : undefined,
		agentId: row.agent_id ?? undefined,
		parentRunId: row.parent_run_id ? (row.parent_run_id as RunId) : undefined,
		workspaceId: row.workspace_id ? (row.workspace_id as WorkspaceId) : undefined,
		requiredLocks: row.required_locks_json
			? (JSON.parse(row.required_locks_json) as WorkItemLockRequest[])
			: undefined,
		lastHeartbeatAt: row.last_heartbeat_at ?? undefined,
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
		workItemId: row.work_item_id ? (row.work_item_id as WorkItemId) : undefined,
		kind: row.kind ? (row.kind as RunKind) : undefined,
		roleName: row.role_name ? (row.role_name as WorkItemRoleName) : undefined,
		agentId: row.agent_id ?? undefined,
		parentRunId: row.parent_run_id ? (row.parent_run_id as RunId) : undefined,
		workspaceId: row.workspace_id ? (row.workspace_id as WorkspaceId) : undefined,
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
			parentRunId?: RunId;
			status?: RunStatus;
			limit?: number;
		} = {},
	): RunSummary[] {
		const { projectId, sessionId, parentRunId, status, limit } = options;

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
		if (parentRunId) {
			query += ' AND parent_run_id = ?';
			params.push(parentRunId);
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
			parentRunId?: RunId;
			status?: RunStatus;
			limit?: number;
		} = {},
	): RunHistoryIndexEntry[] {
		const { projectId, sessionId, parentRunId, status, limit } = options;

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
		if (parentRunId) {
			query += ' AND parent_run_id = ?';
			params.push(parentRunId);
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

		// Upsert run (includes work-item fields from migration 017, harness process from migration 029)
		this.db
			.prepare(
				`
			INSERT OR REPLACE INTO runs (
				run_id, project_id, session_id, status,
				created_at, completed_at,
				input_content, input_truncated, input_attachments_json, input_preview,
				progress_json, tool_history_json,
				response_content, response_truncated, error_json,
				work_item_id, kind, role_name, agent_id, parent_run_id,
				workspace_id, required_locks_json, last_heartbeat_at,
				harness_process_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
				// Work item fields (migration 017)
				detail.workItemId ?? null,
				detail.kind ?? null,
				detail.roleName ?? null,
				detail.agentId ?? null,
				detail.parentRunId ?? null,
				detail.workspaceId ?? null,
				detail.requiredLocks ? JSON.stringify(detail.requiredLocks) : null,
				detail.lastHeartbeatAt ?? null,
				// Harness process link (migration 029)
				detail.harnessProcessId ?? null,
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
