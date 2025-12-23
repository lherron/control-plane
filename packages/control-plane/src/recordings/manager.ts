import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import type { HookIngressMeta, HookPermissionResponse, ProjectId } from '@lherron/shared';
import { extractLastAssistantResponse } from '@lherron/shared';
import { atomicWriteJson, ensureDir } from '../fs.js';
import type { RecordingsRepository } from './repository.js';
import type { RecordingMetaV1, RecordingSummary, TapeEventV1 } from './types.js';

interface ActiveRecording {
	summary: RecordingSummary;
	seq: number;
	hookCounts: Record<string, number>;
}

export class RecordingsManager {
	private readonly activeByProject = new Map<ProjectId, ActiveRecording>();

	constructor(private readonly repo: RecordingsRepository) {}

	async load(): Promise<void> {
		await this.repo.load();
	}

	list(): RecordingSummary[] {
		return this.repo.list();
	}

	start(projectId: ProjectId, name: string): RecordingSummary {
		const existing = this.repo.getActiveForProject(projectId);
		if (existing) {
			throw new Error(`Recording already active for project ${projectId}: ${existing.recordingId}`);
		}

		const recordingId = randomUUID();
		const summary: RecordingSummary = {
			recordingId,
			projectId,
			name,
			startedAt: Date.now(),
			status: 'recording',
			eventCount: 0,
		};

		const dir = this.repo.recordingDir(recordingId);
		ensureDir(dir);
		// Ensure events file exists
		appendFileSync(this.repo.eventsPath(recordingId), '');

		this.repo.upsert(summary);
		this.activeByProject.set(projectId, { summary, seq: 0, hookCounts: {} });
		return summary;
	}

	stop(opts: { projectId?: ProjectId; recordingId?: string }): RecordingSummary {
		const active = this.resolveActive(opts);
		const now = Date.now();
		const stopped: RecordingSummary = {
			...active.summary,
			status: 'stopped',
			stoppedAt: now,
		};

		const meta: RecordingMetaV1 = {
			v: 1,
			...stopped,
			hookCounts: { ...active.hookCounts },
		};

		atomicWriteJson(this.repo.metaPath(stopped.recordingId), meta);
		this.repo.upsert(stopped);
		this.activeByProject.delete(stopped.projectId);
		return stopped;
	}

	isRecording(projectId: ProjectId): boolean {
		return this.activeByProject.has(projectId);
	}

	recordHookIngress(
		projectId: ProjectId,
		source: TapeEventV1['source'],
		meta: HookIngressMeta,
		hook: unknown,
	): void {
		const active = this.activeByProject.get(projectId);
		if (!active) return;

		const hookEventName = this.getHookEventName(hook);
		if (hookEventName) {
			active.hookCounts[hookEventName] = (active.hookCounts[hookEventName] ?? 0) + 1;
		}

		const tape: TapeEventV1 = {
			v: 1,
			seq: ++active.seq,
			capturedAt: Date.now(),
			source,
			meta,
			hook,
		};

		// If this is a Stop hook with transcript_path, capture the last assistant response at this moment.
		const derived = this.tryDeriveLastResponse(hook);
		if (derived) tape.derived = { lastResponse: derived };

		appendFileSync(this.repo.eventsPath(active.summary.recordingId), `${JSON.stringify(tape)}\n`);

		active.summary = { ...active.summary, eventCount: active.summary.eventCount + 1 };
		this.repo.upsert(active.summary);
	}

	recordPermissionResponse(
		projectId: ProjectId,
		source: TapeEventV1['source'],
		meta: HookIngressMeta,
		hook: unknown,
		resp: HookPermissionResponse,
		opts?: { capturedAt?: number },
	): void {
		const active = this.activeByProject.get(projectId);
		if (!active) return;

		const hookEventName = this.getHookEventName(hook);
		if (hookEventName) {
			active.hookCounts[hookEventName] = (active.hookCounts[hookEventName] ?? 0) + 1;
		}

		const tape: TapeEventV1 = {
			v: 1,
			seq: ++active.seq,
			capturedAt: opts?.capturedAt ?? Date.now(),
			source,
			meta,
			hook,
			permissionResponse: resp,
		};

		appendFileSync(this.repo.eventsPath(active.summary.recordingId), `${JSON.stringify(tape)}\n`);

		active.summary = { ...active.summary, eventCount: active.summary.eventCount + 1 };
		this.repo.upsert(active.summary);
	}

	private resolveActive(opts: { projectId?: ProjectId; recordingId?: string }): ActiveRecording {
		if (opts.projectId) {
			const rec = this.activeByProject.get(opts.projectId);
			if (!rec) throw new Error(`No active recording for project ${opts.projectId}`);
			return rec;
		}

		if (opts.recordingId) {
			const summary = this.repo.get(opts.recordingId);
			if (!summary) throw new Error(`Unknown recordingId: ${opts.recordingId}`);
			if (summary.status !== 'recording') {
				throw new Error(`Recording is not active: ${opts.recordingId}`);
			}
			const rec = this.activeByProject.get(summary.projectId);
			if (!rec) {
				throw new Error(`Recording is active in index but not in memory: ${opts.recordingId}`);
			}
			return rec;
		}

		throw new Error('projectId or recordingId required');
	}

	private getHookEventName(hook: unknown): string | undefined {
		if (!hook || typeof hook !== 'object') return undefined;
		const obj = hook as Record<string, unknown>;
		return typeof obj.hook_event_name === 'string' ? obj.hook_event_name : undefined;
	}

	private tryDeriveLastResponse(hook: unknown): string | undefined {
		if (!hook || typeof hook !== 'object') return undefined;
		const obj = hook as Record<string, unknown>;
		if (obj.hook_event_name !== 'Stop') return undefined;
		const transcriptPath =
			typeof obj.transcript_path === 'string' ? obj.transcript_path : undefined;
		if (!transcriptPath) return undefined;
		return extractLastAssistantResponse(transcriptPath);
	}
}
