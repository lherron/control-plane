import { randomUUID } from 'node:crypto';
import type {
	Run,
	SessionRecord,
	WorkItem,
	WorkItemEvent,
	WorkItemLock,
	WorkItemRosterMember,
	WorkItemRosterV1,
} from '@lherron/shared';
import {
	AcquireLockSchema,
	AppendWorkItemEventSchema,
	ApplyTaskPatchSchema,
	CreateWorkItemByWrkqSchema,
	RenewLockSchema,
	StartWorkItemRunSchema,
	UpdateWorkItemSchema,
} from '@lherron/shared';
import type { Router } from 'express';
import { z } from 'zod';
import { deriveWorkItemStatus } from '../work-items/status.js';
import { type AdminRouterDeps, handleValidationError, log, resolveRunSession } from './shared.js';

/**
 * Register admin routes for work-items, locks, roles, sessions, and events.
 *
 * Routes:
 *   POST   /work-items/by-wrkq           - Create/ensure work item from WRKQ task
 *   GET    /work-items                   - List work items
 *   GET    /work-items/:workItemId       - Get work item with roles and status
 *   PATCH  /work-items/:workItemId       - Update work item
 *   POST   /work-items/:workItemId/apply - Apply WRKQ task patch through role/lock validation
 *   POST   /work-items/:workItemId/runs  - Start a run for a work item
 *   GET    /work-items/:workItemId/runs  - List runs for a work item
 *   GET    /work-items/:workItemId/sessions - List sessions for a work item
 *   POST   /work-items/:workItemId/sessions - Create session bound to work item/role
 *   GET    /work-items/:workItemId/sessions/by-role/:roleName - Get sessions for role
 *   POST   /work-items/:workItemId/sessions/:sessionId/bind - Bind session to work item/role
 *   GET    /work-items/:workItemId/roster - Get roster and roster view
 *   POST   /work-items/:workItemId/roster/ensure-coordinator - Ensure coordinator roster member
 *   POST   /work-items/:workItemId/roster/members - Create roster member
 *   POST   /work-items/:workItemId/roster/members/:memberId/turn - Run a turn for a member
 *   GET    /work-items/:workItemId/roles - List role bindings
 *   POST   /work-items/:workItemId/locks - Acquire lock
 *   GET    /work-items/:workItemId/locks - List locks
 *   POST   /work-items/:workItemId/locks/:lockId/renew - Renew lock
 *   POST   /work-items/:workItemId/locks/:lockId/release - Release lock
 *   POST   /work-items/:workItemId/events - Append event
 *   GET    /work-items/:workItemId/events - List events (or SSE stream)
 */
export function registerAdminWorkItemRoutes(router: Router, deps: AdminRouterDeps): void {
	// Create dynamic model schema using registry
	const modelSchema = deps.modelRegistry
		? z
				.string()
				.superRefine((value, ctx) => {
					if (!deps.modelRegistry!.isModelValid(value)) {
						ctx.addIssue({
							code: z.ZodIssueCode.invalid_enum_value,
							received: value,
							options: deps.modelRegistry!.getModelIds(),
						});
					}
				})
				.optional()
		: z.string().optional();

	// ==========================================================================
	// Work Item CRUD
	// ==========================================================================

	/**
	 * POST /work-items/by-wrkq
	 * Create or ensure a work item exists for a WRKQ task.
	 */
	router.post('/work-items/by-wrkq', async (req, res) => {
		if (!deps.workItemCoordinator) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const parseResult = CreateWorkItemByWrkqSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { projectId, sourceRef, allowedRoles, blackboard, policyOverrides } = parseResult.data;

		const project = deps.registry.getProject(projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		try {
			const result = await deps.workItemCoordinator.ensureWorkItemForWrkqTask({
				projectId,
				sourceRef,
				allowedRoles,
				blackboard,
				policyOverrides,
			});

			return res.status(result.created ? 201 : 200).json({
				workItem: result.workItem,
				created: result.created,
				roles: result.roles,
			});
		} catch (error) {
			log.error('admin.work-items.create.error', {
				message: 'Failed to create work item',
				trace: { projectId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to create work item',
			});
		}
	});

	/**
	 * GET /work-items
	 * List work items with optional filters.
	 */
	router.get('/work-items', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { projectId, sourceKind, includeArchived, limit } = req.query as {
			projectId?: string;
			sourceKind?: string;
			includeArchived?: string;
			limit?: string;
		};

		const workItems = deps.workItems.listWorkItems({
			projectId,
			sourceKind: sourceKind as 'wrkq' | undefined,
			includeArchived: includeArchived === 'true',
			limit: limit ? Number.parseInt(limit, 10) : undefined,
		});

		return res.json({ workItems });
	});

	/**
	 * GET /work-items/:workItemId
	 * Get a work item with its roles and derived status.
	 */
	router.get('/work-items/:workItemId', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		// Get roles
		const roles = deps.workItemRoles?.listRoles(workItemId) ?? [];

		// Get locks for status derivation
		const locks = deps.workItemLocks?.listLocks({ workItemId, onlyActive: true }) ?? [];

		// Get runs for status derivation
		const runs = getWorkItemRuns(deps, workItemId);

		// Derive status
		const status = deriveWorkItemStatus({
			workItemId,
			runs,
			locks,
		});

		return res.json({
			workItem,
			roles,
			status,
		});
	});

	/**
	 * PATCH /work-items/:workItemId
	 * Update a work item's policy, blackboard, or archived status.
	 */
	router.patch('/work-items/:workItemId', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const parseResult = UpdateWorkItemSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { policy, blackboard, archivedAt } = parseResult.data;

		try {
			const updated = deps.workItems.updateWorkItem(workItemId, {
				policy,
				blackboard,
				archivedAt,
			});
			return res.json(updated);
		} catch (error) {
			log.error('admin.work-items.update.error', {
				message: 'Failed to update work item',
				data: { workItemId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to update work item',
			});
		}
	});

	/**
	 * POST /work-items/:workItemId/apply
	 * Apply a WRKQ task patch through the WorkItemCoordinator.
	 *
	 * This endpoint validates:
	 * - Role permissions (enabled, WRKQ mutation level)
	 * - State transition rules
	 * - Lock requirements (if runId provided, must hold wrkq_task_write lock)
	 */
	router.post('/work-items/:workItemId/apply', async (req, res) => {
		if (!deps.workItemCoordinator || !deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const parseResult = ApplyTaskPatchSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { roleName, runId, actorSlug, etag, patch } = parseResult.data;

		try {
			const updatedTask = await deps.workItemCoordinator.applyTaskPatch({
				workItemId,
				roleName,
				runId,
				actorSlug,
				etag,
				patch,
			});

			return res.json({
				task: updatedTask,
				workItemId,
			});
		} catch (error) {
			// Return appropriate status codes for specific error types
			const errorName = error instanceof Error ? error.name : '';
			const errorMessage = error instanceof Error ? error.message : String(error);

			if (
				errorName === 'WorkItemRoleError' ||
				errorName === 'WorkItemTransitionError' ||
				errorName === 'WorkItemMutationError'
			) {
				return res.status(403).json({ error: errorMessage });
			}

			if (errorName === 'WorkItemLockRequiredError') {
				return res.status(409).json({ error: errorMessage });
			}

			if (errorName === 'WrkqNotFoundError') {
				return res.status(404).json({ error: errorMessage });
			}

			if (errorName === 'WrkqConflictError') {
				return res.status(409).json({ error: errorMessage });
			}

			log.error('admin.work-items.apply.error', {
				message: 'Failed to apply task patch',
				data: { workItemId, roleName, runId },
				err: { message: errorMessage },
			});
			return res.status(400).json({ error: errorMessage });
		}
	});

	// ==========================================================================
	// Work Item Runs
	// ==========================================================================

	/**
	 * POST /work-items/:workItemId/runs
	 * Start a new run for a work item with a specific role.
	 */
	router.post('/work-items/:workItemId/runs', async (req, res) => {
		if (!deps.workItemCoordinator || !deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const parseResult = StartWorkItemRunSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const {
			roleName,
			kind,
			agentId,
			parentRunId,
			workspaceId,
			prompt,
			session: sessionReq,
			maxTurns,
			metadata,
		} = parseResult.data;

		const project = deps.registry.getProject(workItem.projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		// Resolve session
		const sessionResult = await resolveRunSession(deps, {
			projectId: workItem.projectId,
			session: sessionReq,
			maxTurns,
		});
		if (!sessionResult.ok) {
			return res.status(sessionResult.status).json({ error: sessionResult.error });
		}
		const sessionRecord = sessionResult.session;

		try {
			const { run, role } = deps.workItemCoordinator.startRun({
				workItemId,
				roleName,
				kind,
				agentId,
				parentRunId,
				workspaceId,
				// requiredLocks uses role defaults from coordinator
				createRun: () => {
					// workspaceId defaults to workItemId if not provided (matches coordinator logic)
					const effectiveWorkspaceId = workspaceId ?? workItemId;
					const normalizedInput = {
						gatewayId: 'internal',
						conversation: { kind: 'terminal' as const },
						projectId: workItem.projectId,
						ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'work-item' },
						content: prompt,
						metadata: {
							...(metadata ?? {}),
							sessionId: sessionRecord.sessionId,
							workItemId,
							roleName,
							kind,
							workspaceId: effectiveWorkspaceId,
							...(agentId ? { agentId } : {}),
							...(parentRunId ? { parentRunId } : {}),
							mode: 'detached',
							origin: metadata?.origin ?? 'work-item',
						},
						receivedAt: Date.now(),
					};

					return deps.runs.enqueue(normalizedInput);
				},
			});

			return res.status(201).json({
				runId: run.runId,
				sessionId: sessionRecord.sessionId,
				status: run.status,
				workItemId,
				roleName: run.roleName,
				kind: run.kind,
				workspaceId: run.workspaceId,
				role: {
					roleName: role.roleName,
					allowedRunKinds: role.allowedRunKinds,
					lockRequirements: role.lockRequirements,
				},
			});
		} catch (error) {
			log.error('admin.work-items.runs.start.error', {
				message: 'Failed to start work item run',
				data: { workItemId, roleName, kind },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to start run',
			});
		}
	});

	/**
	 * GET /work-items/:workItemId/runs
	 * List runs for a work item.
	 */
	router.get('/work-items/:workItemId/runs', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const { status, limit } = req.query as { status?: string; limit?: string };

		let runs = getWorkItemRuns(deps, workItemId);

		if (status) {
			runs = runs.filter((r) => r.status === status);
		}

		runs.sort((a, b) => b.createdAt - a.createdAt);

		if (limit) {
			const limitNum = Number.parseInt(limit, 10);
			if (!Number.isNaN(limitNum) && limitNum > 0) {
				runs = runs.slice(0, limitNum);
			}
		}

		return res.json({
			runs: runs.map((run) => ({
				runId: run.runId,
				projectId: run.projectId,
				sessionId: run.sessionId,
				workItemId: run.workItemId,
				kind: run.kind,
				roleName: run.roleName,
				status: run.status,
				createdAt: run.createdAt,
				completedAt: run.completedAt,
			})),
		});
	});

	// ==========================================================================
	// Sessions
	// ==========================================================================

	/**
	 * GET /work-items/:workItemId/sessions
	 * List sessions associated with a work item.
	 * Supports filtering by role, name, and status.
	 */
	router.get('/work-items/:workItemId/sessions', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const { roleName, name, status } = req.query as {
			roleName?: string;
			name?: string;
			status?: 'active' | 'archived';
		};

		const sessions = deps.sessionRepo.listSessionsForWorkItem(workItemId, {
			roleName,
			name,
			status,
		});

		// Group sessions by role for convenience
		const byRole: Record<string, Array<{ sessionId: string; name?: string }>> = {};
		const roles = ['coordinator', 'triager', 'implementer', 'reviewer', 'tester'];
		for (const role of roles) {
			byRole[role] = [];
		}
		for (const session of sessions) {
			if (session.roleName && byRole[session.roleName]) {
				byRole[session.roleName].push({
					sessionId: session.sessionId,
					name: session.name,
				});
			}
		}

		return res.json({
			sessions: sessions.map((s) => ({
				sessionId: s.sessionId,
				roleName: s.roleName,
				name: s.name,
				status: s.status,
				backendKind: s.backendKind,
				lastActivityAt: s.lastActivityAt,
				createdAt: s.createdAt,
				backend: s.backend,
			})),
			byRole,
		});
	});

	// ==========================================================================
	// Roster
	// ==========================================================================

	/**
	 * GET /work-items/:workItemId/roster
	 * Get roster plus derived member view.
	 */
	router.get('/work-items/:workItemId/roster', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const roster = workItem.roster;
		const view = roster ? buildRosterView(deps, workItem, roster) : { members: [] };

		return res.json({ roster, view });
	});

	/**
	 * POST /work-items/:workItemId/roster/ensure-coordinator
	 * Ensure a coordinator roster member exists and has an active session.
	 */
	router.post('/work-items/:workItemId/roster/ensure-coordinator', (req, res) => {
		if (!deps.workItems || !deps.workItemEvents) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const schema = z.object({
			roleName: z.string().optional(),
			persona: z.string().optional(),
			agentTarget: z.string().optional(),
			model: modelSchema,
			backendKind: z.enum(['asp', 'mock', 'playback']).optional(),
			harness: z.string().optional(),
		});
		const parseResult = schema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const {
			roleName: requestedRoleName,
			persona: requestedPersona,
			agentTarget: requestedTarget,
			model,
			backendKind,
			harness,
		} = parseResult.data;
		const roleName = requestedRoleName ?? 'coordinator';
		const persona = requestedPersona ?? 'hannibal';
		const agentTarget = requestedTarget ?? persona ?? roleName;

		const now = Date.now();
		let roster = workItem.roster ?? createRoster(now);
		const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
		let updated = false;

		if (!workItem.roster) {
			events.push({
				type: 'roster_initialized',
				payload: { rosterRev: roster.rev },
			});
			updated = true;
		}

		let coordinatorMember = roster.members.find(
			(member) => member.memberId === roster.coordinatorMemberId,
		);

		if (!coordinatorMember || coordinatorMember.state === 'retired') {
			const memberId = randomUUID();
			coordinatorMember = {
				memberId,
				roleName,
				persona,
				agentTarget,
				...(model ? { model } : {}),
				...(backendKind ? { backendKind } : {}),
				...(harness ? { harness } : {}),
				session: { activeSessionId: null },
				state: 'active',
				createdAt: now,
				createdBy: { kind: 'system', name: 'trigger' },
			};
			roster = {
				...roster,
				coordinatorMemberId: memberId,
				members: [...roster.members, coordinatorMember],
			};
			events.push({
				type: 'roster_member_added',
				payload: { rosterRev: roster.rev, memberId, roleName },
			});
			events.push({
				type: 'roster_coordinator_changed',
				payload: { rosterRev: roster.rev, memberId },
			});
			updated = true;
		}

		const sessionRecord = ensureRosterMemberSession({
			deps,
			workItem,
			member: coordinatorMember,
			model: coordinatorMember.model ?? model,
			backendKind: coordinatorMember.backendKind ?? backendKind,
			agentTarget: coordinatorMember.agentTarget,
			policy: 'resume-or-new',
		});
		if (!sessionRecord.session) {
			return res.status(404).json({ error: 'Project not found' });
		}

		if (sessionRecord.changed) {
			coordinatorMember = sessionRecord.member;
			roster = applyRosterMember(roster, coordinatorMember);
			events.push({
				type: 'roster_member_session_bound',
				payload: {
					rosterRev: roster.rev,
					memberId: coordinatorMember.memberId,
					sessionId: coordinatorMember.session.activeSessionId,
				},
			});
			updated = true;
		}

		if (updated) {
			roster = bumpRoster(roster, now);
			const updatedWorkItem = deps.workItems.updateWorkItem(workItemId, { roster });
			for (const event of events) {
				deps.workItemEvents.appendEvent({
					workItemId,
					type: event.type,
					payload: { ...event.payload, rosterRev: roster.rev },
				});
			}
			return res.status(200).json({
				roster,
				member: coordinatorMember,
				sessionId: coordinatorMember.session.activeSessionId,
				workItem: updatedWorkItem,
			});
		}

		return res.status(200).json({
			roster,
			member: coordinatorMember,
			sessionId: coordinatorMember?.session.activeSessionId ?? null,
		});
	});

	/**
	 * POST /work-items/:workItemId/roster/members
	 * Create a roster member (no session binding).
	 */
	router.post('/work-items/:workItemId/roster/members', (req, res) => {
		if (!deps.workItems || !deps.workItemEvents) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const schema = z.object({
			roleName: z.string(),
			persona: z.string(),
			agentTarget: z.string().optional(),
			model: modelSchema,
			backendKind: z.enum(['asp', 'mock', 'playback']).optional(),
			harness: z.string().optional(),
		});
		const parseResult = schema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { roleName, persona, agentTarget, model, backendKind, harness } = parseResult.data;
		const now = Date.now();
		let roster = workItem.roster ?? createRoster(now);

		const member: WorkItemRosterMember = {
			memberId: randomUUID(),
			roleName,
			persona,
			agentTarget: agentTarget ?? roleName,
			...(model ? { model } : {}),
			...(backendKind ? { backendKind } : {}),
			...(harness ? { harness } : {}),
			session: { activeSessionId: null },
			state: 'active',
			createdAt: now,
			createdBy: { kind: 'system', name: 'trigger' },
		};

		roster = bumpRoster({ ...roster, members: [...roster.members, member] }, now);

		const updatedWorkItem = deps.workItems.updateWorkItem(workItemId, { roster });
		deps.workItemEvents.appendEvent({
			workItemId,
			type: 'roster_member_added',
			payload: { rosterRev: roster.rev, memberId: member.memberId, roleName },
		});

		return res.status(201).json({ roster, member, workItem: updatedWorkItem });
	});

	/**
	 * POST /work-items/:workItemId/roster/members/:memberId/turn
	 * Run a turn for a roster member.
	 */
	router.post('/work-items/:workItemId/roster/members/:memberId/turn', async (req, res) => {
		if (!deps.workItems || !deps.workItemCoordinator || !deps.workItemEvents) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId, memberId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem || !workItem.roster) {
			return res.status(404).json({ error: 'Work item or roster not found' });
		}

		const member = workItem.roster.members.find((item) => item.memberId === memberId);
		if (!member) {
			return res.status(404).json({ error: 'Roster member not found' });
		}
		if (member.state !== 'active') {
			return res.status(400).json({ error: 'Roster member is not active' });
		}

		const schema = z.object({
			kind: z.string(),
			prompt: z.string(),
			parentRunId: z.string().optional(),
			workspaceId: z.string().optional(),
			session: z
				.object({
					policy: z.enum(['new', 'resume-or-new']).optional(),
				})
				.optional(),
		});
		const parseResult = schema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { kind, prompt, parentRunId, workspaceId, session: sessionReq } = parseResult.data;
		const sessionPolicy = sessionReq?.policy ?? 'resume-or-new';

		let roster = workItem.roster;
		let sessionRecord: SessionRecord | undefined;
		const ensured = ensureRosterMemberSession({
			deps,
			workItem,
			member,
			model: member.model,
			backendKind: member.backendKind,
			agentTarget: member.agentTarget,
			policy: sessionPolicy,
		});
		if (!ensured.session) {
			return res.status(404).json({ error: 'Project not found' });
		}
		sessionRecord = ensured.session;
		if (ensured.changed) {
			roster = bumpRoster(applyRosterMember(roster, ensured.member), Date.now());
			deps.workItems.updateWorkItem(workItemId, { roster });
			deps.workItemEvents.appendEvent({
				workItemId,
				type: 'roster_member_session_bound',
				payload: {
					rosterRev: roster.rev,
					memberId: member.memberId,
					sessionId: ensured.member.session.activeSessionId,
				},
			});
		}

		try {
			const { run, role } = deps.workItemCoordinator.startRun({
				workItemId,
				roleName: member.roleName,
				kind,
				agentId: member.memberId,
				parentRunId,
				workspaceId,
				createRun: () => {
					const effectiveWorkspaceId = workspaceId ?? workItemId;
					const normalizedInput = {
						gatewayId: 'internal',
						conversation: { kind: 'terminal' as const },
						projectId: workItem.projectId,
						ui: { gatewayId: 'internal', kind: 'stream' as const, id: 'work-item' },
						content: prompt,
						metadata: {
							sessionId: sessionRecord?.sessionId,
							workItemId,
							roleName: member.roleName,
							kind,
							workspaceId: effectiveWorkspaceId,
							agentId: member.memberId,
							...(parentRunId ? { parentRunId } : {}),
							mode: 'detached',
							origin: 'work-item',
						},
						receivedAt: Date.now(),
					};
					return deps.runs.enqueue(normalizedInput);
				},
			});

			return res.status(201).json({
				runId: run.runId,
				sessionId: sessionRecord?.sessionId,
				status: run.status,
				workItemId,
				roleName: run.roleName,
				kind: run.kind,
				workspaceId: run.workspaceId,
				role: {
					roleName: role.roleName,
					allowedRunKinds: role.allowedRunKinds,
					lockRequirements: role.lockRequirements,
				},
			});
		} catch (error) {
			log.error('admin.work-items.roster.turn.error', {
				message: 'Failed to start roster member run',
				data: { workItemId, memberId, kind },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to start run',
			});
		}
	});

	/**
	 * POST /work-items/:workItemId/sessions
	 * Create a new session bound to a work item and role.
	 */
	router.post('/work-items/:workItemId/sessions', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const schema = z.object({
			roleName: z.string(),
			name: z.string().optional(),
			backendKind: z.enum(['asp', 'mock', 'playback']).optional(),
		});

		const parseResult = schema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { roleName, name, backendKind } = parseResult.data;

		// Get project for default backend kind
		const project = deps.registry.getProject(workItem.projectId);
		if (!project) {
			return res.status(404).json({ error: 'Project not found' });
		}

		const effectiveBackendKind = backendKind ?? project.sessionBackend?.kind ?? 'asp';

		const session = deps.sessionRepo.createSession({
			projectId: workItem.projectId,
			backendKind: effectiveBackendKind,
			name: name ?? `${roleName} session`,
			workItemId,
			roleName,
		});

		return res.status(201).json({
			sessionId: session.sessionId,
			workItemId: session.workItemId,
			roleName: session.roleName,
			name: session.name,
			created: true,
		});
	});

	/**
	 * GET /work-items/:workItemId/sessions/by-role/:roleName
	 * Get sessions for a specific role. Returns array of sessions.
	 * Use ?name=X to filter by name, ?select=latest to get most recent only.
	 */
	router.get('/work-items/:workItemId/sessions/by-role/:roleName', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId, roleName } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const { name, select } = req.query as { name?: string; select?: 'latest' };

		// If name provided, get specific session
		if (name) {
			const session = deps.sessionRepo.getSessionByWorkItemRoleName(workItemId, roleName, name);
			if (!session) {
				return res.status(404).json({ error: 'Session not found' });
			}
			return res.json({
				sessionId: session.sessionId,
				roleName: session.roleName,
				name: session.name,
				status: session.status,
				backendKind: session.backendKind,
				backend: session.backend,
				resumeCommand: session.backend?.sessionId
					? `claude --resume ${session.backend.sessionId}`
					: undefined,
			});
		}

		// Get sessions for role
		const sessions = deps.sessionRepo.listSessionsForWorkItem(workItemId, {
			roleName,
			status: 'active',
			select: select === 'latest' ? 'latest' : 'all',
		});

		if (select === 'latest') {
			const session = sessions[0];
			if (!session) {
				return res.status(404).json({ error: 'No sessions found for role' });
			}
			return res.json({
				sessionId: session.sessionId,
				roleName: session.roleName,
				name: session.name,
				status: session.status,
				backendKind: session.backendKind,
				backend: session.backend,
				resumeCommand: session.backend?.sessionId
					? `claude --resume ${session.backend.sessionId}`
					: undefined,
			});
		}

		return res.json({
			sessions: sessions.map((s) => ({
				sessionId: s.sessionId,
				roleName: s.roleName,
				name: s.name,
				status: s.status,
				backendKind: s.backendKind,
				lastActivityAt: s.lastActivityAt,
				backend: s.backend,
				resumeCommand: s.backend?.sessionId ? `claude --resume ${s.backend.sessionId}` : undefined,
			})),
		});
	});

	/**
	 * POST /work-items/:workItemId/sessions/:sessionId/bind
	 * Bind an existing session to a work item and role.
	 */
	router.post('/work-items/:workItemId/sessions/:sessionId/bind', (req, res) => {
		if (!deps.workItems) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId, sessionId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const existingSession = deps.sessionRepo.getSession(sessionId);
		if (!existingSession) {
			return res.status(404).json({ error: 'Session not found' });
		}

		const schema = z.object({
			roleName: z.string(),
		});

		const parseResult = schema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { roleName } = parseResult.data;

		const session = deps.sessionRepo.bindSessionToWorkItem(sessionId, workItemId, roleName);

		return res.json({
			sessionId: session.sessionId,
			workItemId: session.workItemId,
			roleName: session.roleName,
			name: session.name,
		});
	});

	// ==========================================================================
	// Role Bindings
	// ==========================================================================

	/**
	 * GET /work-items/:workItemId/roles
	 * List role bindings for a work item.
	 */
	router.get('/work-items/:workItemId/roles', (req, res) => {
		if (!deps.workItems || !deps.workItemRoles) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const roles = deps.workItemRoles.listRoles(workItemId);
		return res.json({ roles });
	});

	// ==========================================================================
	// Locks
	// ==========================================================================

	/**
	 * POST /work-items/:workItemId/locks
	 * Acquire a lock for a work item.
	 */
	router.post('/work-items/:workItemId/locks', (req, res) => {
		if (!deps.workItems || !deps.workItemLockManager) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const parseResult = AcquireLockSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { resource, mode, holderRunId, holderSessionId, ttlMs, meta } = parseResult.data;

		try {
			const lock = deps.workItemLockManager.acquireLock({
				workItemId,
				resource,
				mode,
				holderRunId,
				holderSessionId,
				ttlMs,
				meta,
			});
			return res.status(201).json(lock);
		} catch (error) {
			// Handle lock conflict specially
			if (error instanceof Error && error.name === 'WorkItemLockConflictError') {
				return res.status(409).json({
					error: error.message,
					conflicts: (error as { conflicts?: WorkItemLock[] }).conflicts,
				});
			}
			log.error('admin.work-items.locks.acquire.error', {
				message: 'Failed to acquire lock',
				data: { workItemId, resource, mode },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to acquire lock',
			});
		}
	});

	/**
	 * GET /work-items/:workItemId/locks
	 * List locks for a work item.
	 */
	router.get('/work-items/:workItemId/locks', (req, res) => {
		if (!deps.workItems || !deps.workItemLocks) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const { resource, onlyActive, holderRunId, limit } = req.query as {
			resource?: string;
			onlyActive?: string;
			holderRunId?: string;
			limit?: string;
		};

		const locks = deps.workItemLocks.listLocks({
			workItemId,
			resource: resource as
				| 'wrkq_task_write'
				| 'repo_write'
				| 'repo_read'
				| 'integration'
				| undefined,
			onlyActive: onlyActive !== 'false',
			holderRunId,
			limit: limit ? Number.parseInt(limit, 10) : undefined,
		});

		return res.json({ locks });
	});

	/**
	 * POST /work-items/:workItemId/locks/:lockId/renew
	 * Renew a lock's TTL.
	 */
	router.post('/work-items/:workItemId/locks/:lockId/renew', (req, res) => {
		if (!deps.workItems || !deps.workItemLockManager) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId, lockId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const parseResult = RenewLockSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { ttlMs } = parseResult.data;

		try {
			const lock = deps.workItemLockManager.renewLock(lockId, ttlMs);
			return res.json(lock);
		} catch (error) {
			if (error instanceof Error && error.name === 'WorkItemLockNotFoundError') {
				return res.status(404).json({ error: error.message });
			}
			log.error('admin.work-items.locks.renew.error', {
				message: 'Failed to renew lock',
				data: { workItemId, lockId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to renew lock',
			});
		}
	});

	/**
	 * POST /work-items/:workItemId/locks/:lockId/release
	 * Release a lock.
	 */
	router.post('/work-items/:workItemId/locks/:lockId/release', (req, res) => {
		if (!deps.workItems || !deps.workItemLockManager) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId, lockId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		try {
			const lock = deps.workItemLockManager.releaseLock(lockId);
			return res.json(lock);
		} catch (error) {
			if (error instanceof Error && error.name === 'WorkItemLockNotFoundError') {
				return res.status(404).json({ error: error.message });
			}
			log.error('admin.work-items.locks.release.error', {
				message: 'Failed to release lock',
				data: { workItemId, lockId },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to release lock',
			});
		}
	});

	// ==========================================================================
	// Events
	// ==========================================================================

	/**
	 * POST /work-items/:workItemId/events
	 * Append an event to a work item.
	 */
	router.post('/work-items/:workItemId/events', (req, res) => {
		if (!deps.workItems || !deps.workItemEvents) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const parseResult = AppendWorkItemEventSchema.safeParse(req.body);
		if (!parseResult.success) {
			return handleValidationError(res, parseResult.error);
		}

		const { runId, type, payload } = parseResult.data;

		try {
			const event = deps.workItemEvents.appendEvent({
				workItemId,
				runId,
				type,
				payload,
			});

			return res.status(201).json(event);
		} catch (error) {
			log.error('admin.work-items.events.append.error', {
				message: 'Failed to append event',
				data: { workItemId, type },
				err: { message: error instanceof Error ? error.message : String(error) },
			});
			return res.status(400).json({
				error: error instanceof Error ? error.message : 'Failed to append event',
			});
		}
	});

	/**
	 * GET /work-items/:workItemId/events
	 * List events or stream via SSE.
	 * Use ?stream=true for SSE streaming.
	 */
	router.get('/work-items/:workItemId/events', (req, res) => {
		if (!deps.workItems || !deps.workItemEvents) {
			return res.status(503).json({ error: 'Work items not available' });
		}

		const { workItemId } = req.params;
		const workItem = deps.workItems.getWorkItem(workItemId);
		if (!workItem) {
			return res.status(404).json({ error: 'Work item not found' });
		}

		const { runId, limit, stream } = req.query as {
			runId?: string;
			limit?: string;
			stream?: string;
		};

		// SSE streaming mode
		if (stream === 'true') {
			if (!deps.workItemEventHub) {
				return res.status(503).json({ error: 'Event streaming not available' });
			}

			res.setHeader('Content-Type', 'text/event-stream');
			res.setHeader('Cache-Control', 'no-cache');
			res.setHeader('Connection', 'keep-alive');
			res.flushHeaders();

			// Send existing events first
			const existingEvents = deps.workItemEvents.listEvents({
				workItemId,
				runId,
				limit: limit ? Number.parseInt(limit, 10) : 100,
			});
			for (const event of existingEvents) {
				res.write(`data: ${JSON.stringify(event)}\n\n`);
			}

			// Subscribe to new events
			const { subscriptionId } = deps.workItemEventHub.subscribe(
				{ workItemId, runId },
				(event: WorkItemEvent) => {
					res.write(`data: ${JSON.stringify(event)}\n\n`);
				},
			);

			// Keepalive
			const keepalive = setInterval(() => {
				res.write(': keepalive\n\n');
			}, 30000);

			// Cleanup on close
			req.on('close', () => {
				clearInterval(keepalive);
				deps.workItemEventHub?.unsubscribe(subscriptionId);
			});

			return;
		}

		// Regular JSON response
		const events = deps.workItemEvents.listEvents({
			workItemId,
			runId,
			limit: limit ? Number.parseInt(limit, 10) : undefined,
		});

		return res.json({ events });
	});
}

// ==========================================================================
// Helpers
// ==========================================================================

/**
 * Get all runs associated with a work item.
 */
function getWorkItemRuns(deps: AdminRouterDeps, workItemId: string): Run[] {
	const runs: Run[] = [];

	// Get from run manager (active runs)
	const projects = deps.registry.listProjects();
	for (const project of projects) {
		const projectRuns = deps.runs.getRunSummaries(project.projectId);
		for (const run of projectRuns) {
			if (run.workItemId === workItemId) {
				const fullRun = deps.runs.getRun(run.runId);
				if (fullRun) {
					runs.push(fullRun);
				}
			}
		}
	}

	// Get from run history (completed runs)
	if (deps.runHistory) {
		const historyRuns = deps.runHistory.listRunSummaries();
		for (const run of historyRuns) {
			if (run.workItemId === workItemId && !runs.some((r) => r.runId === run.runId)) {
				const detail = deps.runHistory.getRunDetail(run.runId);
				if (detail) {
					// Convert RunDetail to Run shape (simplified)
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
	}

	return runs;
}

function createRoster(now: number): WorkItemRosterV1 {
	return {
		v: 1,
		rev: 0,
		coordinatorMemberId: null,
		members: [],
		createdAt: now,
		updatedAt: now,
	};
}

function bumpRoster(roster: WorkItemRosterV1, now: number): WorkItemRosterV1 {
	return {
		...roster,
		rev: roster.rev + 1,
		updatedAt: now,
	};
}

function applyRosterMember(
	roster: WorkItemRosterV1,
	member: WorkItemRosterMember,
): WorkItemRosterV1 {
	const members = roster.members.map((existing) =>
		existing.memberId === member.memberId ? member : existing,
	);
	return { ...roster, members };
}

function ensureRosterMemberSession(options: {
	deps: AdminRouterDeps;
	workItem: WorkItem;
	member: WorkItemRosterMember;
	model?: WorkItemRosterMember['model'];
	backendKind?: WorkItemRosterMember['backendKind'];
	agentTarget: string;
	policy: 'new' | 'resume-or-new';
}): { session: SessionRecord | undefined; member: WorkItemRosterMember; changed: boolean } {
	const { deps, workItem, member, model, backendKind, agentTarget, policy } = options;
	const project = deps.registry.getProject(workItem.projectId);
	if (!project) {
		return { session: undefined, member, changed: false };
	}

	const existingSessionId = member.session.activeSessionId ?? undefined;
	const existingSession =
		existingSessionId && policy !== 'new'
			? deps.sessionRepo.getSession(existingSessionId)
			: undefined;
	if (existingSession && existingSession.status === 'active') {
		return { session: existingSession, member, changed: false };
	}

	const effectiveBackendKind = backendKind ?? project.sessionBackend?.kind ?? 'asp';
	const session = deps.sessionRepo.createSession({
		projectId: workItem.projectId,
		backendKind: effectiveBackendKind,
		name: `${member.persona} (${member.roleName})`,
		workItemId: workItem.workItemId,
		roleName: member.roleName,
		backend: {
			config: {
				aspTargetName: agentTarget,
				...(model ? { model } : {}),
			},
		},
	});

	const prior = member.session.activeSessionId
		? [...(member.session.priorSessionIds ?? []), member.session.activeSessionId]
		: (member.session.priorSessionIds ?? []);

	const updatedMember: WorkItemRosterMember = {
		...member,
		session: {
			activeSessionId: session.sessionId,
			...(prior.length > 0 ? { priorSessionIds: prior } : {}),
		},
		updatedAt: Date.now(),
		updatedBy: { kind: 'system', name: 'trigger' },
	};

	return { session, member: updatedMember, changed: true };
}

function buildRosterView(
	deps: AdminRouterDeps,
	workItem: WorkItem,
	roster: WorkItemRosterV1,
): {
	members: Array<{
		memberId: string;
		roleName: string;
		persona: string;
		agentTarget: string;
		state: WorkItemRosterMember['state'];
		session: {
			activeSessionId: string | null;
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
	const runs = getWorkItemRuns(deps, workItem.workItemId);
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
			session: {
				activeSessionId: member.session.activeSessionId,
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
