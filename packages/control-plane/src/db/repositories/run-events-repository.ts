/**
 * RunEventsRepositoryDb: SQLite-backed run events storage.
 *
 * Provides an append-only log of all run-scoped events (tool execution,
 * messages, permissions, etc.) for run reconstruction after EventHub
 * cache expiration.
 */

import type { ProjectId, RexSessionEvent, RunId, SessionId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type Database from 'better-sqlite3';
import type {
	CreateRunEventOptions,
	IRunEventsRepository,
	RunEventRecord,
} from '../../repository-interfaces.js';
import { truncateText } from '../../run-text.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

const MAX_PAYLOAD_BYTES = Number.parseInt(
	process.env.CP_RUN_EVENT_MAX_PAYLOAD_BYTES || '65536',
	10,
);

// =============================================================================
// Row Types
// =============================================================================

interface RunEventRow {
	event_id: number;
	run_id: string;
	project_id: string;
	session_id: string | null;
	seq: number;
	event_type: string;
	payload_json: string | null;
	payload_truncated: number | null;
	created_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToEvent(row: RunEventRow): RunEventRecord {
	let payload: RexSessionEvent;
	try {
		payload = row.payload_json
			? (JSON.parse(row.payload_json) as RexSessionEvent)
			: ({ type: row.event_type } as RexSessionEvent);
	} catch {
		// If payload is truncated/malformed, return minimal event
		payload = { type: row.event_type } as RexSessionEvent;
	}

	return {
		eventId: row.event_id,
		runId: row.run_id as RunId,
		projectId: row.project_id as ProjectId,
		sessionId: row.session_id ? (row.session_id as SessionId) : undefined,
		seq: row.seq,
		eventType: row.event_type,
		payload,
		payloadTruncated: row.payload_truncated === 1,
		createdAt: row.created_at,
	};
}

// =============================================================================
// RunEventsRepositoryDb Class
// =============================================================================

export class RunEventsRepositoryDb implements IRunEventsRepository {
	constructor(private readonly db: SqliteDatabase) {}

	appendEvent(options: CreateRunEventOptions): RunEventRecord {
		const createdAt = Date.now();
		const payloadStr = JSON.stringify(options.payload);
		const truncateResult = truncateText(payloadStr, MAX_PAYLOAD_BYTES);
		const truncated = truncateResult.truncated;

		const result = this.db
			.prepare(
				`
			INSERT INTO run_events (
				run_id, project_id, session_id, seq, event_type, payload_json, payload_truncated, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				options.runId,
				options.projectId,
				options.sessionId ?? null,
				options.seq,
				options.eventType,
				truncateResult.value,
				truncated ? 1 : 0,
				createdAt,
			);

		const eventId = result.lastInsertRowid as number;

		log.debug('run_event.appended', {
			message: 'Run event appended',
			trace: { runId: options.runId, projectId: options.projectId },
			data: { eventId, seq: options.seq, eventType: options.eventType, truncated },
		});

		return {
			eventId,
			runId: options.runId,
			projectId: options.projectId,
			sessionId: options.sessionId,
			seq: options.seq,
			eventType: options.eventType,
			payload: options.payload,
			payloadTruncated: truncated,
			createdAt,
		};
	}

	listEvents(options: {
		runId: RunId;
		types?: string[];
		limit?: number;
		offset?: number;
	}): { events: RunEventRecord[]; total: number } {
		const conditions = ['run_id = ?'];
		const params: (string | number)[] = [options.runId];

		if (options.types && options.types.length > 0) {
			const placeholders = options.types.map(() => '?').join(', ');
			conditions.push(`event_type IN (${placeholders})`);
			params.push(...options.types);
		}

		const whereClause = conditions.join(' AND ');

		// Get total count
		const countRow = this.db
			.prepare(`SELECT COUNT(*) as count FROM run_events WHERE ${whereClause}`)
			.get(...params) as { count: number };

		// Get paginated results (ordered by seq ASC for chronological order)
		let sql = `SELECT * FROM run_events WHERE ${whereClause} ORDER BY seq ASC`;
		const queryParams = [...params];

		if (options.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			queryParams.push(options.limit);
		}
		if (options.offset && options.offset > 0) {
			sql += ' OFFSET ?';
			queryParams.push(options.offset);
		}

		const rows = this.db.prepare(sql).all(...queryParams) as RunEventRow[];

		return {
			events: rows.map(rowToEvent),
			total: countRow.count,
		};
	}

	countEvents(runId: RunId): number {
		const row = this.db
			.prepare('SELECT COUNT(*) as count FROM run_events WHERE run_id = ?')
			.get(runId) as { count: number };
		return row.count;
	}
}
