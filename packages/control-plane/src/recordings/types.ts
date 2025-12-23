import type { HookIngressMeta, HookPermissionResponse, ProjectId } from '@lherron/shared';

export type RecordingStatus = 'recording' | 'stopped';

export interface RecordingSummary {
	recordingId: string;
	projectId: ProjectId;
	name: string;
	startedAt: number;
	stoppedAt?: number;
	status: RecordingStatus;
	eventCount: number;
}

export interface RecordingMetaV1 extends RecordingSummary {
	v: 1;
	hookCounts: Record<string, number>;
}

export interface RecordingIndexFileV1 {
	v: 1;
	recordings: RecordingSummary[];
}

export interface TapeEventV1 {
	v: 1;
	seq: number;
	capturedAt: number;
	source: '/hooks/event' | '/hooks/permission' | 'sdk' | 'pi';
	meta: HookIngressMeta;
	hook: unknown;
	permissionResponse?: HookPermissionResponse;
	derived?: { lastResponse?: string };
}
