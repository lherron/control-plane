import type { ProjectId, RunDetail, SessionId } from '@lherron/shared';

export type BackfillBackend = 'pi' | 'agent-sdk';

export interface BackfillSource {
	backend: BackfillBackend;
	path: string;
	projectId: ProjectId;
	sessionId?: SessionId;
}

export interface NormalizedEvent {
	projectId: ProjectId;
	sessionId?: SessionId;
	ts: number;
	kind:
		| 'user_message'
		| 'assistant_message'
		| 'tool_start'
		| 'tool_end'
		| 'stop'
		| 'notice';
	toolUseId?: string;
	toolName?: string;
	toolInput?: unknown;
	toolOutput?: unknown;
	content?: string;
	isError?: boolean;
	raw?: unknown;
}

export interface RunSegment {
	projectId: ProjectId;
	sessionId?: SessionId;
	startedAt: number;
	completedAt?: number;
	events: NormalizedEvent[];
}

export interface BackfillOptions {
	source: BackfillSource;
	writeRuns: boolean;
	writeRecording: boolean;
	recordingName?: string;
	since?: number;
	dryRun?: boolean;
}

export interface BackfillResult {
	runsWritten: number;
	recordingsWritten: number;
	eventsRead: number;
	warnings: string[];
}

export interface RunAssemblerResult {
	runDetail: RunDetail;
	sourceEventCount: number;
}
