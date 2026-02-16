/**
 * WorkItemEventsRepositoryDb: SQLite-backed work item event storage.
 */

import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import type { RunId, WorkItemEvent, WorkItemEventId, WorkItemId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type {
	CreateWorkItemEventOptions,
	IWorkItemEventsRepository,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface WorkItemEventRow {
	event_id: string;
	work_item_id: string;
	run_id: string | null;
	type: string;
	payload_json: string | null;
	created_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToEvent(row: WorkItemEventRow): WorkItemEvent {
	return {
		eventId: row.event_id as WorkItemEventId,
		workItemId: row.work_item_id as WorkItemId,
		runId: row.run_id ? (row.run_id as RunId) : undefined,
		type: row.type,
		payload: row.payload_json
			? (JSON.parse(row.payload_json) as Record<string, unknown>)
			: undefined,
		createdAt: row.created_at,
	};
}

// =============================================================================
// WorkItemEventsRepositoryDb Class
// =============================================================================

export class WorkItemEventsRepositoryDb implements IWorkItemEventsRepository {
	constructor(
		private readonly db: SqliteDatabase,
		private readonly deps?: { onAppend?: (event: WorkItemEvent) => void },
	) {}

	appendEvent(options: CreateWorkItemEventOptions): WorkItemEvent {
		const eventId = (options.eventId ?? randomUUID()) as WorkItemEventId;
		const createdAt = options.createdAt ?? Date.now();

		this.db
			.prepare(
				`
			INSERT INTO work_item_events (
				event_id, work_item_id, run_id, type, payload_json, created_at
			) VALUES (?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				eventId,
				options.workItemId,
				options.runId ?? null,
				options.type,
				options.payload ? JSON.stringify(options.payload) : null,
				createdAt,
			);

		log.info('work_item_event.appended', {
			message: 'Work item event appended',
			data: { workItemId: options.workItemId, eventId, type: options.type },
		});

		const row = this.db.prepare('SELECT * FROM work_item_events WHERE event_id = ?').get(eventId) as
			| WorkItemEventRow
			| undefined;

		if (!row) {
			throw new Error('Failed to retrieve appended work item event');
		}
		const event = rowToEvent(row);
		this.deps?.onAppend?.(event);
		return event;
	}

	listEvents(options: { workItemId: WorkItemId; runId?: RunId; limit?: number }): WorkItemEvent[] {
		const conditions = ['work_item_id = ?'];
		const params: (string | number)[] = [options.workItemId];

		if (options.runId) {
			conditions.push('run_id = ?');
			params.push(options.runId);
		}

		let sql = `SELECT * FROM work_item_events WHERE ${conditions.join(' AND ')}`;
		sql += ' ORDER BY created_at DESC';

		if (options.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as WorkItemEventRow[];
		return rows.map(rowToEvent);
	}
}
