import type { Migration } from './index.js';

/**
 * Migration 010: Create wrkq index cache tables
 *
 * These tables provide a normalized, queryable cache of wrkq task data
 * across all projects. The cache is derived/rebuildable from the authoritative
 * per-project wrkq databases.
 *
 * Key design decisions:
 * - wrkq_index_projects tracks sync state per project
 * - wrkq_index_tasks stores flattened task data for cross-project queries
 * - wrkq_index_containers stores container hierarchy for tree navigation
 * - All tables CASCADE delete from projects table
 * - Designed for fast aggregation queries; safe to truncate and rebuild
 */
export const migration010: Migration = {
	version: 10,
	description: 'create wrkq index cache tables',
	up(db) {
		db.exec(`
			-- Project-level sync tracking
			CREATE TABLE IF NOT EXISTS wrkq_index_projects (
				project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE CASCADE,
				project_name TEXT NOT NULL,
				last_event_id INTEGER NOT NULL DEFAULT 0,
				last_event_at_ms INTEGER,
				last_event_at_iso TEXT,
				last_sync_at_ms INTEGER,
				last_sync_at_iso TEXT
			);

			-- Normalized task index for cross-project queries
			CREATE TABLE IF NOT EXISTS wrkq_index_tasks (
				project_id TEXT NOT NULL REFERENCES wrkq_index_projects(project_id) ON DELETE CASCADE,
				task_uuid TEXT NOT NULL,
				task_id TEXT NOT NULL,
				slug TEXT NOT NULL,
				title TEXT NOT NULL,
				state TEXT NOT NULL,
				priority INTEGER NOT NULL,
				kind TEXT NOT NULL,
				parent_task_uuid TEXT,
				assignee_json TEXT,
				due_at_ms INTEGER,
				due_at_iso TEXT,
				labels_json TEXT,
				meta_json TEXT,
				updated_at_ms INTEGER NOT NULL,
				updated_at_iso TEXT,
				etag INTEGER NOT NULL,
				requested_by_project_id TEXT,
				assigned_project_id TEXT,
				acknowledged_at_ms INTEGER,
				acknowledged_at_iso TEXT,
				resolution TEXT,
				cp_project_id TEXT,
				cp_run_id TEXT,
				cp_session_id TEXT,
				sdk_session_id TEXT,
				run_status TEXT,
				blocked_by_json TEXT,
				project_ref_json TEXT,
				project_id_ref TEXT,
				project_name_ref TEXT,
				global_task_id TEXT NOT NULL,
				path TEXT NOT NULL,
				PRIMARY KEY (project_id, task_uuid)
			);

			CREATE INDEX IF NOT EXISTS wrkq_tasks_by_state ON wrkq_index_tasks(project_id, state);
			CREATE INDEX IF NOT EXISTS wrkq_tasks_by_updated ON wrkq_index_tasks(updated_at_ms);
			CREATE INDEX IF NOT EXISTS wrkq_tasks_by_priority ON wrkq_index_tasks(project_id, priority);

			-- Container hierarchy for tree navigation
			CREATE TABLE IF NOT EXISTS wrkq_index_containers (
				project_id TEXT NOT NULL REFERENCES wrkq_index_projects(project_id) ON DELETE CASCADE,
				container_uuid TEXT NOT NULL,
				id TEXT NOT NULL,
				slug TEXT NOT NULL,
				title TEXT NOT NULL,
				path TEXT NOT NULL,
				parent_uuid TEXT,
				kind TEXT NOT NULL,
				sort_index INTEGER NOT NULL,
				section_uuid TEXT,
				etag INTEGER NOT NULL,
				open_task_count INTEGER NOT NULL,
				total_task_count INTEGER NOT NULL,
				PRIMARY KEY (project_id, container_uuid)
			);

			CREATE INDEX IF NOT EXISTS wrkq_containers_by_parent ON wrkq_index_containers(project_id, parent_uuid);
		`);
	},
};
