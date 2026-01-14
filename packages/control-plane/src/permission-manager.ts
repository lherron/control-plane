import { randomUUID } from 'node:crypto';
import type {
	GatewayAction,
	GatewayId,
	HookPermissionResponse,
	LedgerEvent,
	PermissionAction,
	ProjectId,
	RexSessionEvent,
	Run,
	RunId,
	SessionId,
	UiHandle,
} from '@lherron/shared';
import type { Ledger } from './ledger.js';
import type { IProjectRepository } from './repository-interfaces.js';

type SendDelete = (ui: UiHandle) => void;
type EmitEvent = (
	projectId: ProjectId,
	event: RexSessionEvent,
	runId?: RunId,
	sessionId?: SessionId,
) => void;

interface PendingPermission {
	requestId: string;
	projectId: ProjectId;
	runId: RunId;
	sessionId?: SessionId;
	toolName?: string;
	toolUseId?: string;
	toolInput?: Record<string, unknown>;
	resolve: (resp: HookPermissionResponse) => void;
	timer: NodeJS.Timeout;
}

export class PermissionManager {
	private readonly pending = new Map<string, PendingPermission>();

	constructor(
		private readonly deps: {
			registry: IProjectRepository;
			ledger: Ledger;
			sendDelete: SendDelete;
			permissionTimeoutMs: number;
			getActiveRun: (projectId: ProjectId) => Run | undefined;
			getActiveRunForSession: (projectId: ProjectId, sessionId?: SessionId) => Run | undefined;
			setRunStatus: (projectId: ProjectId, runId: RunId, status: Run['status']) => void;
			isGatewayConnected: (gatewayId: GatewayId) => boolean;
			recordApproval: (toolUseId: string, approved: boolean, source: string) => void;
			emitEvent: EmitEvent;
		},
	) {}

	async requestDecision(
		projectId: ProjectId,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	): Promise<HookPermissionResponse> {
		// Use session-scoped lookup if sessionId is provided
		const run = sessionId
			? this.deps.getActiveRunForSession(projectId, sessionId)
			: this.deps.getActiveRun(projectId);
		if (!run) {
			return { decision: 'deny', message: 'No active run for space', interrupt: true };
		}

		// Use sessionId from run if not explicitly provided
		const resolvedSessionId = sessionId ?? run.sessionId;

		const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : undefined;
		const toolUseId = typeof hook.tool_use_id === 'string' ? hook.tool_use_id : undefined;
		const toolInput =
			hook.tool_input && typeof hook.tool_input === 'object'
				? (hook.tool_input as Record<string, unknown>)
				: undefined;

		this.deps.ledger.append({
			t: Date.now(),
			k: 'perm.request',
			projectId,
			runId: run.runId,
			toolUseId,
		} satisfies LedgerEvent);

		const policy = this.deps.registry.getProject(projectId)?.permissionPolicy;
		const allowList = policy?.alwaysAllowTools;
		const autoAllow =
			!allowList || allowList.includes('*') || (toolName ? allowList.includes(toolName) : false);
		if (toolName && autoAllow) {
			this.deps.ledger.append({
				t: Date.now(),
				k: 'perm.decision',
				projectId,
				runId: run.runId,
				decision: 'allow',
			});
			if (toolUseId) {
				this.deps.recordApproval(toolUseId, true, 'policy');
				// Emit permission_decision event for policy auto-allow (with session scope)
				this.deps.emitEvent(
					projectId,
					{
						type: 'permission_decision',
						requestId: `policy-${toolUseId}`,
						runId: run.runId,
						projectId,
						toolUseId,
						decision: 'allow',
						source: 'policy',
						decidedAt: Date.now(),
					},
					run.runId,
					resolvedSessionId,
				);
			}
			return { decision: 'allow' };
		}

		if (!this.deps.isGatewayConnected(run.ui.gatewayId)) {
			return { decision: 'deny', message: 'Gateway disconnected', interrupt: true };
		}

		// Use short request ID to keep Discord customIds under 100 chars
		const requestId = randomUUID().slice(0, 8);
		const actions: PermissionAction[] = [
			{ id: `perm:${requestId}:allow`, kind: 'approve', label: 'Approve', style: 'primary' },
			{ id: `perm:${requestId}:deny`, kind: 'deny', label: 'Deny', style: 'danger' },
			{
				id: `perm:${requestId}:always`,
				kind: 'always_allow',
				label: 'Always allow',
				style: 'primary',
			},
		];

		this.deps.setRunStatus(projectId, run.runId, 'awaiting_permission');

		// Emit permission_request event (with session scope)
		if (toolUseId) {
			this.deps.emitEvent(
				projectId,
				{
					type: 'permission_request',
					requestId,
					runId: run.runId,
					projectId,
					toolUseId,
					toolName: toolName ?? 'unknown',
					toolInput: toolInput ?? {},
					actions,
					requestedAt: Date.now(),
				},
				run.runId,
				resolvedSessionId,
			);
		}

		return new Promise<HookPermissionResponse>((resolve) => {
			const timer = setTimeout(() => {
				this.pending.delete(requestId);
				const now = Date.now();
				this.deps.ledger.append({
					t: now,
					k: 'perm.decision',
					projectId,
					runId: run.runId,
					decision: 'deny',
				});
				// Emit permission_decision event for timeout (with session scope)
				if (toolUseId) {
					this.deps.emitEvent(
						projectId,
						{
							type: 'permission_decision',
							requestId,
							runId: run.runId,
							projectId,
							toolUseId,
							decision: 'deny',
							source: 'timeout',
							decidedAt: now,
						},
						run.runId,
						resolvedSessionId,
					);
				}
				this.deps.setRunStatus(projectId, run.runId, 'running');
				resolve({ decision: 'deny', message: 'Timed out waiting for approval', interrupt: true });
			}, this.deps.permissionTimeoutMs);

			this.pending.set(requestId, {
				requestId,
				projectId,
				runId: run.runId,
				sessionId: resolvedSessionId,
				toolName,
				toolUseId,
				toolInput,
				resolve,
				timer,
			});
		});
	}

	async requestPermission(
		projectId: ProjectId,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	): Promise<{ approved: boolean; reason?: string }> {
		const response = await this.requestDecision(projectId, hook, sessionId);
		return {
			approved: response.decision === 'allow',
			reason: response.message,
		};
	}

	handleGatewayAction(action: GatewayAction): void {
		if (!action.actionId.startsWith('perm:')) return;
		const [, requestId, decisionKind] = action.actionId.split(':', 3);
		const pending = requestId ? this.pending.get(requestId) : undefined;
		if (!pending) return;

		clearTimeout(pending.timer);
		this.pending.delete(pending.requestId);

		const decision = decisionKind === 'deny' ? ('deny' as const) : ('allow' as const);
		const eventDecision = decisionKind === 'always' ? 'always_allow' : decision;

		if (decisionKind === 'always' && pending.toolName) {
			const space = this.deps.registry.getProject(pending.projectId);
			const allow = new Set(space?.permissionPolicy?.alwaysAllowTools ?? ['*']);
			if (!allow.has('*')) {
				allow.add(pending.toolName);
			}
			this.deps.registry.updateProject(pending.projectId, {
				permissionPolicy: {
					...(space?.permissionPolicy ?? {}),
					alwaysAllowTools: [...allow.values()],
				},
			});
		}

		const now = Date.now();
		this.deps.ledger.append({
			t: now,
			k: 'perm.decision',
			projectId: pending.projectId,
			runId: pending.runId,
			decision,
		});

		// Record approval info for tool history
		if (pending.toolUseId) {
			this.deps.recordApproval(pending.toolUseId, decision === 'allow', 'PermissionRequest');
			// Emit permission_decision event (with session scope)
			this.deps.emitEvent(
				pending.projectId,
				{
					type: 'permission_decision',
					requestId: pending.requestId,
					runId: pending.runId,
					projectId: pending.projectId,
					toolUseId: pending.toolUseId,
					decision: eventDecision,
					source: 'user',
					decidedAt: now,
				},
				pending.runId,
				pending.sessionId,
			);
		}

		this.deps.setRunStatus(pending.projectId, pending.runId, 'running');

		// Delete the permission dialog message (action.ui is the actual message from Discord)
		this.deps.sendDelete(action.ui);

		pending.resolve({ decision });
	}
}
