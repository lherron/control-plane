import type { Migration } from './index.js';

/**
 * Migration 006: Create runs table
 *
 * Runs track individual agent execution cycles with input/output history.
 * Each run belongs to a project and optionally to a session.
 *
 * Key design decisions:
 * - JSON columns for complex nested data (input_attachments, tool_history, progress, error)
 * - input_content and response_content stored as TEXT (already truncated by RunManager)
 * - Foreign key to projects with CASCADE delete
 * - Foreign key to sessions with SET NULL (runs persist even if session is deleted)
 * - Indexes on project_id, session_id, and status for common query patterns
 */
export const migration006: Migration = {
	version: 6,
	description: 'create runs table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS runs (
				run_id TEXT PRIMARY KEY,
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
				session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
				status TEXT NOT NULL CHECK (status IN ('queued','injecting','running','awaiting_permission','completed','failed','cancelled','launched')),
				created_at INTEGER NOT NULL,
				completed_at INTEGER,
				input_content TEXT NOT NULL,
				input_truncated INTEGER CHECK (input_truncated IN (0,1) OR input_truncated IS NULL),
				input_attachments_json TEXT,
				input_preview TEXT,
				progress_json TEXT,
				tool_history_json TEXT,
				response_content TEXT,
				response_truncated INTEGER CHECK (response_truncated IN (0,1) OR response_truncated IS NULL),
				error_json TEXT
			);

			CREATE INDEX IF NOT EXISTS runs_project_created ON runs(project_id, created_at DESC);
			CREATE INDEX IF NOT EXISTS runs_session_created ON runs(session_id, created_at DESC);
			CREATE INDEX IF NOT EXISTS runs_status ON runs(status);
		`);
	},
};
