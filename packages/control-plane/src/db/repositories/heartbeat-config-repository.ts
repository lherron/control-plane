/**
 * HeartbeatConfigRepositoryDb: SQLite-backed heartbeat configuration.
 */

import type { Database } from 'bun:sqlite';
import type { HeartbeatConfig, ProjectId, SessionId } from '@lherron/shared';
import type { IHeartbeatConfigRepository } from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

interface HeartbeatConfigRow {
	project_id: string;
	enabled: number;
	session_id: string | null;
	every: string | null;
	prompt: string | null;
	ack_max_chars: number | null;
	active_hours_json: string | null;
	target_json: string | null;
	model: string | null;
	harness: string | null;
	updated_at: number;
}

function rowToHeartbeatConfig(row: HeartbeatConfigRow): HeartbeatConfig {
	return {
		projectId: row.project_id as ProjectId,
		enabled: row.enabled === 1,
		sessionId: row.session_id ?? undefined,
		every: row.every ?? undefined,
		prompt: row.prompt ?? undefined,
		ackMaxChars: row.ack_max_chars ?? undefined,
		activeHours: row.active_hours_json
			? (JSON.parse(row.active_hours_json) as HeartbeatConfig['activeHours'])
			: undefined,
		target: row.target_json
			? (JSON.parse(row.target_json) as HeartbeatConfig['target'])
			: undefined,
		model: row.model ?? undefined,
		harness: row.harness ?? undefined,
	};
}

export class HeartbeatConfigRepositoryDb implements IHeartbeatConfigRepository {
	constructor(private readonly db: SqliteDatabase) {}

	getConfig(projectId: ProjectId): HeartbeatConfig | null {
		const row = this.db
			.prepare('SELECT * FROM heartbeat_config WHERE project_id = ?')
			.get(projectId) as HeartbeatConfigRow | undefined;
		return row ? rowToHeartbeatConfig(row) : null;
	}

	listConfigs(options?: { enabled?: boolean; limit?: number }): HeartbeatConfig[] {
		const conditions: string[] = [];
		const params: Array<string | number> = [];

		if (typeof options?.enabled === 'boolean') {
			conditions.push('enabled = ?');
			params.push(options.enabled ? 1 : 0);
		}

		let sql = 'SELECT * FROM heartbeat_config';
		if (conditions.length > 0) {
			sql += ` WHERE ${conditions.join(' AND ')}`;
		}
		sql += ' ORDER BY project_id ASC';
		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as HeartbeatConfigRow[];
		return rows.map(rowToHeartbeatConfig);
	}

	upsertConfig(
		projectId: ProjectId,
		patch: {
			enabled?: boolean;
			sessionId?: SessionId | null;
			every?: string | null;
			prompt?: string | null;
			ackMaxChars?: number | null;
			activeHours?: HeartbeatConfig['activeHours'] | null;
			target?: HeartbeatConfig['target'] | null;
			model?: string | null;
			harness?: string | null;
		},
	): HeartbeatConfig {
		const existing = this.getConfig(projectId);
		const now = Date.now();
		const merged: HeartbeatConfig = {
			projectId,
			enabled: patch.enabled ?? existing?.enabled ?? false,
			sessionId:
				patch.sessionId !== undefined ? (patch.sessionId ?? undefined) : existing?.sessionId,
			every: patch.every !== undefined ? (patch.every ?? undefined) : existing?.every,
			prompt: patch.prompt !== undefined ? (patch.prompt ?? undefined) : existing?.prompt,
			ackMaxChars:
				patch.ackMaxChars !== undefined ? (patch.ackMaxChars ?? undefined) : existing?.ackMaxChars,
			activeHours:
				patch.activeHours !== undefined ? (patch.activeHours ?? undefined) : existing?.activeHours,
			target: patch.target !== undefined ? (patch.target ?? undefined) : existing?.target,
			model: patch.model !== undefined ? (patch.model ?? undefined) : existing?.model,
			harness: patch.harness !== undefined ? (patch.harness ?? undefined) : existing?.harness,
		};

		this.db
			.prepare(
				`
				INSERT INTO heartbeat_config (
					project_id, enabled, session_id, every, prompt, ack_max_chars,
					active_hours_json, target_json, model, harness, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(project_id) DO UPDATE SET
					enabled = excluded.enabled,
					session_id = excluded.session_id,
					every = excluded.every,
					prompt = excluded.prompt,
					ack_max_chars = excluded.ack_max_chars,
					active_hours_json = excluded.active_hours_json,
					target_json = excluded.target_json,
					model = excluded.model,
					harness = excluded.harness,
					updated_at = excluded.updated_at
			`,
			)
			.run(
				merged.projectId,
				merged.enabled ? 1 : 0,
				merged.sessionId ?? null,
				merged.every ?? null,
				merged.prompt ?? null,
				merged.ackMaxChars ?? null,
				merged.activeHours ? JSON.stringify(merged.activeHours) : null,
				merged.target ? JSON.stringify(merged.target) : null,
				merged.model ?? null,
				merged.harness ?? null,
				now,
			);

		return merged;
	}

	deleteConfig(projectId: ProjectId): boolean {
		const result = this.db
			.prepare('DELETE FROM heartbeat_config WHERE project_id = ?')
			.run(projectId);
		return result.changes > 0;
	}
}
