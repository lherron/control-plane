import type { Migration } from './index.js';

/**
 * Migration 034: add cron scheduling + heartbeat persistence tables
 */
export const migration034: Migration = {
	version: 34,
	description: 'add cron jobs, system events, and heartbeat config tables',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS cron_jobs (
				job_id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL,
				name TEXT NOT NULL,
				enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
				session_target TEXT NOT NULL CHECK (session_target IN ('main', 'isolated')),
				session_id TEXT,
				wake_mode TEXT NOT NULL CHECK (wake_mode IN ('now', 'next-heartbeat')),
				delete_after_run INTEGER NOT NULL DEFAULT 0 CHECK (delete_after_run IN (0, 1)),
				schedule_json TEXT NOT NULL,
				payload_json TEXT NOT NULL,
				delivery_json TEXT,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,

				next_run_at_ms INTEGER,
				running_at_ms INTEGER,
				last_run_at_ms INTEGER,
				last_status TEXT,
				consecutive_errors INTEGER,
				schedule_error_count INTEGER,
				schedule_error TEXT,
				last_duration_ms INTEGER,
				last_error TEXT,
				last_summary TEXT,
				last_run_session_id TEXT,
				last_run_id TEXT
			);

			CREATE INDEX IF NOT EXISTS cron_jobs_enabled_next
				ON cron_jobs(enabled, next_run_at_ms);
			CREATE INDEX IF NOT EXISTS cron_jobs_project_enabled_next
				ON cron_jobs(project_id, enabled, next_run_at_ms);
			CREATE INDEX IF NOT EXISTS cron_jobs_running
				ON cron_jobs(running_at_ms);

			CREATE TABLE IF NOT EXISTS system_events (
				id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL,
				session_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				context_key TEXT,
				text TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				claimed_by TEXT,
				claimed_at INTEGER
			);

			CREATE INDEX IF NOT EXISTS system_events_scope_created
				ON system_events(project_id, session_id, created_at);
			CREATE INDEX IF NOT EXISTS system_events_scope_claimed
				ON system_events(project_id, session_id, claimed_by, created_at);
			CREATE INDEX IF NOT EXISTS system_events_context
				ON system_events(context_key);

			CREATE TABLE IF NOT EXISTS heartbeat_config (
				project_id TEXT PRIMARY KEY,
				enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
				session_id TEXT,
				every TEXT,
				prompt TEXT,
				ack_max_chars INTEGER,
				active_hours_json TEXT,
				target_json TEXT,
				model TEXT,
				harness TEXT,
				updated_at INTEGER NOT NULL
			);
		`);
	},
};
