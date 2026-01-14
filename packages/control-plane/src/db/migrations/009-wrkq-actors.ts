import type { Migration } from './index.js';

/**
 * Migration 009: Create wrkq_actors table
 *
 * The wrkq_actors table stores global actor identity with unique slug constraint.
 * Actors are referenced by slug in task assignments and CLI operations.
 *
 * Key design decisions:
 * - actor_id is the stable UUID/ULID identifier
 * - slug is unique globally for unambiguous cross-project references
 * - role constrains actor type (human, agent, system)
 * - meta_json stores flexible per-actor metadata
 * - Timestamps stored as INTEGER ms with optional ISO for debugging
 */
export const migration009: Migration = {
	version: 9,
	description: 'create wrkq_actors table',
	up(db) {
		db.exec(`
			CREATE TABLE IF NOT EXISTS wrkq_actors (
				actor_id TEXT PRIMARY KEY,
				slug TEXT NOT NULL UNIQUE,
				display_name TEXT,
				role TEXT NOT NULL CHECK (role IN ('human', 'agent', 'system')),
				meta_json TEXT,
				created_at_ms INTEGER NOT NULL,
				updated_at_ms INTEGER NOT NULL,
				created_at_iso TEXT,
				updated_at_iso TEXT
			);

			CREATE INDEX IF NOT EXISTS wrkq_actors_role ON wrkq_actors(role);
		`);
	},
};
