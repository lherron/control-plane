import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type {
	ProjectId,
	RunDetail,
	RunId,
	RunStatus,
	RunSummary,
	SessionId,
} from '@lherron/shared';
import { atomicWriteJson, ensureDir } from './fs.js';

export interface RunHistoryOptions {
	maxRuns: number;
}

interface RunHistoryIndexEntry {
	runId: RunId;
	projectId: ProjectId;
	sessionId?: SessionId;
	status: RunStatus;
	createdAt: number;
	completedAt?: number;
	inputPreview?: string;
}

interface RunHistoryIndex {
	v: 1;
	runs: RunHistoryIndexEntry[];
}

export class RunHistoryRepository {
	private index: RunHistoryIndexEntry[] = [];

	constructor(
		private readonly stateDir: string,
		private readonly options: RunHistoryOptions,
	) {}

	private runsDir(): string {
		return join(this.stateDir, 'runs');
	}

	private indexPath(): string {
		return join(this.runsDir(), 'index.json');
	}

	private runPath(runId: RunId): string {
		return join(this.runsDir(), `${runId}.json`);
	}

	async load(): Promise<void> {
		ensureDir(this.runsDir());
		if (!existsSync(this.indexPath())) return;

		try {
			const raw = JSON.parse(readFileSync(this.indexPath(), 'utf-8')) as RunHistoryIndex;
			if (raw.v === 1 && Array.isArray(raw.runs)) {
				this.index = raw.runs;
			}
		} catch (err) {
			console.error('[RunHistoryRepository] Failed to load index:', err);
			this.index = [];
		}
	}

	getRunDetail(runId: RunId): RunDetail | undefined {
		const path = this.runPath(runId);
		if (!existsSync(path)) return undefined;
		try {
			const raw = JSON.parse(readFileSync(path, 'utf-8')) as RunDetail;
			return raw;
		} catch (err) {
			console.error('[RunHistoryRepository] Failed to read run detail:', err);
			return undefined;
		}
	}

	listRunSummaries(
		options: {
			projectId?: ProjectId;
			sessionId?: SessionId;
			status?: RunStatus;
			limit?: number;
		} = {},
	): RunSummary[] {
		const entries = this.listIndexEntries(options);
		return entries.map((entry) => ({
			runId: entry.runId,
			sessionId: entry.sessionId,
			status: entry.status as RunSummary['status'],
			createdAt: entry.createdAt,
			completedAt: entry.completedAt,
			inputPreview: entry.inputPreview,
		}));
	}

	listIndexEntries(
		options: {
			projectId?: ProjectId;
			sessionId?: SessionId;
			status?: RunStatus;
			limit?: number;
		} = {},
	): RunHistoryIndexEntry[] {
		const { projectId, sessionId, status, limit } = options;
		let entries = this.index;
		if (projectId) entries = entries.filter((e) => e.projectId === projectId);
		if (sessionId) entries = entries.filter((e) => e.sessionId === sessionId);
		if (status) entries = entries.filter((e) => e.status === status);

		entries = [...entries].sort((a, b) => b.createdAt - a.createdAt);
		if (limit && limit > 0) entries = entries.slice(0, limit);
		return entries;
	}

	saveRunDetail(detail: RunDetail): void {
		if (this.options.maxRuns <= 0) return;
		ensureDir(this.runsDir());
		atomicWriteJson(this.runPath(detail.runId), detail);

		const preview = detail.input.content.slice(0, 100);
		const existingIndex = this.index.findIndex((entry) => entry.runId === detail.runId);
		const nextEntry: RunHistoryIndexEntry = {
			runId: detail.runId,
			projectId: detail.projectId,
			sessionId: detail.sessionId,
			status: detail.status,
			createdAt: detail.createdAt,
			completedAt: detail.completedAt,
			inputPreview: preview,
		};

		if (existingIndex >= 0) {
			this.index[existingIndex] = nextEntry;
		} else {
			this.index.push(nextEntry);
		}

		this.prune();
		this.persistIndex();
	}

	private persistIndex(): void {
		atomicWriteJson(this.indexPath(), { v: 1, runs: this.index });
	}

	private prune(): void {
		if (this.index.length <= this.options.maxRuns) return;
		const sorted = [...this.index].sort((a, b) => b.createdAt - a.createdAt);
		const keep = sorted.slice(0, this.options.maxRuns);
		const keepIds = new Set(keep.map((entry) => entry.runId));

		for (const entry of this.index) {
			if (!keepIds.has(entry.runId)) {
				try {
					unlinkSync(this.runPath(entry.runId));
				} catch (err) {
					console.error('[RunHistoryRepository] Failed to prune run file:', err);
				}
			}
		}

		this.index = keep;
	}
}
