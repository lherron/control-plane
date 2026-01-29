import type {
	ProjectConfig,
	Run,
	SessionRecord,
	WorkItemRosterMember,
	WorkItemRosterV1,
} from '@lherron/shared';
import type { IRunHistoryRepository, ISessionRepository } from './repository-interfaces.js';
import type { RunManager } from './run-manager.js';

const MAX_PRIOR_SESSIONS = 50;

export class ProjectRosterRoleConflictError extends Error {
	constructor(roleName: string) {
		super(`Duplicate roster roleName detected: ${roleName}`);
		this.name = 'ProjectRosterRoleConflictError';
	}
}

function assertUniqueRoleNames(members: WorkItemRosterMember[]): void {
	const seen = new Set<string>();
	for (const member of members) {
		if (seen.has(member.roleName)) {
			throw new ProjectRosterRoleConflictError(member.roleName);
		}
		seen.add(member.roleName);
	}
}

function normalizeRoster(roster: WorkItemRosterV1): WorkItemRosterV1 {
	assertUniqueRoleNames(roster.members);
	if (roster.coordinatorMemberId === null) return roster;
	return { ...roster, coordinatorMemberId: null };
}

export function createProjectRoster(now: number): WorkItemRosterV1 {
	return {
		v: 1,
		rev: 0,
		coordinatorMemberId: null,
		members: [],
		createdAt: now,
		updatedAt: now,
	};
}

export function bumpProjectRoster(roster: WorkItemRosterV1, now: number): WorkItemRosterV1 {
	return normalizeRoster({
		...roster,
		rev: roster.rev + 1,
		updatedAt: now,
	});
}

export function upsertProjectRosterMember(
	roster: WorkItemRosterV1,
	member: WorkItemRosterMember,
): WorkItemRosterV1 {
	const existingByRole = roster.members.find((item) => item.roleName === member.roleName);
	if (existingByRole && existingByRole.memberId !== member.memberId) {
		throw new ProjectRosterRoleConflictError(member.roleName);
	}

	const members = roster.members.some((item) => item.memberId === member.memberId)
		? roster.members.map((item) => (item.memberId === member.memberId ? member : item))
		: [...roster.members, member];

	return normalizeRoster({ ...roster, members });
}

export function applyProjectRosterMember(
	roster: WorkItemRosterV1,
	member: WorkItemRosterMember,
): WorkItemRosterV1 {
	const members = roster.members.map((existing) =>
		existing.memberId === member.memberId ? member : existing,
	);
	return normalizeRoster({ ...roster, members });
}

export function removeProjectRosterMember(
	roster: WorkItemRosterV1,
	memberId: string,
): { roster: WorkItemRosterV1; removed: WorkItemRosterMember | undefined } {
	const member = roster.members.find((m) => m.memberId === memberId);
	if (!member) {
		return { roster, removed: undefined };
	}
	const members = roster.members.filter((m) => m.memberId !== memberId);
	return { roster: normalizeRoster({ ...roster, members }), removed: member };
}

export function ensureProjectRosterMemberSession(options: {
	sessionRepo: ISessionRepository;
	project: ProjectConfig;
	member: WorkItemRosterMember;
	model?: WorkItemRosterMember['model'];
	backendKind?: WorkItemRosterMember['backendKind'];
	harness?: WorkItemRosterMember['harness'];
	agentTarget: string;
	policy: 'new' | 'resume-or-new';
}): { session: SessionRecord; member: WorkItemRosterMember; changed: boolean } {
	const { sessionRepo, project, member, model, backendKind, harness, agentTarget, policy } =
		options;

	const existingSessionId = member.session.activeSessionId ?? undefined;
	const existingSession =
		existingSessionId && policy !== 'new' ? sessionRepo.getSession(existingSessionId) : undefined;
	if (existingSession && existingSession.status === 'active') {
		return { session: existingSession, member, changed: false };
	}

	const effectiveBackendKind = backendKind ?? project.sessionBackend?.kind ?? 'asp';
	const session = sessionRepo.createSession({
		projectId: project.projectId,
		backendKind: effectiveBackendKind,
		name: `${member.persona} (${member.roleName})`,
		roleName: member.roleName,
		backend: {
			config: {
				aspTargetName: agentTarget,
				...(model ? { model } : {}),
				...(harness ? { harness } : {}),
			},
		},
	});

	const prior = member.session.activeSessionId
		? [...(member.session.priorSessionIds ?? []), member.session.activeSessionId]
		: (member.session.priorSessionIds ?? []);
	const cappedPrior = prior.slice(-MAX_PRIOR_SESSIONS);

	const updatedMember: WorkItemRosterMember = {
		...member,
		session: {
			activeSessionId: session.sessionId,
			...(cappedPrior.length > 0 ? { priorSessionIds: cappedPrior } : {}),
		},
		updatedAt: Date.now(),
		updatedBy: { kind: 'system', name: 'trigger' },
	};

	return { session, member: updatedMember, changed: true };
}

export function clearProjectRosterMemberSession(
	member: WorkItemRosterMember,
	now: number,
): { member: WorkItemRosterMember; previousSessionId: string | null } {
	const previousSessionId = member.session.activeSessionId ?? null;
	const prior = previousSessionId
		? [...(member.session.priorSessionIds ?? []), previousSessionId]
		: (member.session.priorSessionIds ?? []);
	const cappedPrior = prior.slice(-MAX_PRIOR_SESSIONS);

	const updatedMember: WorkItemRosterMember = {
		...member,
		session: {
			activeSessionId: null,
			...(cappedPrior.length > 0 ? { priorSessionIds: cappedPrior } : {}),
		},
		updatedAt: now,
		updatedBy: { kind: 'system', name: 'trigger' },
	};

	return { member: updatedMember, previousSessionId };
}

interface ProjectRosterViewDeps {
	runs: RunManager;
	runHistory?: IRunHistoryRepository;
	sessionRepo: ISessionRepository;
}

function getProjectRuns(deps: ProjectRosterViewDeps, projectId: string): Run[] {
	const runs: Run[] = [];

	const projectRuns = deps.runs.getRunSummaries(projectId);
	for (const run of projectRuns) {
		const fullRun = deps.runs.getRun(run.runId);
		if (fullRun) runs.push(fullRun);
	}

	if (deps.runHistory) {
		const historyRuns = deps.runHistory.listRunSummaries({ projectId });
		for (const run of historyRuns) {
			if (runs.some((existing) => existing.runId === run.runId)) continue;
			const detail = deps.runHistory.getRunDetail(run.runId);
			if (detail) {
				runs.push({
					runId: detail.runId,
					projectId: detail.projectId,
					sessionId: detail.sessionId,
					workItemId: detail.workItemId,
					kind: detail.kind,
					roleName: detail.roleName,
					agentId: detail.agentId,
					parentRunId: detail.parentRunId,
					workspaceId: detail.workspaceId,
					requiredLocks: detail.requiredLocks,
					lastHeartbeatAt: detail.lastHeartbeatAt,
					createdAt: detail.createdAt,
					completedAt: detail.completedAt,
					status: detail.status,
					input: {
						gatewayId: 'internal',
						conversation: { kind: 'terminal' },
						projectId: detail.projectId,
						ui: { gatewayId: 'internal', kind: 'stream', id: 'history' },
						content: detail.input?.content ?? '',
						receivedAt: detail.createdAt,
					},
					ui: { gatewayId: 'internal', kind: 'stream', id: 'history' },
				});
			}
		}
	}

	return runs;
}

export function buildProjectRosterView(
	deps: ProjectRosterViewDeps,
	projectId: string,
	roster: WorkItemRosterV1,
): {
	members: Array<{
		memberId: string;
		roleName: string;
		persona: string;
		agentTarget: string;
		state: WorkItemRosterMember['state'];
		model?: string;
		backendKind?: string;
		harness?: WorkItemRosterMember['harness'];
		createdAt: number;
		createdBy: WorkItemRosterMember['createdBy'];
		updatedAt?: number;
		updatedBy?: WorkItemRosterMember['updatedBy'];
		session: {
			activeSessionId: string | null;
			priorSessionIds?: string[];
			/** Harness continuation info (provider + whether key is present) */
			harness?: { provider: string; continuationKeyPresent: boolean };
			sessionStatus: string;
			lastActivityAt?: number;
		};
		run: {
			activeRunId?: string;
			activeRunStatus?: string;
			lastCompletedRunId?: string;
			lastOutcome?: string;
			awaitingPermission: boolean;
		};
	}>;
} {
	const runs = getProjectRuns(deps, projectId);
	const activeStatuses = new Set([
		'queued',
		'injecting',
		'running',
		'awaiting_permission',
		'launched',
	]);

	const members = roster.members.map((member) => {
		const sessionRecord = member.session.activeSessionId
			? deps.sessionRepo.getSession(member.session.activeSessionId)
			: undefined;
		const memberRuns = runs.filter((run) => run.agentId === member.memberId);
		const activeRun = memberRuns
			.filter((run) => activeStatuses.has(run.status))
			.sort((a, b) => b.createdAt - a.createdAt)[0];
		const lastCompleted = memberRuns
			.filter((run) => ['completed', 'failed', 'cancelled'].includes(run.status))
			.sort((a, b) => (b.completedAt ?? b.createdAt) - (a.completedAt ?? a.createdAt))[0];

		return {
			memberId: member.memberId,
			roleName: member.roleName,
			persona: member.persona,
			agentTarget: member.agentTarget,
			state: member.state,
			model: member.model,
			backendKind: member.backendKind,
			harness: member.harness,
			createdAt: member.createdAt,
			createdBy: member.createdBy,
			updatedAt: member.updatedAt,
			updatedBy: member.updatedBy,
			session: {
				activeSessionId: member.session.activeSessionId,
				priorSessionIds: member.session.priorSessionIds,
				harness: sessionRecord?.harness
					? {
							provider: sessionRecord.harness.provider,
							continuationKeyPresent: !!sessionRecord.harness.continuationKey,
						}
					: undefined,
				sessionStatus: sessionRecord?.status ?? 'missing',
				lastActivityAt: sessionRecord?.lastActivityAt,
			},
			run: {
				activeRunId: activeRun?.runId,
				activeRunStatus: activeRun?.status,
				lastCompletedRunId: lastCompleted?.runId,
				lastOutcome: lastCompleted?.status,
				awaitingPermission: activeRun?.status === 'awaiting_permission',
			},
		};
	});

	return { members };
}
