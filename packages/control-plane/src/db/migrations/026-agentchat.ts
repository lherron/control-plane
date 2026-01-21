import type { Migration } from './index.js';

/**
 * Migration 026: Create agentchat tables for inter-agent communication
 *
 * The agentchat system enables roster members to communicate via broadcast/DM messages,
 * with optional human participation through the agentchat CLI.
 *
 * Key design decisions:
 * - agents mirrors roster members with agentchat-specific metadata
 * - messages stores all message types (chat, dm, status, claim, release, system)
 * - deliveries tracks per-recipient delivery with retry semantics
 * - claims implements advisory file/directory locking
 * - session_inbox queues messages for injection into sessions
 *
 * See specs/agentchat-cp-integration.md for full specification.
 */
export const migration026: Migration = {
	version: 26,
	description: 'create agentchat tables for inter-agent communication',
	up(db) {
		// =================================================================
		// agents: roster member -> agent row mapping
		// Maps control-plane roster members to agentchat agent identities.
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS agentchat_agents (
				id TEXT PRIMARY KEY,
				channel TEXT NOT NULL,
				transport TEXT NOT NULL,
				target TEXT NOT NULL,
				active INTEGER NOT NULL DEFAULT 1,
				guard_prefix TEXT DEFAULT '# [agentchat] ',
				enter_policy TEXT DEFAULT 'never',
				metadata TEXT,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			);

			CREATE INDEX IF NOT EXISTS agentchat_agents_channel
				ON agentchat_agents(channel);
			CREATE INDEX IF NOT EXISTS agentchat_agents_active
				ON agentchat_agents(channel, active);
		`);

		// =================================================================
		// messages: all message types (chat, dm, status, claim, release, system)
		// Stores the canonical message log for each channel.
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS agentchat_messages (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				channel TEXT NOT NULL,
				kind TEXT NOT NULL,
				from_agent TEXT NOT NULL,
				to_agent TEXT,
				content TEXT NOT NULL,
				meta TEXT,
				created_at INTEGER NOT NULL,
				FOREIGN KEY (from_agent) REFERENCES agentchat_agents(id)
			);

			CREATE INDEX IF NOT EXISTS agentchat_messages_channel
				ON agentchat_messages(channel, created_at);
			CREATE INDEX IF NOT EXISTS agentchat_messages_to_agent
				ON agentchat_messages(to_agent, created_at);
		`);

		// =================================================================
		// deliveries: per-recipient delivery tracking
		// Tracks delivery status with retry semantics for each message recipient.
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS agentchat_deliveries (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				message_id INTEGER NOT NULL,
				to_agent TEXT NOT NULL,
				status TEXT NOT NULL DEFAULT 'pending',
				attempts INTEGER NOT NULL DEFAULT 0,
				last_error TEXT,
				delivered_at INTEGER,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				FOREIGN KEY (message_id) REFERENCES agentchat_messages(id),
				FOREIGN KEY (to_agent) REFERENCES agentchat_agents(id)
			);

			CREATE INDEX IF NOT EXISTS agentchat_deliveries_pending
				ON agentchat_deliveries(status, to_agent);
			CREATE INDEX IF NOT EXISTS agentchat_deliveries_message
				ON agentchat_deliveries(message_id);
		`);

		// =================================================================
		// claims: advisory file/directory claims
		// Enables agents to coordinate on file access through soft locking.
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS agentchat_claims (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				channel TEXT NOT NULL,
				agent_id TEXT NOT NULL,
				path TEXT NOT NULL,
				scope TEXT NOT NULL,
				note TEXT,
				expires_at INTEGER,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL,
				UNIQUE(channel, path),
				FOREIGN KEY (agent_id) REFERENCES agentchat_agents(id)
			);

			CREATE INDEX IF NOT EXISTS agentchat_claims_channel
				ON agentchat_claims(channel);
			CREATE INDEX IF NOT EXISTS agentchat_claims_agent
				ON agentchat_claims(agent_id);
		`);

		// =================================================================
		// session_inbox: injected messages pending processing
		// Queues messages for injection into agent sessions with deduplication.
		// =================================================================
		db.exec(`
			CREATE TABLE IF NOT EXISTS agentchat_session_inbox (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				project_id TEXT NOT NULL,
				member_id TEXT NOT NULL,
				session_id TEXT NOT NULL,
				message_id INTEGER NOT NULL,
				dedupe_key TEXT NOT NULL UNIQUE,
				consumed INTEGER NOT NULL DEFAULT 0,
				created_at INTEGER NOT NULL,
				FOREIGN KEY (message_id) REFERENCES agentchat_messages(id)
			);

			CREATE INDEX IF NOT EXISTS agentchat_session_inbox_pending
				ON agentchat_session_inbox(session_id, consumed, created_at);
		`);
	},
};
