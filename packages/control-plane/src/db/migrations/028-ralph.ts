import type { Migration } from './index.js';

/**
 * Migration 028: Ralph (agentic spec loop) persistence
 *
 * Adds:
 * - ralph_project_configs: per-project config blob with optimistic concurrency
 * - ralph_runs: coordinator state machine (root_run_id is the durable parentRunId)
 * - ralph_iterations: one row per loop iteration (today: 1 child run)
 */
export const migration028: Migration = {
	version: 28,
	description: 'create ralph tables for spec loop orchestration',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS ralph_project_configs (
				project_id TEXT PRIMARY KEY,
				rev INTEGER NOT NULL DEFAULT 0,
				config_json TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);

			CREATE TABLE IF NOT EXISTS ralph_runs (
				root_run_id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL,
				spec_slug TEXT NOT NULL,
				spec_rev INTEGER NOT NULL,
				mode TEXT NOT NULL,
				status TEXT NOT NULL,
				requested_by TEXT,
				config_snapshot_json TEXT NOT NULL,
				state_json TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				completed_at INTEGER
			);

			CREATE INDEX IF NOT EXISTS ralph_runs_project_created
				ON ralph_runs(project_id, created_at DESC);
			CREATE INDEX IF NOT EXISTS ralph_runs_project_status
				ON ralph_runs(project_id, status);

			-- Enforce at most one active Ralph run per project
			CREATE UNIQUE INDEX IF NOT EXISTS ralph_runs_active_project
				ON ralph_runs(project_id)
				WHERE status IN ('queued','running','pausing','paused','cancelling');

			CREATE TABLE IF NOT EXISTS ralph_iterations (
				iteration_id TEXT PRIMARY KEY,
				root_run_id TEXT NOT NULL,
				iteration_index INTEGER NOT NULL,
				step_kind TEXT NOT NULL,
				run_id TEXT NOT NULL,
				session_id TEXT,
				role_name TEXT,
				agent_id TEXT,
				status TEXT NOT NULL,
				report_json TEXT,
				error_json TEXT,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				completed_at INTEGER,
				UNIQUE(run_id)
			);

			CREATE INDEX IF NOT EXISTS ralph_iterations_root_index
				ON ralph_iterations(root_run_id, iteration_index);
			CREATE INDEX IF NOT EXISTS ralph_iterations_root_created
				ON ralph_iterations(root_run_id, created_at DESC);
		`);
	},
};
