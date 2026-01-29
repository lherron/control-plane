/**
 * SessionLogManager: Manages session log writers and coordinates persistence.
 *
 * Responsibilities:
 * - Creates/retrieves SessionLogWriter instances per session
 * - Routes events to the appropriate writer
 * - Finalizes sessions and registers outputs in the database
 * - Handles crash recovery by loading existing session logs on startup
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectId, RunId, SessionId, SessionRecord } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { ISessionOutputsRepository } from './repository-interfaces.js';
import { type SessionLogMetaV1, SessionLogWriter } from './session-log-writer.js';

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// SessionLogManager Class
// =============================================================================

export class SessionLogManager {
	private readonly writers = new Map<SessionId, SessionLogWriter>();
	/** Track which sessions have been registered in session_outputs */
	private readonly registeredOutputs = new Set<SessionId>();

	constructor(
		private readonly stateDir: string,
		private readonly sessionOutputsRepo?: ISessionOutputsRepository,
	) {}

	/**
	 * Get or create a writer for a session.
	 * Lazily initializes writers to avoid overhead for sessions that never log.
	 * Also ensures the session_log output is registered in session_outputs.
	 */
	getOrCreateWriter(session: SessionRecord): SessionLogWriter {
		let writer = this.writers.get(session.sessionId);
		if (!writer) {
			writer = new SessionLogWriter(session.sessionId, session.projectId, this.stateDir);
			this.writers.set(session.sessionId, writer);
		}

		// Register output in session_outputs on first access (if not already registered)
		this.ensureOutputRegistered(session.sessionId);

		return writer;
	}

	/**
	 * Ensure session_log output is registered in session_outputs table.
	 * Safe to call multiple times - only registers once per session.
	 */
	private ensureOutputRegistered(sessionId: SessionId): void {
		if (!this.sessionOutputsRepo) return;
		if (this.registeredOutputs.has(sessionId)) return;

		// Check if already registered in DB
		const existing = this.sessionOutputsRepo.getOutputByKind(sessionId, 'session_log');
		if (existing) {
			this.registeredOutputs.add(sessionId);
			return;
		}

		// Register the session_log output
		try {
			this.sessionOutputsRepo.createOutput({
				sessionId,
				kind: 'session_log',
				storageRootKind: 'cp_state_dir',
				relativePath: `sessions/${sessionId}/events.jsonl`,
			});
			this.registeredOutputs.add(sessionId);

			log.info('session_log.output_registered', {
				message: 'Session log output registered',
				data: { sessionId },
			});
		} catch (err) {
			log.warn('session_log.output_register_failed', {
				message: 'Failed to register session log output',
				data: { sessionId, error: String(err) },
			});
		}
	}

	/**
	 * Get an existing writer for a session (does not create).
	 */
	getWriter(sessionId: SessionId): SessionLogWriter | undefined {
		return this.writers.get(sessionId);
	}

	/**
	 * Check if a session has an active writer.
	 */
	hasWriter(sessionId: SessionId): boolean {
		return this.writers.has(sessionId);
	}

	/**
	 * Append an event to a session's log.
	 * If the session doesn't have a writer, the event is silently dropped.
	 */
	appendEvent(sessionId: SessionId, kind: string, runId: RunId | undefined, data: unknown): void {
		const writer = this.writers.get(sessionId);
		if (!writer) return;
		writer.appendEvent(kind, runId, data);
	}

	/**
	 * Append an event to a session's log, creating a writer if needed.
	 */
	appendEventWithSession(
		session: SessionRecord,
		kind: string,
		runId: RunId | undefined,
		data: unknown,
	): void {
		const writer = this.getOrCreateWriter(session);
		writer.appendEvent(kind, runId, data);
	}

	/**
	 * Finalize a session's log and update session_outputs with final size.
	 * Called when a session is archived.
	 */
	finalizeSession(session: SessionRecord): SessionLogMetaV1 | undefined {
		const writer = this.writers.get(session.sessionId);
		if (!writer) {
			// No writer means no events were logged - nothing to finalize
			return undefined;
		}

		// Skip finalization if no events were logged
		if (writer.getEventCount() === 0) {
			this.writers.delete(session.sessionId);
			return undefined;
		}

		// Collect runtime info from session record for meta.json (CP-4e)
		const runtimeInfo = session.harness
			? {
					provider: session.harness.provider,
					continuationKeyPresent: !!session.harness.continuationKey,
					active: session.active,
					runtimeUpdatedAt: session.runtimeUpdatedAt,
				}
			: undefined;
		const meta = writer.finalize(session.createdAt, runtimeInfo);
		this.writers.delete(session.sessionId);

		// Update session_log output with final size, and register meta.json
		if (this.sessionOutputsRepo) {
			try {
				// Update session_log with final size (already registered via ensureOutputRegistered)
				const existingLog = this.sessionOutputsRepo.getOutputByKind(
					session.sessionId,
					'session_log',
				);
				if (existingLog) {
					this.sessionOutputsRepo.updateOutput(existingLog.outputId, {
						sizeBytes: writer.getEventsFileSize(),
					});
				}

				// Register meta.json (only created on finalize)
				this.sessionOutputsRepo.createOutput({
					sessionId: session.sessionId,
					kind: 'session_meta',
					storageRootKind: 'cp_state_dir',
					relativePath: `sessions/${session.sessionId}/meta.json`,
				});

				log.info('session_log.finalized_outputs', {
					message: 'Session log outputs finalized',
					data: { sessionId: session.sessionId },
				});
			} catch (err) {
				log.error('session_log.finalize_outputs_failed', {
					message: 'Failed to finalize session log outputs',
					data: { sessionId: session.sessionId, error: String(err) },
				});
			}
		}

		return meta;
	}

	/**
	 * Remove a writer without finalizing (e.g., when a session is deleted).
	 */
	removeWriter(sessionId: SessionId): void {
		this.writers.delete(sessionId);
	}

	/**
	 * Get statistics about active writers.
	 */
	getStats(): {
		activeWriters: number;
		totalEvents: number;
		sessionIds: SessionId[];
	} {
		let totalEvents = 0;
		const sessionIds: SessionId[] = [];

		for (const [sessionId, writer] of this.writers) {
			sessionIds.push(sessionId);
			totalEvents += writer.getEventCount();
		}

		return {
			activeWriters: this.writers.size,
			totalEvents,
			sessionIds,
		};
	}

	/**
	 * Recover writers for active sessions on startup.
	 * Scans the sessions directory for existing event logs and creates writers.
	 * Also ensures session_outputs are registered for recovered sessions.
	 */
	recoverActiveSessionLogs(activeSessions: SessionRecord[]): void {
		const sessionsDir = join(this.stateDir, 'sessions');
		if (!existsSync(sessionsDir)) return;

		for (const session of activeSessions) {
			const eventsPath = join(sessionsDir, session.sessionId, 'events.jsonl');

			if (existsSync(eventsPath)) {
				// Session has existing events - recover the writer
				const writer = new SessionLogWriter(session.sessionId, session.projectId, this.stateDir);
				writer.recoverFromFile();
				this.writers.set(session.sessionId, writer);

				// Ensure output is registered in session_outputs
				this.ensureOutputRegistered(session.sessionId);

				log.info('session_log.writer_recovered', {
					message: 'Recovered session log writer',
					data: {
						sessionId: session.sessionId,
						eventCount: writer.getEventCount(),
					},
				});
			}
		}

		if (this.writers.size > 0) {
			log.info('session_log.recovery_complete', {
				message: 'Session log recovery complete',
				data: { recoveredWriters: this.writers.size },
			});
		}
	}
}
