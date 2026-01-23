/**
 * Ralph persistence repositories.
 *
 * Ralph is an agentic "while loop" that alternates plan/build runs against a spec.
 * The control-plane provides a durable coordinator state machine + iteration tracking.
 */

import type { ProjectId, RunId, SessionId, WorkItemRoleName } from '@lherron/shared';
import type Database from 'better-sqlite3';
import { RalphConfigRevisionConflictError } from '../../repository-interfaces.js';
import type {
	IRalphConfigRepository,
	IRalphIterationsRepository,
	IRalphRunsRepository,
	RalphIterationRecord,
	RalphIterationStatus,
	RalphMode,
	RalphProjectConfigRecord,
	RalphRunRecord,
	RalphRunStatus,
	RalphStepKind,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

// =============================================================================
// ralph_project_configs
// =============================================================================

interface RalphProjectConfigRow {
	project_id: string;
	rev: number;
	config_json: string;
	created_at: number;
	updated_at: number;
}

function rowToProjectConfig(row: RalphProjectConfigRow): RalphProjectConfigRecord {
	return {
		projectId: row.project_id as ProjectId,
		rev: row.rev,
		config: JSON.parse(row.config_json) as Record<string, unknown>,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class RalphConfigRepositoryDb implements IRalphConfigRepository {
	constructor(private readonly db: SqliteDatabase) {}

	getConfig(projectId: ProjectId): RalphProjectConfigRecord | null {
		const row = this.db
			.prepare(
				'SELECT project_id, rev, config_json, created_at, updated_at FROM ralph_project_configs WHERE project_id = ?',
			)
			.get(projectId) as RalphProjectConfigRow | undefined;
		return row ? rowToProjectConfig(row) : null;
	}

	upsertConfig(options: {
		projectId: ProjectId;
		expectedRev?: number;
		config: Record<string, unknown>;
		now?: number;
	}): RalphProjectConfigRecord {
		const now = options.now ?? Date.now();
		const { projectId, expectedRev, config } = options;

		this.db.exec('BEGIN IMMEDIATE');
		try {
			const existing = this.db
				.prepare(
					'SELECT project_id, rev, config_json, created_at, updated_at FROM ralph_project_configs WHERE project_id = ?',
				)
				.get(projectId) as RalphProjectConfigRow | undefined;

			if (!existing) {
				this.db
					.prepare(
						'INSERT INTO ralph_project_configs (project_id, rev, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
					)
					.run(projectId, 0, JSON.stringify(config), now, now);
				this.db.exec('COMMIT');
				return {
					projectId,
					rev: 0,
					config,
					createdAt: now,
					updatedAt: now,
				};
			}

			if (expectedRev === undefined) {
				this.db.exec('ROLLBACK');
				throw new Error('expectedRev is required to update existing Ralph config');
			}
			if (existing.rev !== expectedRev) {
				this.db.exec('ROLLBACK');
				throw new RalphConfigRevisionConflictError(projectId, existing.rev, expectedRev);
			}

			const nextRev = existing.rev + 1;
			this.db
				.prepare(
					'UPDATE ralph_project_configs SET rev = ?, config_json = ?, updated_at = ? WHERE project_id = ?',
				)
				.run(nextRev, JSON.stringify(config), now, projectId);
			this.db.exec('COMMIT');

			return {
				projectId,
				rev: nextRev,
				config,
				createdAt: existing.created_at,
				updatedAt: now,
			};
		} catch (err) {
			try {
				this.db.exec('ROLLBACK');
			} catch {
				// ignore rollback failures
			}
			throw err;
		}
	}

	resetToDefault(options: {
		projectId: ProjectId;
		defaultConfig: Record<string, unknown>;
		now?: number;
	}): RalphProjectConfigRecord {
		const now = options.now ?? Date.now();
		const { projectId, defaultConfig } = options;

		this.db.exec('BEGIN IMMEDIATE');
		try {
			const existing = this.db
				.prepare(
					'SELECT project_id, rev, config_json, created_at, updated_at FROM ralph_project_configs WHERE project_id = ?',
				)
				.get(projectId) as RalphProjectConfigRow | undefined;

			if (!existing) {
				this.db
					.prepare(
						'INSERT INTO ralph_project_configs (project_id, rev, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
					)
					.run(projectId, 0, JSON.stringify(defaultConfig), now, now);
				this.db.exec('COMMIT');
				return {
					projectId,
					rev: 0,
					config: defaultConfig,
					createdAt: now,
					updatedAt: now,
				};
			}

			const nextRev = existing.rev + 1;
			this.db
				.prepare(
					'UPDATE ralph_project_configs SET rev = ?, config_json = ?, updated_at = ? WHERE project_id = ?',
				)
				.run(nextRev, JSON.stringify(defaultConfig), now, projectId);
			this.db.exec('COMMIT');

			return {
				projectId,
				rev: nextRev,
				config: defaultConfig,
				createdAt: existing.created_at,
				updatedAt: now,
			};
		} catch (err) {
			try {
				this.db.exec('ROLLBACK');
			} catch {
				// ignore
			}
			throw err;
		}
	}
}

// =============================================================================
// ralph_runs
// =============================================================================

interface RalphRunRow {
	root_run_id: string;
	project_id: string;
	spec_slug: string;
	spec_rev: number;
	mode: string;
	status: string;
	requested_by: string | null;
	config_snapshot_json: string;
	state_json: string;
	created_at: number;
	updated_at: number;
	completed_at: number | null;
}

function rowToRalphRun(row: RalphRunRow): RalphRunRecord {
	return {
		rootRunId: row.root_run_id,
		projectId: row.project_id as ProjectId,
		specSlug: row.spec_slug,
		specRev: row.spec_rev,
		mode: row.mode as RalphMode,
		status: row.status as RalphRunStatus,
		requestedBy: row.requested_by ?? undefined,
		configSnapshot: JSON.parse(row.config_snapshot_json) as Record<string, unknown>,
		state: JSON.parse(row.state_json) as Record<string, unknown>,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		completedAt: row.completed_at ?? undefined,
	};
}

export class RalphRunsRepositoryDb implements IRalphRunsRepository {
	constructor(private readonly db: SqliteDatabase) {}

	createRun(options: {
		rootRunId: string;
		projectId: ProjectId;
		specSlug: string;
		specRev: number;
		mode: RalphMode;
		status: RalphRunStatus;
		requestedBy?: string;
		configSnapshot: Record<string, unknown>;
		state: Record<string, unknown>;
		now?: number;
	}): RalphRunRecord {
		const now = options.now ?? Date.now();
		this.db
			.prepare(
				`INSERT INTO ralph_runs (
					root_run_id, project_id, spec_slug, spec_rev, mode, status,
					requested_by, config_snapshot_json, state_json,
					created_at, updated_at, completed_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				options.rootRunId,
				options.projectId,
				options.specSlug,
				options.specRev,
				options.mode,
				options.status,
				options.requestedBy ?? null,
				JSON.stringify(options.configSnapshot),
				JSON.stringify(options.state),
				now,
				now,
				null,
			);

		return {
			rootRunId: options.rootRunId,
			projectId: options.projectId,
			specSlug: options.specSlug,
			specRev: options.specRev,
			mode: options.mode,
			status: options.status,
			requestedBy: options.requestedBy,
			configSnapshot: options.configSnapshot,
			state: options.state,
			createdAt: now,
			updatedAt: now,
		};
	}

	getRun(rootRunId: string): RalphRunRecord | null {
		const row = this.db.prepare('SELECT * FROM ralph_runs WHERE root_run_id = ?').get(rootRunId) as
			| RalphRunRow
			| undefined;
		return row ? rowToRalphRun(row) : null;
	}

	listRuns(options: {
		projectId: ProjectId;
		status?: RalphRunStatus;
		limit?: number;
		offset?: number;
	}): RalphRunRecord[] {
		const { projectId, status, limit, offset } = options;
		let query = 'SELECT * FROM ralph_runs WHERE project_id = ?';
		const params: Array<string | number> = [projectId];
		if (status) {
			query += ' AND status = ?';
			params.push(status);
		}
		query += ' ORDER BY created_at DESC';
		if (limit && limit > 0) {
			query += ' LIMIT ?';
			params.push(limit);
			if (offset && offset > 0) {
				query += ' OFFSET ?';
				params.push(offset);
			}
		}
		const rows = this.db.prepare(query).all(...params) as RalphRunRow[];
		return rows.map(rowToRalphRun);
	}

	findActiveRunForProject(projectId: ProjectId): RalphRunRecord | null {
		const row = this.db
			.prepare(
				`SELECT * FROM ralph_runs
					WHERE project_id = ?
					AND status IN ('queued','running','pausing','paused','cancelling')
					ORDER BY created_at DESC
					LIMIT 1`,
			)
			.get(projectId) as RalphRunRow | undefined;
		return row ? rowToRalphRun(row) : null;
	}

	listRunnableRuns(options: { limit?: number }): RalphRunRecord[] {
		const limit = options.limit ?? 50;
		const rows = this.db
			.prepare(
				`SELECT * FROM ralph_runs
					WHERE status IN ('queued','running','pausing','cancelling')
					ORDER BY updated_at ASC
					LIMIT ?`,
			)
			.all(limit) as RalphRunRow[];
		return rows.map(rowToRalphRun);
	}

	updateRun(
		rootRunId: string,
		patch: {
			status?: RalphRunStatus;
			state?: Record<string, unknown>;
			updatedAt?: number;
			completedAt?: number | null;
		},
	): RalphRunRecord {
		const existing = this.getRun(rootRunId);
		if (!existing) throw new Error(`Ralph run not found: ${rootRunId}`);
		const updatedAt = patch.updatedAt ?? Date.now();
		const status = patch.status ?? existing.status;
		const state = patch.state ?? existing.state;
		const completedAt =
			patch.completedAt === undefined ? (existing.completedAt ?? null) : patch.completedAt;

		this.db
			.prepare(
				'UPDATE ralph_runs SET status = ?, state_json = ?, updated_at = ?, completed_at = ? WHERE root_run_id = ?',
			)
			.run(status, JSON.stringify(state), updatedAt, completedAt, rootRunId);

		return {
			...existing,
			status,
			state,
			updatedAt,
			completedAt: completedAt ?? undefined,
		};
	}
}

// =============================================================================
// ralph_iterations
// =============================================================================

interface RalphIterationRow {
	iteration_id: string;
	root_run_id: string;
	iteration_index: number;
	step_kind: string;
	run_id: string;
	session_id: string | null;
	role_name: string | null;
	agent_id: string | null;
	status: string;
	report_json: string | null;
	error_json: string | null;
	created_at: number;
	updated_at: number;
	completed_at: number | null;
}

function rowToIteration(row: RalphIterationRow): RalphIterationRecord {
	return {
		iterationId: row.iteration_id,
		rootRunId: row.root_run_id,
		iterationIndex: row.iteration_index,
		stepKind: row.step_kind as RalphStepKind,
		runId: row.run_id as RunId,
		sessionId: row.session_id ? (row.session_id as SessionId) : undefined,
		roleName: row.role_name ? (row.role_name as WorkItemRoleName) : undefined,
		agentId: row.agent_id ?? undefined,
		status: row.status as RalphIterationStatus,
		report: row.report_json ? (JSON.parse(row.report_json) as Record<string, unknown>) : undefined,
		error: row.error_json ? (JSON.parse(row.error_json) as Record<string, unknown>) : undefined,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		completedAt: row.completed_at ?? undefined,
	};
}

export class RalphIterationsRepositoryDb implements IRalphIterationsRepository {
	constructor(private readonly db: SqliteDatabase) {}

	insertIteration(options: {
		iterationId: string;
		rootRunId: string;
		iterationIndex: number;
		stepKind: RalphStepKind;
		runId: RunId;
		sessionId?: SessionId;
		roleName?: WorkItemRoleName;
		agentId?: string;
		status: RalphIterationStatus;
		now?: number;
	}): RalphIterationRecord {
		const now = options.now ?? Date.now();
		this.db
			.prepare(
				`INSERT INTO ralph_iterations (
					iteration_id, root_run_id, iteration_index, step_kind,
					run_id, session_id, role_name, agent_id,
					status, report_json, error_json,
					created_at, updated_at, completed_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				options.iterationId,
				options.rootRunId,
				options.iterationIndex,
				options.stepKind,
				options.runId,
				options.sessionId ?? null,
				options.roleName ?? null,
				options.agentId ?? null,
				options.status,
				null,
				null,
				now,
				now,
				null,
			);

		return {
			iterationId: options.iterationId,
			rootRunId: options.rootRunId,
			iterationIndex: options.iterationIndex,
			stepKind: options.stepKind,
			runId: options.runId,
			sessionId: options.sessionId,
			roleName: options.roleName,
			agentId: options.agentId,
			status: options.status,
			createdAt: now,
			updatedAt: now,
		};
	}

	getIterationByRunId(runId: RunId): RalphIterationRecord | null {
		const row = this.db.prepare('SELECT * FROM ralph_iterations WHERE run_id = ?').get(runId) as
			| RalphIterationRow
			| undefined;
		return row ? rowToIteration(row) : null;
	}

	listIterations(options: {
		rootRunId: string;
		limit?: number;
		offset?: number;
	}): RalphIterationRecord[] {
		const { rootRunId, limit, offset } = options;
		let query = 'SELECT * FROM ralph_iterations WHERE root_run_id = ? ORDER BY iteration_index ASC';
		const params: Array<string | number> = [rootRunId];
		if (limit && limit > 0) {
			query += ' LIMIT ?';
			params.push(limit);
			if (offset && offset > 0) {
				query += ' OFFSET ?';
				params.push(offset);
			}
		}
		const rows = this.db.prepare(query).all(...params) as RalphIterationRow[];
		return rows.map(rowToIteration);
	}

	updateIteration(
		iterationId: string,
		patch: {
			status?: RalphIterationStatus;
			report?: Record<string, unknown> | null;
			error?: Record<string, unknown> | null;
			updatedAt?: number;
			completedAt?: number | null;
		},
	): RalphIterationRecord {
		const row = this.db
			.prepare('SELECT * FROM ralph_iterations WHERE iteration_id = ?')
			.get(iterationId) as RalphIterationRow | undefined;
		if (!row) throw new Error(`Ralph iteration not found: ${iterationId}`);
		const existing = rowToIteration(row);
		const updatedAt = patch.updatedAt ?? Date.now();
		const status = patch.status ?? existing.status;
		const report = patch.report === undefined ? (existing.report ?? null) : patch.report;
		const error = patch.error === undefined ? (existing.error ?? null) : patch.error;
		const completedAt =
			patch.completedAt === undefined ? (existing.completedAt ?? null) : patch.completedAt;

		this.db
			.prepare(
				'UPDATE ralph_iterations SET status = ?, report_json = ?, error_json = ?, updated_at = ?, completed_at = ? WHERE iteration_id = ?',
			)
			.run(
				status,
				report ? JSON.stringify(report) : null,
				error ? JSON.stringify(error) : null,
				updatedAt,
				completedAt,
				iterationId,
			);

		return {
			...existing,
			status,
			report: report ?? undefined,
			error: error ?? undefined,
			updatedAt,
			completedAt: completedAt ?? undefined,
		};
	}
}
