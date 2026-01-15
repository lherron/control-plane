import type { Migration } from './index.js';

/**
 * Migration 016: Create work items tables for multi-agent coordination
 *
 * WorkItem is the coordination hub for WRKQ task execution:
 * - Binds a WRKQ task to control-plane for multi-agent orchestration
 * - Supports multiple concurrent runs (agents) per task
 * - Provides locks for resource coordination (repo_write, wrkq_task_write)
 * - Tracks coordination events (blackboard) for agent communication
 *
 * Key design decisions:
 * - work_items references projects (FK with CASCADE)
 * - work_item_roles enables per-work-item role customization
 * - work_item_locks supports shared/exclusive modes with TTL
 * - work_item_events is append-only for coordination history
 * - run_outputs indexes artifacts per run for observability
 */
export const migration016: Migration = {
	version: 16,
	description: 'create work items tables for multi-agent coordination',
	up(db) {
		// =================================================================
		// work_items: coordination hub for WRKQ task execution
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS work_items (
				work_item_id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,

				-- Binding to WRKQ task
				source_kind TEXT NOT NULL CHECK (source_kind IN ('wrkq')),
				source_ref_json TEXT NOT NULL,

				-- Cached WRKQ task state for display (denormalized)
				task_state_cache TEXT,
				task_etag_cache INTEGER,
				task_updated_at_ms_cache INTEGER,

				-- Coordination policy and blackboard
				policy_json TEXT NOT NULL,
				blackboard_json TEXT,

				-- Current coordinator run (optional)
				coordinator_run_id TEXT,

				-- Timestamps
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				last_activity_at INTEGER,
				archived_at INTEGER
			);

			CREATE INDEX IF NOT EXISTS work_items_project_id ON work_items(project_id);
			CREATE INDEX IF NOT EXISTS work_items_last_activity ON work_items(last_activity_at DESC);
			CREATE INDEX IF NOT EXISTS work_items_source_ref ON work_items(source_kind, source_ref_json);
		`);

		// =================================================================
		// work_item_roles: per-work-item role bindings
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS work_item_roles (
				work_item_id TEXT NOT NULL REFERENCES work_items(work_item_id) ON DELETE CASCADE,
				role_name TEXT NOT NULL,
				enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
				max_parallel INTEGER,
				role_overrides_json TEXT,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				PRIMARY KEY (work_item_id, role_name)
			);
		`);

		// =================================================================
		// work_item_locks: resource coordination with TTL
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS work_item_locks (
				lock_id TEXT PRIMARY KEY,
				work_item_id TEXT NOT NULL REFERENCES work_items(work_item_id) ON DELETE CASCADE,

				-- Lock specification
				resource TEXT NOT NULL CHECK (resource IN ('wrkq_task_write', 'repo_write', 'repo_read', 'integration')),
				mode TEXT NOT NULL CHECK (mode IN ('exclusive', 'shared')),

				-- Holder information
				holder_run_id TEXT,
				holder_session_id TEXT,

				-- Timing
				acquired_at INTEGER NOT NULL,
				expires_at INTEGER NOT NULL,
				released_at INTEGER,

				-- Metadata
				meta_json TEXT
			);

			CREATE INDEX IF NOT EXISTS work_item_locks_work_item ON work_item_locks(work_item_id);
			CREATE INDEX IF NOT EXISTS work_item_locks_active ON work_item_locks(work_item_id, resource, released_at);
			CREATE INDEX IF NOT EXISTS work_item_locks_expiry ON work_item_locks(expires_at) WHERE released_at IS NULL;
		`);

		// =================================================================
		// work_item_events: coordination log (append-only blackboard)
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS work_item_events (
				event_id TEXT PRIMARY KEY,
				work_item_id TEXT NOT NULL REFERENCES work_items(work_item_id) ON DELETE CASCADE,
				run_id TEXT,

				-- Event type and payload
				type TEXT NOT NULL,
				payload_json TEXT,

				-- Timing
				created_at INTEGER NOT NULL
			);

			CREATE INDEX IF NOT EXISTS work_item_events_work_item ON work_item_events(work_item_id, created_at DESC);
			CREATE INDEX IF NOT EXISTS work_item_events_run ON work_item_events(run_id) WHERE run_id IS NOT NULL;
		`);

		// =================================================================
		// run_outputs: run-scoped artifact index
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS run_outputs (
				output_id TEXT PRIMARY KEY,
				run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,

				-- Output specification
				kind TEXT NOT NULL,
				storage_root_kind TEXT NOT NULL,
				relative_path TEXT NOT NULL,

				-- Metadata
				size_bytes INTEGER,
				content_hash TEXT,
				created_at INTEGER NOT NULL
			);

			CREATE INDEX IF NOT EXISTS run_outputs_run ON run_outputs(run_id);
			CREATE INDEX IF NOT EXISTS run_outputs_kind ON run_outputs(kind);
		`);
	},
};
