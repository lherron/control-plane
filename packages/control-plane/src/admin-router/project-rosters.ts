import { randomUUID } from 'node:crypto';
import type { WorkItemRosterMember } from '@lherron/shared';
import type { Router } from 'express';
import { z } from 'zod';
import {
	ProjectRosterRoleConflictError,
	applyProjectRosterMember,
	buildProjectRosterView,
	bumpProjectRoster,
	clearProjectRosterMemberSession,
	ensureProjectRosterMemberSession,
	upsertProjectRosterMember,
} from '../project-roster.js';
import { type AdminRouterDeps, handleValidationError, log } from './shared.js';

class ProjectRosterMemberNotFoundError extends Error {
	constructor(roleName: string) {
		super(`Roster member not found for role: ${roleName}`);
		this.name = 'ProjectRosterMemberNotFoundError';
	}
}

class ProjectRosterMemberNotActiveError extends Error {
	constructor(roleName: string) {
		super(`Roster member not active: ${roleName}`);
		this.name = 'ProjectRosterMemberNotActiveError';
	}
}

const RoleMemberConfigSchema = z.object({
	persona: z.string().optional(),
	agentTarget: z.string().optional(),
	model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5']).optional(),
	backendKind: z.enum(['asp', 'mock', 'playback']).optional(),
	state: z.enum(['active', 'paused', 'retired']).optional(),
});

const EnsureRoleSchema = z.object({
	persona: z.string().optional(),
	agentTarget: z.string().optional(),
	model: z.enum(['haiku', 'sonnet', 'opus', 'opus-4-5']).optional(),
	backendKind: z.enum(['asp', 'mock', 'playback']).optional(),
});

const RunAttachmentSchema = z.object({
	kind: z.enum(['url', 'file']),
	url: z.string().optional(),
	filename: z.string().optional(),
	contentType: z.string().optional(),
	sizeBytes: z.number().int().nonnegative().optional(),
	sha256: z.string().optional(),
});

const RosterTurnSchema = z.object({
	kind: z.string().optional(),
	prompt: z.string(),
	parentRunId: z.string().optional(),
	workspaceId: z.string().optional(),
	session: z
		.object({
			policy: z.enum(['new', 'resume-or-new']).optional(),
		})
		.optional(),
	metadata: z.record(z.string()).optional(),
	attachments: z.array(RunAttachmentSchema).optional(),
	env: z.record(z.string()).optional(),
});

const AskProjectSchema = z.object({
	prompt: z.string(),
	roleName: z.string().optional(),
	kind: z.string().optional(),
	session: z
		.object({
			policy: z.enum(['new', 'resume-or-new']).optional(),
		})
		.optional(),
	ensureRole: EnsureRoleSchema.optional(),
	attachments: z.array(RunAttachmentSchema).optional(),
	metadata: z.record(z.string()).optional(),
	env: z.record(z.string()).optional(),
});

export function registerAdminProjectRosterRoutes(router: Router, deps: AdminRouterDeps): void {
	router.get('/projects/:projectId/roster', (req, res) => {
		if (!deps.projectRosters) {
			return res.status(503).json({ error: 'Project roster storage not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const roster = deps.projectRosters.getRoster(projectId);
		const view = roster
			? buildProjectRosterView(
					{ runs: deps.runs, runHistory: deps.runHistory, sessionRepo: deps.sessionRepo },
					projectId,
					roster,
				)
			: { members: [] };

		return res.json({ roster, view });
	});

	router.put('/projects/:projectId/roster/roles/:roleName', (req, res) => {
		if (!deps.projectRosters) {
			return res.status(503).json({ error: 'Project roster storage not available' });
		}

		const { projectId, roleName } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = RoleMemberConfigSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { persona, agentTarget, model, backendKind, state } = parseResult.data;
		const now = Date.now();

		try {
			const result = deps.projectRosters.withRoster(
				projectId,
				{ createIfMissing: true, now },
				(roster) => {
					const existing = roster.members.find((member) => member.roleName === roleName);
					let member: WorkItemRosterMember;
					let created = false;

					if (existing) {
						member = {
							...existing,
							persona: persona ?? existing.persona,
							agentTarget: agentTarget ?? existing.agentTarget,
							...(model !== undefined ? { model } : {}),
							...(backendKind !== undefined ? { backendKind } : {}),
							state: state ?? existing.state,
							updatedAt: now,
							updatedBy: { kind: 'system', name: 'trigger' },
						};
					} else {
						created = true;
						member = {
							memberId: randomUUID(),
							roleName,
							persona: persona ?? roleName,
							agentTarget: agentTarget ?? roleName,
							...(model ? { model } : {}),
							...(backendKind ? { backendKind } : {}),
							session: { activeSessionId: null },
							state: state ?? 'active',
							createdAt: now,
							createdBy: { kind: 'system', name: 'trigger' },
						};
					}

					const updatedRoster = bumpProjectRoster(upsertProjectRosterMember(roster, member), now);

					return { roster: updatedRoster, value: { member, created } };
				},
			);

			if (!result) {
				return res.status(404).json({ error: 'Project roster not found' });
			}

			return res.status(200).json({
				created: result.value.created,
				roster: result.roster,
				member: result.value.member,
			});
		} catch (error) {
			if (error instanceof ProjectRosterRoleConflictError) {
				return res.status(409).json({ error: error.message });
			}
			log.error('admin.project-roster.upsert.failed', {
				message: 'Failed to upsert project roster member',
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { projectId, roleName },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to upsert roster member',
			});
		}
	});

	router.delete('/projects/:projectId/roster/roles/:roleName/session', (req, res) => {
		if (!deps.projectRosters) {
			return res.status(503).json({ error: 'Project roster storage not available' });
		}

		const { projectId, roleName } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const now = Date.now();

		try {
			const result = deps.projectRosters.withRoster(
				projectId,
				{ createIfMissing: false, now },
				(roster) => {
					const member = roster.members.find((item) => item.roleName === roleName);
					if (!member) {
						throw new ProjectRosterMemberNotFoundError(roleName);
					}

					const cleared = clearProjectRosterMemberSession(member, now);
					const updatedRoster = bumpProjectRoster(
						applyProjectRosterMember(roster, cleared.member),
						now,
					);

					return {
						roster: updatedRoster,
						value: {
							member: cleared.member,
							previousSessionId: cleared.previousSessionId,
						},
					};
				},
			);

			if (!result) {
				return res.status(404).json({ error: 'Roster member not found' });
			}

			return res.status(200).json({
				roleName,
				memberId: result.value.member.memberId,
				cleared: true,
				previousSessionId: result.value.previousSessionId,
				roster: result.roster,
			});
		} catch (error) {
			if (error instanceof ProjectRosterMemberNotFoundError) {
				return res.status(404).json({ error: error.message });
			}
			if (error instanceof ProjectRosterRoleConflictError) {
				return res.status(409).json({ error: error.message });
			}
			log.error('admin.project-roster.session.clear.failed', {
				message: 'Failed to clear roster member session',
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { projectId, roleName },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to clear session',
			});
		}
	});

	router.post('/projects/:projectId/roster/roles/:roleName/turn', async (req, res) => {
		if (!deps.projectRosters) {
			return res.status(503).json({ error: 'Project roster storage not available' });
		}

		const { projectId, roleName } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = RosterTurnSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const {
			kind,
			prompt,
			parentRunId,
			workspaceId,
			session: sessionReq,
			metadata,
			attachments,
			env,
		} = parseResult.data;
		const sessionPolicy = sessionReq?.policy ?? 'resume-or-new';
		const now = Date.now();

		try {
			const result = deps.projectRosters.withRoster(
				projectId,
				{ createIfMissing: false, now },
				(roster) => {
					const member = roster.members.find((item) => item.roleName === roleName);
					if (!member) {
						throw new ProjectRosterMemberNotFoundError(roleName);
					}
					if (member.state !== 'active') {
						throw new ProjectRosterMemberNotActiveError(roleName);
					}

					const ensured = ensureProjectRosterMemberSession({
						sessionRepo: deps.sessionRepo,
						project,
						member,
						model: member.model,
						backendKind: member.backendKind,
						agentTarget: member.agentTarget,
						policy: sessionPolicy,
					});

					const updatedRoster = ensured.changed
						? bumpProjectRoster(applyProjectRosterMember(roster, ensured.member), now)
						: roster;

					return {
						roster: updatedRoster,
						value: { member: ensured.member, session: ensured.session },
					};
				},
			);

			if (!result) {
				return res.status(404).json({ error: 'Roster member not found' });
			}

			const effectiveKind = kind ?? 'ask';
			const effectiveWorkspaceId = workspaceId ?? projectId;
			const sessionRecord = result.value.session;

			const normalizedInput = {
				gatewayId: 'internal',
				conversation: { kind: 'terminal' as const },
				projectId,
				ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'project-roster' },
				content: prompt,
				attachments,
				env,
				metadata: {
					...(metadata ?? {}),
					sessionId: sessionRecord.sessionId,
					roleName,
					kind: effectiveKind,
					workspaceId: effectiveWorkspaceId,
					agentId: result.value.member.memberId,
					...(parentRunId ? { parentRunId } : {}),
					mode: 'detached',
					origin: metadata?.origin ?? 'project-roster',
				},
				receivedAt: Date.now(),
			};

			const run = deps.runs.enqueue(normalizedInput);
			return res.status(201).json({
				runId: run.runId,
				sessionId: sessionRecord.sessionId,
				status: run.status,
				projectId,
				roleName,
				memberId: result.value.member.memberId,
				kind: effectiveKind,
				workspaceId: effectiveWorkspaceId,
			});
		} catch (error) {
			if (error instanceof ProjectRosterMemberNotFoundError) {
				return res.status(404).json({ error: error.message });
			}
			if (error instanceof ProjectRosterMemberNotActiveError) {
				return res.status(400).json({ error: error.message });
			}
			if (error instanceof ProjectRosterRoleConflictError) {
				return res.status(409).json({ error: error.message });
			}
			log.error('admin.project-roster.turn.failed', {
				message: 'Failed to run project roster turn',
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { projectId, roleName },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to start run',
			});
		}
	});

	router.post('/projects/:projectId/ask', async (req, res) => {
		if (!deps.projectRosters) {
			return res.status(503).json({ error: 'Project roster storage not available' });
		}

		const { projectId } = req.params;
		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const parseResult = AskProjectSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const {
			prompt,
			roleName: requestedRoleName,
			kind,
			session: sessionReq,
			ensureRole,
			attachments,
			metadata,
			env,
		} = parseResult.data;

		const roleName = requestedRoleName ?? 'oracle';
		const sessionPolicy = sessionReq?.policy ?? 'resume-or-new';
		const now = Date.now();

		try {
			const result = deps.projectRosters.withRoster(
				projectId,
				{ createIfMissing: true, now },
				(roster, createdRoster) => {
					let member = roster.members.find((item) => item.roleName === roleName);
					let rosterChanged = false;
					let updatedRoster = roster;

					if (!member) {
						const persona = ensureRole?.persona ?? roleName;
						const agentTarget = ensureRole?.agentTarget ?? roleName;
						member = {
							memberId: randomUUID(),
							roleName,
							persona,
							agentTarget,
							...(ensureRole?.model ? { model: ensureRole.model } : {}),
							...(ensureRole?.backendKind ? { backendKind: ensureRole.backendKind } : {}),
							session: { activeSessionId: null },
							state: 'active',
							createdAt: now,
							createdBy: { kind: 'system', name: 'trigger' },
						};
						updatedRoster = upsertProjectRosterMember(updatedRoster, member);
						rosterChanged = true;
					}

					if (member.state !== 'active') {
						throw new ProjectRosterMemberNotActiveError(roleName);
					}

					const ensured = ensureProjectRosterMemberSession({
						sessionRepo: deps.sessionRepo,
						project,
						member,
						model: member.model,
						backendKind: member.backendKind,
						agentTarget: member.agentTarget,
						policy: sessionPolicy,
					});

					if (ensured.changed) {
						updatedRoster = applyProjectRosterMember(updatedRoster, ensured.member);
						rosterChanged = true;
					}

					if (rosterChanged || createdRoster) {
						updatedRoster = bumpProjectRoster(updatedRoster, now);
					}

					return {
						roster: updatedRoster,
						value: { member: ensured.member, session: ensured.session },
					};
				},
			);

			if (!result) {
				return res.status(404).json({ error: 'Project roster not found' });
			}

			const effectiveKind = kind ?? 'ask';
			const effectiveWorkspaceId = projectId;
			const sessionRecord = result.value.session;

			const normalizedInput = {
				gatewayId: 'internal',
				conversation: { kind: 'terminal' as const },
				projectId,
				ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'project-ask' },
				content: prompt,
				attachments,
				env,
				metadata: {
					...(metadata ?? {}),
					sessionId: sessionRecord.sessionId,
					roleName,
					kind: effectiveKind,
					workspaceId: effectiveWorkspaceId,
					agentId: result.value.member.memberId,
					mode: 'detached',
					origin: metadata?.origin ?? 'project-ask',
				},
				receivedAt: Date.now(),
			};

			const run = deps.runs.enqueue(normalizedInput);
			return res.status(201).json({
				runId: run.runId,
				sessionId: sessionRecord.sessionId,
				status: run.status,
				projectId,
				roleName,
				memberId: result.value.member.memberId,
				kind: effectiveKind,
				workspaceId: effectiveWorkspaceId,
			});
		} catch (error) {
			if (error instanceof ProjectRosterMemberNotActiveError) {
				return res.status(400).json({ error: error.message });
			}
			if (error instanceof ProjectRosterRoleConflictError) {
				return res.status(409).json({ error: error.message });
			}
			log.error('admin.project-ask.failed', {
				message: 'Failed to ask project',
				err: { message: error instanceof Error ? error.message : String(error) },
				data: { projectId, roleName },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to start run',
			});
		}
	});
}
