import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectId } from '@lherron/shared';
import { atomicWriteJson, ensureDir } from '../fs.js';
import type { IRecordingsRepository, RecordingIndexFileV1, RecordingSummary } from './types.js';

export class RecordingsRepository implements IRecordingsRepository {
	private index: RecordingIndexFileV1 = { v: 1, recordings: [] };

	constructor(private readonly stateDir: string) {}

	private baseDir(): string {
		return join(this.stateDir, 'recordings');
	}

	private indexPath(): string {
		return join(this.baseDir(), 'index.json');
	}

	recordingDir(recordingId: string): string {
		return join(this.baseDir(), recordingId);
	}

	metaPath(recordingId: string): string {
		return join(this.recordingDir(recordingId), 'meta.json');
	}

	eventsPath(recordingId: string): string {
		return join(this.recordingDir(recordingId), 'events.jsonl');
	}

	async load(): Promise<void> {
		ensureDir(this.baseDir());
		if (!existsSync(this.indexPath())) return;
		const raw = JSON.parse(readFileSync(this.indexPath(), 'utf-8')) as RecordingIndexFileV1;
		if (raw && raw.v === 1 && Array.isArray(raw.recordings)) {
			this.index = raw;
		}
	}

	list(): RecordingSummary[] {
		return [...this.index.recordings].sort((a, b) => b.startedAt - a.startedAt);
	}

	get(recordingId: string): RecordingSummary | undefined {
		return this.index.recordings.find((r) => r.recordingId === recordingId);
	}

	getActiveForSpace(projectId: ProjectId): RecordingSummary | undefined {
		return this.index.recordings.find((r) => r.projectId === projectId && r.status === 'recording');
	}

	upsert(summary: RecordingSummary): RecordingSummary {
		const idx = this.index.recordings.findIndex((r) => r.recordingId === summary.recordingId);
		if (idx >= 0) {
			this.index.recordings[idx] = summary;
		} else {
			this.index.recordings.push(summary);
		}
		this.persist();
		return summary;
	}

	private persist(): void {
		atomicWriteJson(this.indexPath(), this.index);
	}
}
