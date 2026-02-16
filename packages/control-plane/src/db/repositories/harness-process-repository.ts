/**
 * HarnessProcessRepositoryDb: SQLite-backed harness process storage.
 *
 * Tracks in-flight harness process executions (CLI or SDK).
 * Process records include provider, frontend, interaction mode, I/O mode,
 * lifecycle status, and optional tmux/ghostty bindings.
 */

import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import type {
	ExecTargetRef,
	GhosttySurfaceId,
	HarnessFrontend,
	HarnessProcess,
	HarnessProcessId,
	InteractionMode,
	IoMode,
	ProcessStatus,
	ProjectId,
	ProviderDomain,
	SessionId,
	TmuxPaneRef,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type {
	CreateHarnessProcessOptions,
	IHarnessProcessRepository,
	UpdateHarnessProcessOptions,
} from '../../repository-interfaces.js';

type SqliteDatabase = InstanceType<typeof Database>;

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Row Types
// =============================================================================

interface HarnessProcessRow {
	process_id: string;
	session_id: string;
	project_id: string;
	harness_provider: string;
	frontend: string;
	continuation_key: string | null;
	interaction_mode: string;
	io_mode: string;
	exec_target_json: string;
	native_handle: string | null;
	status: string;
	started_at: number;
	exited_at: number | null;
	exit_code: number | null;
	tmux_pane_json: string | null;
	ghostty_surface_id: string | null;
	created_at: number;
	updated_at: number;
}

// =============================================================================
// Conversion Functions
// =============================================================================

function rowToProcess(row: HarnessProcessRow): HarnessProcess {
	let execTarget: ExecTargetRef = { kind: 'local' };
	try {
		if (row.exec_target_json) {
			execTarget = JSON.parse(row.exec_target_json) as ExecTargetRef;
		}
	} catch {
		// Default to local if parsing fails
	}

	let tmuxPane: TmuxPaneRef | undefined;
	try {
		if (row.tmux_pane_json) {
			tmuxPane = JSON.parse(row.tmux_pane_json) as TmuxPaneRef;
		}
	} catch {
		// Ignore parsing errors
	}

	return {
		processId: row.process_id as HarnessProcessId,
		sessionId: row.session_id as SessionId,
		projectId: row.project_id as ProjectId,
		provider: row.harness_provider as ProviderDomain,
		frontend: row.frontend as HarnessFrontend,
		continuationKey: row.continuation_key ?? undefined,
		interactionMode: row.interaction_mode as InteractionMode,
		ioMode: row.io_mode as IoMode,
		execTarget,
		nativeHandle: row.native_handle ?? undefined,
		status: row.status as ProcessStatus,
		startedAt: row.started_at,
		exitedAt: row.exited_at ?? undefined,
		exitCode: row.exit_code ?? undefined,
		tmuxPane,
		ghosttySurfaceId: row.ghostty_surface_id
			? (row.ghostty_surface_id as GhosttySurfaceId)
			: undefined,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

// =============================================================================
// HarnessProcessRepositoryDb Class
// =============================================================================

export class HarnessProcessRepositoryDb implements IHarnessProcessRepository {
	constructor(private readonly db: SqliteDatabase) {}

	getProcess(processId: HarnessProcessId): HarnessProcess | undefined {
		const row = this.db
			.prepare('SELECT * FROM harness_processes WHERE process_id = ?')
			.get(processId) as HarnessProcessRow | undefined;

		return row ? rowToProcess(row) : undefined;
	}

	listProcessesForSession(
		sessionId: SessionId,
		options?: { status?: ProcessStatus; limit?: number },
	): HarnessProcess[] {
		const conditions = ['session_id = ?'];
		const params: (string | number)[] = [sessionId];

		if (options?.status) {
			conditions.push('status = ?');
			params.push(options.status);
		}

		let sql = `SELECT * FROM harness_processes WHERE ${conditions.join(' AND ')} ORDER BY started_at DESC`;

		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as HarnessProcessRow[];
		return rows.map(rowToProcess);
	}

	listProcessesForProject(
		projectId: ProjectId,
		options?: { status?: ProcessStatus; limit?: number },
	): HarnessProcess[] {
		const conditions = ['project_id = ?'];
		const params: (string | number)[] = [projectId];

		if (options?.status) {
			conditions.push('status = ?');
			params.push(options.status);
		}

		let sql = `SELECT * FROM harness_processes WHERE ${conditions.join(' AND ')} ORDER BY started_at DESC`;

		if (options?.limit && options.limit > 0) {
			sql += ' LIMIT ?';
			params.push(options.limit);
		}

		const rows = this.db.prepare(sql).all(...params) as HarnessProcessRow[];
		return rows.map(rowToProcess);
	}

	findByGhosttySurface(ghosttySurfaceId: GhosttySurfaceId): HarnessProcess | undefined {
		const row = this.db
			.prepare('SELECT * FROM harness_processes WHERE ghostty_surface_id = ?')
			.get(ghosttySurfaceId) as HarnessProcessRow | undefined;

		return row ? rowToProcess(row) : undefined;
	}

	createProcess(options: CreateHarnessProcessOptions): HarnessProcess {
		const now = Date.now();
		const processId = options.processId ?? (randomUUID() as HarnessProcessId);
		const startedAt = options.startedAt ?? now;
		const status = options.status ?? 'starting';

		const execTargetJson = JSON.stringify(options.execTarget);
		const tmuxPaneJson = options.tmuxPane ? JSON.stringify(options.tmuxPane) : null;

		this.db
			.prepare(
				`
			INSERT INTO harness_processes (
				process_id, session_id, project_id,
				harness_provider, frontend, continuation_key,
				interaction_mode, io_mode,
				exec_target_json, native_handle,
				status, started_at, exited_at, exit_code,
				tmux_pane_json, ghostty_surface_id,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			)
			.run(
				processId,
				options.sessionId,
				options.projectId,
				options.provider,
				options.frontend,
				options.continuationKey ?? null,
				options.interactionMode,
				options.ioMode,
				execTargetJson,
				options.nativeHandle ?? null,
				status,
				startedAt,
				null, // exited_at
				null, // exit_code
				tmuxPaneJson,
				options.ghosttySurfaceId ?? null,
				now,
				now,
			);

		log.debug('harness_process.created', {
			message: 'Harness process created',
			trace: { sessionId: options.sessionId, projectId: options.projectId },
			data: {
				processId,
				provider: options.provider,
				frontend: options.frontend,
				interactionMode: options.interactionMode,
				ioMode: options.ioMode,
			},
		});

		return {
			processId,
			sessionId: options.sessionId,
			projectId: options.projectId,
			provider: options.provider,
			frontend: options.frontend,
			continuationKey: options.continuationKey,
			interactionMode: options.interactionMode,
			ioMode: options.ioMode,
			execTarget: options.execTarget,
			nativeHandle: options.nativeHandle,
			status,
			startedAt,
			tmuxPane: options.tmuxPane,
			ghosttySurfaceId: options.ghosttySurfaceId,
			createdAt: now,
			updatedAt: now,
		};
	}

	updateProcess(processId: HarnessProcessId, patch: UpdateHarnessProcessOptions): HarnessProcess {
		const existing = this.getProcess(processId);
		if (!existing) {
			throw new Error(`Harness process not found: ${processId}`);
		}

		const now = Date.now();
		const updates: string[] = ['updated_at = ?'];
		const params: (string | number | null)[] = [now];

		if (patch.continuationKey !== undefined) {
			updates.push('continuation_key = ?');
			params.push(patch.continuationKey);
		}

		if (patch.nativeHandle !== undefined) {
			updates.push('native_handle = ?');
			params.push(patch.nativeHandle);
		}

		if (patch.status !== undefined) {
			updates.push('status = ?');
			params.push(patch.status);
		}

		if (patch.exitedAt !== undefined) {
			updates.push('exited_at = ?');
			params.push(patch.exitedAt);
		}

		if (patch.exitCode !== undefined) {
			updates.push('exit_code = ?');
			params.push(patch.exitCode);
		}

		if (patch.tmuxPane !== undefined) {
			updates.push('tmux_pane_json = ?');
			params.push(patch.tmuxPane ? JSON.stringify(patch.tmuxPane) : null);
		}

		if (patch.ghosttySurfaceId !== undefined) {
			updates.push('ghostty_surface_id = ?');
			params.push(patch.ghosttySurfaceId);
		}

		params.push(processId);

		this.db
			.prepare(`UPDATE harness_processes SET ${updates.join(', ')} WHERE process_id = ?`)
			.run(...params);

		log.debug('harness_process.updated', {
			message: 'Harness process updated',
			trace: { sessionId: existing.sessionId },
			data: { processId, patch },
		});

		return this.getProcess(processId)!;
	}

	updateProcessExited(
		processId: HarnessProcessId,
		exitCode?: number,
		exitedAt?: number,
	): HarnessProcess {
		return this.updateProcess(processId, {
			status: 'exited',
			exitedAt: exitedAt ?? Date.now(),
			exitCode: exitCode ?? null,
		});
	}

	updateProcessStatus(processId: HarnessProcessId, status: ProcessStatus): HarnessProcess {
		return this.updateProcess(processId, { status });
	}
}
