import type { Migration } from './index.js';

/**
 * Migration 004: Create bindings table
 *
 * Bindings link conversations (from gateways) to projects and optionally sessions.
 * The conversation_key is a normalized string for deduplication.
 * Format: ${kind}:${workspaceId || ''}:${channelId || ''}:${threadId || ''}
 */
export const migration004: Migration = {
	version: 4,
	description: 'create bindings table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS bindings (
				binding_id TEXT PRIMARY KEY,
				gateway_id TEXT NOT NULL,
				project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
				session_id TEXT,
				session_backend_json TEXT,
				conversation_kind TEXT NOT NULL,
				conversation_workspace_id TEXT,
				conversation_channel_id TEXT,
				conversation_thread_id TEXT,
				conversation_user_id TEXT,
				conversation_key TEXT NOT NULL CHECK (conversation_key <> ''),
				created_at INTEGER NOT NULL
			);

			CREATE UNIQUE INDEX IF NOT EXISTS bindings_unique_conversation_key
				ON bindings (gateway_id, conversation_key);
			CREATE INDEX IF NOT EXISTS bindings_by_project ON bindings(project_id);
			CREATE INDEX IF NOT EXISTS bindings_by_gateway ON bindings(gateway_id);
		`);
	},
};
