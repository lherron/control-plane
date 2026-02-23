/**
 * SystemEventsRepositoryDb: SQLite-backed system event queue.
 */

import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import type { ProjectId, SessionId, SystemEvent, SystemEventKind } from '@lherron/shared';
import type {
	EnqueueSystemEventOptions,
	EnqueueSystemEventResult,
	ISystemEventsRepository,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const DEFAULT_QUEUE_LIMIT = 20;

interface SystemEventRow {
	id: string;
	project_id: string;
	session_id: string;
	kind: string;
	context_key: string | null;
	text: string;
	created_at: number;
	claimed_by: string | null;
	claimed_at: number | null;
}

function rowToSystemEvent(row: SystemEventRow): SystemEvent {
	return {
		id: row.id,
		projectId: row.project_id as ProjectId,
		sessionId: row.session_id as SessionId,
		kind: row.kind as SystemEventKind,
		contextKey: row.context_key ?? undefined,
		text: row.text,
		createdAt: row.created_at,
		claimedBy: row.claimed_by ?? undefined,
		claimedAt: row.claimed_at ?? undefined,
	};
}

function placeholderList(count: number): string {
	return Array.from({ length: count }, () => '?').join(', ');
}

export class SystemEventsRepositoryDb implements ISystemEventsRepository {
	constructor(private readonly db: SqliteDatabase) {}

	enqueueEvent(
		options: EnqueueSystemEventOptions,
		queueLimit = DEFAULT_QUEUE_LIMIT,
	): EnqueueSystemEventResult {
		const text = options.text.trim();
		if (!text) {
			return { inserted: false, replaced: false, deduped: true };
		}

		const now = options.createdAt ?? Date.now();
		const eventId = options.id ?? randomUUID();
		const scopeParams: [ProjectId, SessionId] = [options.projectId, options.sessionId];

		// Dedupe: if the most recent event has identical text, skip insert.
		const lastRow = this.db
			.prepare(
				`
				SELECT * FROM system_events
				WHERE project_id = ? AND session_id = ?
				ORDER BY created_at DESC, rowid DESC
				LIMIT 1
			`,
			)
			.get(...scopeParams) as SystemEventRow | undefined;
		if (lastRow?.text === text) {
			return { inserted: false, replaced: false, deduped: true, event: rowToSystemEvent(lastRow) };
		}

		// Replacement by context key for unclaimed rows.
		if (options.contextKey) {
			const replaceCandidate = this.db
				.prepare(
					`
					SELECT * FROM system_events
					WHERE project_id = ?
					  AND session_id = ?
					  AND context_key = ?
					  AND claimed_by IS NULL
					ORDER BY created_at DESC, rowid DESC
					LIMIT 1
				`,
				)
				.get(options.projectId, options.sessionId, options.contextKey) as
				| SystemEventRow
				| undefined;
			if (replaceCandidate) {
				this.db
					.prepare(
						`
						UPDATE system_events
						SET kind = ?, text = ?, created_at = ?
						WHERE id = ?
					`,
					)
					.run(options.kind, text, now, replaceCandidate.id);

				this.enforceQueueLimit(options.projectId, options.sessionId, queueLimit);

				const updated = this.db
					.prepare('SELECT * FROM system_events WHERE id = ?')
					.get(replaceCandidate.id) as SystemEventRow | undefined;
				return {
					inserted: false,
					replaced: true,
					deduped: false,
					event: updated ? rowToSystemEvent(updated) : undefined,
				};
			}
		}

		this.db
			.prepare(
				`
				INSERT INTO system_events (
					id, project_id, session_id, kind, context_key, text, created_at, claimed_by, claimed_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
			`,
			)
			.run(
				eventId,
				options.projectId,
				options.sessionId,
				options.kind,
				options.contextKey ?? null,
				text,
				now,
			);

		this.enforceQueueLimit(options.projectId, options.sessionId, queueLimit);

		const inserted = this.db.prepare('SELECT * FROM system_events WHERE id = ?').get(eventId) as
			| SystemEventRow
			| undefined;
		return {
			inserted: true,
			replaced: false,
			deduped: false,
			event: inserted ? rowToSystemEvent(inserted) : undefined,
		};
	}

	listEvents(options: {
		projectId: ProjectId;
		sessionId: SessionId;
		includeClaimed?: boolean;
		limit?: number;
	}): SystemEvent[] {
		const params: Array<string | number> = [options.projectId, options.sessionId];
		let sql = `
			SELECT * FROM system_events
			WHERE project_id = ?
			  AND session_id = ?
		`;
		if (!options.includeClaimed) {
			sql += ' AND claimed_by IS NULL';
		}
		sql += ' ORDER BY created_at ASC, rowid ASC';
		if (options.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}
		const rows = this.db.prepare(sql).all(...params) as SystemEventRow[];
		return rows.map(rowToSystemEvent);
	}

	claimEvents(options: {
		projectId: ProjectId;
		sessionId: SessionId;
		claimId: string;
		limit?: number;
	}): SystemEvent[] {
		const limit = options.limit && options.limit > 0 ? options.limit : DEFAULT_QUEUE_LIMIT;
		const now = Date.now();

		const claimTxn = this.db.transaction(() => {
			const candidateRows = this.db
				.prepare(
					`
					SELECT id FROM system_events
					WHERE project_id = ?
					  AND session_id = ?
					  AND claimed_by IS NULL
					ORDER BY created_at ASC, rowid ASC
					LIMIT ?
				`,
				)
				.all(options.projectId, options.sessionId, limit) as Array<{ id: string }>;

			if (candidateRows.length === 0) {
				return [] as SystemEvent[];
			}

			const ids = candidateRows.map((row) => row.id);
			const placeholders = placeholderList(ids.length);
			this.db
				.prepare(
					`
					UPDATE system_events
					SET claimed_by = ?, claimed_at = ?
					WHERE id IN (${placeholders})
					  AND claimed_by IS NULL
				`,
				)
				.run(options.claimId, now, ...ids);

			const claimedRows = this.db
				.prepare(
					`
					SELECT * FROM system_events
					WHERE id IN (${placeholders})
					  AND claimed_by = ?
					ORDER BY created_at ASC, rowid ASC
				`,
				)
				.all(...ids, options.claimId) as SystemEventRow[];
			return claimedRows.map(rowToSystemEvent);
		});

		return claimTxn();
	}

	drainClaim(claimId: string): number {
		const result = this.db.prepare('DELETE FROM system_events WHERE claimed_by = ?').run(claimId);
		return result.changes;
	}

	releaseClaim(claimId: string): number {
		const result = this.db
			.prepare(
				`
				UPDATE system_events
				SET claimed_by = NULL, claimed_at = NULL
				WHERE claimed_by = ?
			`,
			)
			.run(claimId);
		return result.changes;
	}

	clearSession(projectId: ProjectId, sessionId: SessionId): number {
		const result = this.db
			.prepare('DELETE FROM system_events WHERE project_id = ? AND session_id = ?')
			.run(projectId, sessionId);
		return result.changes;
	}

	countPending(projectId: ProjectId, sessionId: SessionId): number {
		const row = this.db
			.prepare(
				`
				SELECT COUNT(*) as count
				FROM system_events
				WHERE project_id = ? AND session_id = ? AND claimed_by IS NULL
			`,
			)
			.get(projectId, sessionId) as { count: number };
		return row.count;
	}

	private enforceQueueLimit(projectId: ProjectId, sessionId: SessionId, queueLimit: number): void {
		if (!Number.isFinite(queueLimit) || queueLimit <= 0) return;
		this.db
			.prepare(
				`
				DELETE FROM system_events
				WHERE id IN (
					SELECT id FROM system_events
					WHERE project_id = ? AND session_id = ?
					ORDER BY created_at DESC, rowid DESC
					LIMIT -1 OFFSET ?
				)
			`,
			)
			.run(projectId, sessionId, queueLimit);
	}
}
