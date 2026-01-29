/**
 * SessionLogWriter: Streams session events to JSONL files.
 *
 * Each session has its own events.jsonl file in the sessions/<sessionId>/ directory.
 * Events are appended as they occur for crash resilience.
 * On session archive, a meta.json summary is written.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type {
	GhosttySurfaceId,
	HarnessProcessId,
	ProjectId,
	ProviderDomain,
	RunId,
	SessionId,
	TmuxPaneRef,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import { AsyncLineWriter } from './async-line-writer.js';
import { atomicWriteJson, ensureDir } from './fs.js';

const log = createLogger({ component: 'control-plane' });

// =============================================================================
// Types
// =============================================================================

/** Version 1 session log event format */
export interface SessionLogEventV1 {
	v: 1;
	seq: number;
	ts: number;
	kind: string;
	sessionId: SessionId;
	projectId: ProjectId;
	runId?: RunId;
	data: unknown;
}

/** Version 1 session log metadata format */
export interface SessionLogMetaV1 {
	v: 1;
	sessionId: SessionId;
	projectId: ProjectId;
	startedAt: number;
	finalizedAt: number;
	eventCount: number;
	runCount: number;
	eventCounts: Record<string, number>;
	/** Runtime info captured at finalization (CP-4e) */
	runtime?: {
		/** Provider domain for harness continuation */
		provider?: ProviderDomain;
		/** Whether a continuation key was present */
		continuationKeyPresent?: boolean;
		/** Last active runtime bindings at finalization */
		lastActiveBindings?: {
			harnessProcessId?: HarnessProcessId;
			tmuxPane?: TmuxPaneRef;
			ghosttySurfaceId?: GhosttySurfaceId;
		};
		/** Timestamp of last runtime binding update */
		runtimeUpdatedAt?: number;
	};
}

// =============================================================================
// SessionLogWriter Class
// =============================================================================

export class SessionLogWriter {
	private seq = 0;
	private eventCounts: Record<string, number> = {};
	private runIds = new Set<RunId>();
	private initialized = false;
	private writer?: AsyncLineWriter;
	private bytesWritten = 0;

	constructor(
		readonly sessionId: SessionId,
		readonly projectId: ProjectId,
		private readonly stateDir: string,
		initialSeq?: number,
	) {
		if (initialSeq !== undefined) {
			this.seq = initialSeq;
		}
	}

	private sessionDir(): string {
		return join(this.stateDir, 'sessions', this.sessionId);
	}

	eventsPath(): string {
		return join(this.sessionDir(), 'events.jsonl');
	}

	metaPath(): string {
		return join(this.sessionDir(), 'meta.json');
	}

	/**
	 * Initialize the writer by ensuring the directory and events file exist.
	 * This is called lazily on first event write.
	 */
	private ensureInitialized(): void {
		if (this.initialized) return;

		const dir = this.sessionDir();
		ensureDir(dir);

		this.writer = new AsyncLineWriter(this.eventsPath());
		this.writer.touch();

		this.initialized = true;
	}

	/**
	 * Append an event to the session log.
	 */
	appendEvent(kind: string, runId: RunId | undefined, data: unknown): void {
		this.ensureInitialized();

		if (runId) {
			this.runIds.add(runId);
		}
		this.eventCounts[kind] = (this.eventCounts[kind] ?? 0) + 1;

		const event: SessionLogEventV1 = {
			v: 1,
			seq: ++this.seq,
			ts: Date.now(),
			kind,
			sessionId: this.sessionId,
			projectId: this.projectId,
			runId,
			data,
		};

		const line = `${JSON.stringify(event)}\n`;
		this.bytesWritten += Buffer.byteLength(line);
		this.writer?.append(line);
	}

	/**
	 * Finalize the session log by writing metadata.
	 * Returns the metadata for registration in session_outputs.
	 *
	 * @param startedAt - When the session was created
	 * @param runtimeInfo - Optional runtime binding info from session record (CP-4e)
	 */
	finalize(
		startedAt: number,
		runtimeInfo?: {
			provider?: ProviderDomain;
			continuationKeyPresent?: boolean;
			active?: {
				harnessProcessId?: HarnessProcessId;
				tmuxPane?: TmuxPaneRef;
				ghosttySurfaceId?: GhosttySurfaceId;
			};
			runtimeUpdatedAt?: number;
		},
	): SessionLogMetaV1 {
		this.ensureInitialized();

		const meta: SessionLogMetaV1 = {
			v: 1,
			sessionId: this.sessionId,
			projectId: this.projectId,
			startedAt,
			finalizedAt: Date.now(),
			eventCount: this.seq,
			runCount: this.runIds.size,
			eventCounts: { ...this.eventCounts },
		};

		// Add runtime info if provided (CP-4e)
		if (runtimeInfo) {
			meta.runtime = {
				provider: runtimeInfo.provider,
				continuationKeyPresent: runtimeInfo.continuationKeyPresent,
				runtimeUpdatedAt: runtimeInfo.runtimeUpdatedAt,
			};
			if (runtimeInfo.active) {
				meta.runtime.lastActiveBindings = {
					harnessProcessId: runtimeInfo.active.harnessProcessId,
					tmuxPane: runtimeInfo.active.tmuxPane,
					ghosttySurfaceId: runtimeInfo.active.ghosttySurfaceId,
				};
			}
		}

		atomicWriteJson(this.metaPath(), meta);
		this.writer?.close();
		void this.writer?.flush();

		log.info('session_log.finalized', {
			message: 'Session log finalized',
			data: {
				sessionId: this.sessionId,
				eventCount: meta.eventCount,
				runCount: meta.runCount,
			},
		});

		return meta;
	}

	/**
	 * Get the current event count.
	 */
	getEventCount(): number {
		return this.seq;
	}

	/**
	 * Get the current run count.
	 */
	getRunCount(): number {
		return this.runIds.size;
	}

	/**
	 * Get the events file size in bytes.
	 */
	getEventsFileSize(): number {
		if (this.bytesWritten > 0) return this.bytesWritten;
		try {
			return statSync(this.eventsPath()).size;
		} catch {
			return 0;
		}
	}

	/**
	 * Recover state from existing events file.
	 * Called when loading an existing writer.
	 */
	recoverFromFile(): void {
		const eventsPath = this.eventsPath();
		if (!existsSync(eventsPath)) {
			this.initialized = true;
			return;
		}

		try {
			const content = readFileSync(eventsPath, 'utf-8');
			this.bytesWritten = Buffer.byteLength(content);
			const lines = content.trim().split('\n').filter(Boolean);

			for (const line of lines) {
				try {
					const event = JSON.parse(line) as SessionLogEventV1;
					this.seq = Math.max(this.seq, event.seq);
					this.eventCounts[event.kind] = (this.eventCounts[event.kind] ?? 0) + 1;
					if (event.runId) {
						this.runIds.add(event.runId);
					}
				} catch {
					// Skip malformed lines
				}
			}

			log.info('session_log.recovered', {
				message: 'Session log state recovered from file',
				data: {
					sessionId: this.sessionId,
					seq: this.seq,
					eventCount: lines.length,
				},
			});
		} catch (err) {
			log.warn('session_log.recover_failed', {
				message: 'Failed to recover session log state',
				data: { sessionId: this.sessionId, error: String(err) },
			});
		}

		this.initialized = true;
	}
}
