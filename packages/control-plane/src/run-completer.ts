import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ProjectId, Run, RunId, SessionBackend, SessionId } from '@lherron/shared';
import { createLogger, extractLastAssistantResponse } from '@lherron/shared';
import type { EmitEvent } from './hook-event-handler.js';
import type { IRunOutputsRepository } from './repository-interfaces.js';
import { truncateText } from './run-text.js';

const log = createLogger({ component: 'control-plane' });

const MAX_RESPONSE_BYTES = Number.parseInt(process.env.CP_RUN_RESPONSE_MAX_BYTES || '131072', 10);

/** Known storage root kinds and their path suffixes relative to stateDir */
const STORAGE_ROOTS = {
	cp_transcripts_dir: 'transcripts',
	cp_media_dir: 'media',
	cp_recordings_dir: 'recordings',
	cp_state_dir: '', // Must be last since it matches everything under stateDir
} as const;

export class RunCompleter {
	constructor(
		private readonly deps: {
			session: SessionBackend;
			runOutputs: IRunOutputsRepository;
			stateDir: string;
			emitEvent: EmitEvent;
			setStatus: (projectId: ProjectId, runId: string, status: Run['status']) => void;
			/** Session log manager for accessing session events paths */
			getSessionEventsPath?: (sessionId: SessionId) => string | undefined;
		},
	) {}

	/**
	 * Try to find a storage root that contains the given absolute path.
	 * Returns the storage root kind and resolved root path, or null if not under any known root.
	 */
	private findStorageRoot(absolutePath: string): { kind: string; rootPath: string } | null {
		// Check each storage root in order (more specific roots first)
		for (const [kind, suffix] of Object.entries(STORAGE_ROOTS)) {
			const rootPath = suffix ? join(this.deps.stateDir, suffix) : this.deps.stateDir;
			const relativePath = relative(rootPath, absolutePath);

			// If the path is under this root (doesn't start with .. or /)
			if (!relativePath.startsWith('..') && !relativePath.startsWith('/')) {
				return { kind, rootPath };
			}
		}

		return null;
	}

	/**
	 * Register a run output artifact in the database.
	 * Only works for paths under known storage roots.
	 */
	private registerOutput(options: {
		runId: RunId;
		kind: string;
		absolutePath: string;
		storageRootKind: string;
		storageRootPath: string;
	}): void {
		const { runId, kind, absolutePath, storageRootKind, storageRootPath } = options;

		// Calculate relative path from storage root
		const relativePath = relative(storageRootPath, absolutePath);

		// Ensure path is actually under the storage root (no ..)
		if (relativePath.startsWith('..') || relativePath.startsWith('/')) {
			log.debug('run_output.path_outside_root', {
				message: 'Path is outside storage root, skipping registration',
				trace: { runId },
				data: { absolutePath, storageRootKind },
			});
			return;
		}

		try {
			this.deps.runOutputs.createOutput({
				runId,
				kind,
				storageRootKind,
				relativePath,
			});
			log.info('run_output.registered', {
				message: 'Registered run output',
				trace: { runId },
				data: { kind, storageRootKind, relativePath },
			});
		} catch (error) {
			log.warn('run_output.registration_failed', {
				message: 'Failed to register run output',
				trace: { runId },
				data: { kind, error: String(error) },
			});
		}
	}

	async complete(options: {
		projectId: ProjectId;
		run: Run;
		hook: Record<string, unknown>;
		sessionId?: SessionId;
		turnId?: string;
	}): Promise<{ output: string; sdkSessionId?: string }> {
		const { projectId, run, hook, sessionId, turnId } = options;
		const transcriptPath =
			typeof hook.transcript_path === 'string' ? hook.transcript_path : undefined;
		const lastResponse = typeof hook.last_response === 'string' ? hook.last_response : undefined;
		const diffPath = typeof hook.diff_path === 'string' ? hook.diff_path : undefined;
		const eventsPath = typeof hook.events_path === 'string' ? hook.events_path : undefined;

		let sdkSessionId: string | undefined;
		try {
			const status = await this.deps.session.status(projectId, sessionId);
			sdkSessionId = status.sdkSessionId;
		} catch {
			// Ignore - sdkSessionId will be undefined
		}
		if (sdkSessionId) {
			log.info('run.sdk-session', {
				message: 'Resolved SDK session id for run',
				trace: { projectId, runId: run.runId, sessionId },
				data: { sdkSessionId },
			});
		}

		let output: string;
		if (transcriptPath) {
			output = extractLastAssistantResponse(transcriptPath);

			// Register transcript as run output if under a known storage root
			const storageRoot = this.findStorageRoot(transcriptPath);
			if (storageRoot) {
				this.registerOutput({
					runId: run.runId,
					kind: 'transcript',
					absolutePath: transcriptPath,
					storageRootKind: storageRoot.kind,
					storageRootPath: storageRoot.rootPath,
				});
			}
		} else if (lastResponse) {
			output = lastResponse;
		} else {
			output = '[completed]';
		}

		// Register events.jsonl as run output
		// Try hook-provided events_path first, then session events path
		const resolvedEventsPath =
			eventsPath ?? (sessionId ? this.deps.getSessionEventsPath?.(sessionId) : undefined);
		if (resolvedEventsPath && existsSync(resolvedEventsPath)) {
			const storageRoot = this.findStorageRoot(resolvedEventsPath);
			if (storageRoot) {
				this.registerOutput({
					runId: run.runId,
					kind: 'events',
					absolutePath: resolvedEventsPath,
					storageRootKind: storageRoot.kind,
					storageRootPath: storageRoot.rootPath,
				});
			}
		}

		// Register diff output if provided by hook
		if (diffPath && existsSync(diffPath)) {
			const storageRoot = this.findStorageRoot(diffPath);
			if (storageRoot) {
				this.registerOutput({
					runId: run.runId,
					kind: 'diff',
					absolutePath: diffPath,
					storageRootKind: storageRoot.kind,
					storageRootPath: storageRoot.rootPath,
				});
			}
		}

		const now = Date.now();
		this.deps.setStatus(projectId, run.runId, 'completed');
		run.completedAt = now;

		if (output !== '[completed]') {
			const response = truncateText(output, MAX_RESPONSE_BYTES);
			run.finalOutput = response.value;
			run.finalOutputTruncated = response.truncated;
		}

		if (output !== '[completed]') {
			const assistantMessageId = randomUUID();
			this.deps.emitEvent(
				projectId,
				{
					type: 'message_start',
					messageId: assistantMessageId,
					message: {
						role: 'assistant',
						content: output,
					},
				},
				run.runId,
				sessionId,
			);
			this.deps.emitEvent(
				projectId,
				{
					type: 'message_end',
					messageId: assistantMessageId,
					message: {
						role: 'assistant',
						content: output,
					},
				},
				run.runId,
				sessionId,
			);
		}

		this.deps.emitEvent(
			projectId,
			{
				type: 'turn_end',
				turnId,
			},
			run.runId,
			sessionId,
		);

		this.deps.emitEvent(
			projectId,
			{
				type: 'agent_end',
				sessionId: sessionId ?? run.runId,
				sdkSessionId,
				reason: 'completed',
			},
			run.runId,
			sessionId,
		);

		this.deps.emitEvent(
			projectId,
			{
				type: 'run_completed',
				runId: run.runId,
				projectId,
				completedAt: now,
				...(output !== '[completed]' && { finalOutput: output }),
				...(sdkSessionId && { sdkSessionId }),
			},
			run.runId,
			sessionId,
		);

		return { output, sdkSessionId };
	}
}
