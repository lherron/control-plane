/**
 * CronJobsRepositoryDb: SQLite-backed cron job storage.
 */

import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import type {
	CronDelivery,
	CronJob,
	CronJobState,
	CronPayload,
	CronSchedule,
	CronSessionTarget,
	CronWakeMode,
	ProjectId,
} from '@lherron/shared';
import type {
	CreateCronJobOptions,
	ICronJobsRepository,
	UpdateCronJobOptions,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

interface CronJobRow {
	job_id: string;
	project_id: string;
	name: string;
	enabled: number;
	session_target: string;
	session_id: string | null;
	wake_mode: string;
	delete_after_run: number;
	schedule_json: string;
	payload_json: string;
	delivery_json: string | null;
	created_at: number;
	updated_at: number;
	next_run_at_ms: number | null;
	running_at_ms: number | null;
	last_run_at_ms: number | null;
	last_status: string | null;
	consecutive_errors: number | null;
	schedule_error_count: number | null;
	schedule_error: string | null;
	last_duration_ms: number | null;
	last_error: string | null;
	last_summary: string | null;
	last_run_session_id: string | null;
	last_run_id: string | null;
}

function rowToCronJob(row: CronJobRow): CronJob {
	const state: CronJobState = {};
	if (row.next_run_at_ms !== null) state.nextRunAtMs = row.next_run_at_ms;
	if (row.running_at_ms !== null) state.runningAtMs = row.running_at_ms;
	if (row.last_run_at_ms !== null) state.lastRunAtMs = row.last_run_at_ms;
	if (row.last_status !== null) {
		state.lastStatus = row.last_status as CronJobState['lastStatus'];
	}
	if (row.consecutive_errors !== null) state.consecutiveErrors = row.consecutive_errors;
	if (row.schedule_error_count !== null) state.scheduleErrorCount = row.schedule_error_count;
	if (row.schedule_error !== null) state.scheduleError = row.schedule_error;
	if (row.last_duration_ms !== null) state.lastDurationMs = row.last_duration_ms;
	if (row.last_error !== null) state.lastError = row.last_error;
	if (row.last_summary !== null) state.lastSummary = row.last_summary;
	if (row.last_run_session_id !== null) state.lastRunSessionId = row.last_run_session_id;
	if (row.last_run_id !== null) state.lastRunId = row.last_run_id;

	return {
		jobId: row.job_id,
		projectId: row.project_id as ProjectId,
		name: row.name,
		enabled: row.enabled === 1,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		sessionTarget: row.session_target as CronSessionTarget,
		sessionId: row.session_id ?? undefined,
		wakeMode: row.wake_mode as CronWakeMode,
		deleteAfterRun: row.delete_after_run === 1 || undefined,
		schedule: JSON.parse(row.schedule_json) as CronSchedule,
		payload: JSON.parse(row.payload_json) as CronPayload,
		delivery: row.delivery_json ? (JSON.parse(row.delivery_json) as CronDelivery) : undefined,
		state,
	};
}

export class CronJobsRepositoryDb implements ICronJobsRepository {
	constructor(private readonly db: SqliteDatabase) {}

	getJob(jobId: string): CronJob | null {
		const row = this.db.prepare('SELECT * FROM cron_jobs WHERE job_id = ?').get(jobId) as
			| CronJobRow
			| undefined;
		return row ? rowToCronJob(row) : null;
	}

	listJobs(options?: {
		projectId?: ProjectId;
		enabled?: boolean;
		sessionTarget?: CronSessionTarget;
		limit?: number;
	}): CronJob[] {
		const conditions: string[] = [];
		const params: Array<string | number> = [];

		if (options?.projectId) {
			conditions.push('project_id = ?');
			params.push(options.projectId);
		}
		if (typeof options?.enabled === 'boolean') {
			conditions.push('enabled = ?');
			params.push(options.enabled ? 1 : 0);
		}
		if (options?.sessionTarget) {
			conditions.push('session_target = ?');
			params.push(options.sessionTarget);
		}

		let sql = 'SELECT * FROM cron_jobs';
		if (conditions.length > 0) {
			sql += ` WHERE ${conditions.join(' AND ')}`;
		}
		sql += ' ORDER BY created_at ASC';
		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as CronJobRow[];
		return rows.map(rowToCronJob);
	}

	createJob(options: CreateCronJobOptions): CronJob {
		const now = options.createdAt ?? Date.now();
		const state = options.state ?? {};
		const job: CronJob = {
			jobId: options.jobId ?? randomUUID(),
			projectId: options.projectId,
			name: options.name,
			enabled: options.enabled ?? true,
			createdAt: now,
			updatedAt: options.updatedAt ?? now,
			sessionTarget: options.sessionTarget,
			sessionId: options.sessionId,
			wakeMode: options.wakeMode ?? 'next-heartbeat',
			deleteAfterRun: options.deleteAfterRun,
			schedule: options.schedule,
			payload: options.payload,
			delivery: options.delivery,
			state,
		};

		this.db
			.prepare(
				`
				INSERT INTO cron_jobs (
					job_id, project_id, name, enabled, session_target, session_id, wake_mode,
					delete_after_run, schedule_json, payload_json, delivery_json, created_at, updated_at,
					next_run_at_ms, running_at_ms, last_run_at_ms, last_status, consecutive_errors,
					schedule_error_count, schedule_error, last_duration_ms, last_error, last_summary,
					last_run_session_id, last_run_id
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`,
			)
			.run(
				job.jobId,
				job.projectId,
				job.name,
				job.enabled ? 1 : 0,
				job.sessionTarget,
				job.sessionId ?? null,
				job.wakeMode,
				job.deleteAfterRun ? 1 : 0,
				JSON.stringify(job.schedule),
				JSON.stringify(job.payload),
				job.delivery ? JSON.stringify(job.delivery) : null,
				job.createdAt,
				job.updatedAt,
				job.state.nextRunAtMs ?? null,
				job.state.runningAtMs ?? null,
				job.state.lastRunAtMs ?? null,
				job.state.lastStatus ?? null,
				job.state.consecutiveErrors ?? null,
				job.state.scheduleErrorCount ?? null,
				job.state.scheduleError ?? null,
				job.state.lastDurationMs ?? null,
				job.state.lastError ?? null,
				job.state.lastSummary ?? null,
				job.state.lastRunSessionId ?? null,
				job.state.lastRunId ?? null,
			);

		return job;
	}

	updateJob(jobId: string, patch: UpdateCronJobOptions): CronJob {
		const existing = this.getJob(jobId);
		if (!existing) {
			throw new Error(`Cron job not found: ${jobId}`);
		}

		const mergedState: CronJobState = patch.state
			? { ...existing.state, ...patch.state }
			: existing.state;

		const merged: CronJob = {
			...existing,
			...(patch.name !== undefined ? { name: patch.name } : {}),
			...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
			...(patch.sessionTarget !== undefined ? { sessionTarget: patch.sessionTarget } : {}),
			...(patch.wakeMode !== undefined ? { wakeMode: patch.wakeMode } : {}),
			...(patch.deleteAfterRun !== undefined ? { deleteAfterRun: patch.deleteAfterRun } : {}),
			...(patch.schedule !== undefined ? { schedule: patch.schedule } : {}),
			...(patch.payload !== undefined ? { payload: patch.payload } : {}),
			...(patch.sessionId !== undefined
				? { sessionId: patch.sessionId === null ? undefined : patch.sessionId }
				: {}),
			...(patch.delivery !== undefined
				? { delivery: patch.delivery === null ? undefined : patch.delivery }
				: {}),
			state: mergedState,
			updatedAt: patch.updatedAt ?? Date.now(),
		};

		this.db
			.prepare(
				`
				UPDATE cron_jobs
				SET
					project_id = ?,
					name = ?,
					enabled = ?,
					session_target = ?,
					session_id = ?,
					wake_mode = ?,
					delete_after_run = ?,
					schedule_json = ?,
					payload_json = ?,
					delivery_json = ?,
					updated_at = ?,
					next_run_at_ms = ?,
					running_at_ms = ?,
					last_run_at_ms = ?,
					last_status = ?,
					consecutive_errors = ?,
					schedule_error_count = ?,
					schedule_error = ?,
					last_duration_ms = ?,
					last_error = ?,
					last_summary = ?,
					last_run_session_id = ?,
					last_run_id = ?
				WHERE job_id = ?
			`,
			)
			.run(
				merged.projectId,
				merged.name,
				merged.enabled ? 1 : 0,
				merged.sessionTarget,
				merged.sessionId ?? null,
				merged.wakeMode,
				merged.deleteAfterRun ? 1 : 0,
				JSON.stringify(merged.schedule),
				JSON.stringify(merged.payload),
				merged.delivery ? JSON.stringify(merged.delivery) : null,
				merged.updatedAt,
				merged.state.nextRunAtMs ?? null,
				merged.state.runningAtMs ?? null,
				merged.state.lastRunAtMs ?? null,
				merged.state.lastStatus ?? null,
				merged.state.consecutiveErrors ?? null,
				merged.state.scheduleErrorCount ?? null,
				merged.state.scheduleError ?? null,
				merged.state.lastDurationMs ?? null,
				merged.state.lastError ?? null,
				merged.state.lastSummary ?? null,
				merged.state.lastRunSessionId ?? null,
				merged.state.lastRunId ?? null,
				jobId,
			);

		return merged;
	}

	deleteJob(jobId: string): boolean {
		const result = this.db.prepare('DELETE FROM cron_jobs WHERE job_id = ?').run(jobId);
		return result.changes > 0;
	}

	listDueJobs(nowMs: number, options?: { projectId?: ProjectId; limit?: number }): CronJob[] {
		const params: Array<string | number> = [nowMs];
		let sql = `
			SELECT * FROM cron_jobs
			WHERE enabled = 1
			  AND next_run_at_ms IS NOT NULL
			  AND next_run_at_ms <= ?
			  AND running_at_ms IS NULL
		`;

		if (options?.projectId) {
			sql += ' AND project_id = ?';
			params.push(options.projectId);
		}

		sql += ' ORDER BY next_run_at_ms ASC, created_at ASC';
		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as CronJobRow[];
		return rows.map(rowToCronJob);
	}

	tryAcquireRunLease(jobId: string, runningAtMs = Date.now()): boolean {
		const result = this.db
			.prepare(
				`
				UPDATE cron_jobs
				SET running_at_ms = ?, updated_at = ?
				WHERE job_id = ? AND running_at_ms IS NULL
			`,
			)
			.run(runningAtMs, runningAtMs, jobId);
		return result.changes > 0;
	}

	clearRunLease(jobId: string): boolean {
		const now = Date.now();
		const result = this.db
			.prepare(
				`
				UPDATE cron_jobs
				SET running_at_ms = NULL, updated_at = ?
				WHERE job_id = ?
			`,
			)
			.run(now, jobId);
		return result.changes > 0;
	}
}
