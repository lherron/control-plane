import { randomUUID } from 'node:crypto';
import type {
	GatewayAction,
	GatewayId,
	HookPermissionResponse,
	LedgerEvent,
	PermissionAction,
	SpaceId,
	RexSessionEvent,
	Run,
	RunId,
	SessionId,
	UiHandle,
} from '@lherron/shared';
import type { Ledger } from './ledger.js';
import type { SpaceRegistry } from './registry.js';

type SendDelete = (ui: UiHandle) => void;
type EmitEvent = (
	spaceId: SpaceId,
	event: RexSessionEvent,
	runId?: RunId,
	sessionId?: SessionId,
) => void;

interface PendingPermission {
	requestId: string;
	spaceId: SpaceId;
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
			registry: SpaceRegistry;
			ledger: Ledger;
			sendDelete: SendDelete;
			permissionTimeoutMs: number;
			getActiveRun: (spaceId: SpaceId) => Run | undefined;
			getActiveRunForSession: (spaceId: SpaceId, sessionId?: SessionId) => Run | undefined;
			setRunStatus: (spaceId: SpaceId, runId: RunId, status: Run['status']) => void;
			isGatewayConnected: (gatewayId: GatewayId) => boolean;
			recordApproval: (toolUseId: string, approved: boolean, source: string) => void;
			emitEvent: EmitEvent;
		},
	) {}

	async requestDecision(
		spaceId: SpaceId,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	): Promise<HookPermissionResponse> {
		// Use session-scoped lookup if sessionId is provided
		const run = sessionId
			? this.deps.getActiveRunForSession(spaceId, sessionId)
			: this.deps.getActiveRun(spaceId);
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
			spaceId,
			runId: run.runId,
			toolUseId,
		} satisfies LedgerEvent);

		const policy = this.deps.registry.getSpace(spaceId)?.permissionPolicy;
		const allowList = policy?.alwaysAllowTools;
		const autoAllow =
			!allowList || allowList.includes('*') || (toolName ? allowList.includes(toolName) : false);
		if (toolName && autoAllow) {
			this.deps.ledger.append({
				t: Date.now(),
				k: 'perm.decision',
				spaceId,
				runId: run.runId,
				decision: 'allow',
			});
			if (toolUseId) {
				this.deps.recordApproval(toolUseId, true, 'policy');
				// Emit permission_decision event for policy auto-allow (with session scope)
				this.deps.emitEvent(
					spaceId,
					{
						type: 'permission_decision',
						requestId: `policy-${toolUseId}`,
						runId: run.runId,
						spaceId,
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

		this.deps.setRunStatus(spaceId, run.runId, 'awaiting_permission');

		// Emit permission_request event (with session scope)
		if (toolUseId) {
			this.deps.emitEvent(
				spaceId,
				{
					type: 'permission_request',
					requestId,
					runId: run.runId,
					spaceId,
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
					spaceId,
					runId: run.runId,
					decision: 'deny',
				});
				// Emit permission_decision event for timeout (with session scope)
				if (toolUseId) {
					this.deps.emitEvent(
						spaceId,
						{
							type: 'permission_decision',
							requestId,
							runId: run.runId,
							spaceId,
							toolUseId,
							decision: 'deny',
							source: 'timeout',
							decidedAt: now,
						},
						run.runId,
						resolvedSessionId,
					);
				}
				this.deps.setRunStatus(spaceId, run.runId, 'running');
				resolve({ decision: 'deny', message: 'Timed out waiting for approval', interrupt: true });
			}, this.deps.permissionTimeoutMs);

			this.pending.set(requestId, {
				requestId,
				spaceId,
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
		spaceId: SpaceId,
		hook: Record<string, unknown>,
		sessionId?: SessionId,
	): Promise<{ approved: boolean; reason?: string }> {
		const response = await this.requestDecision(spaceId, hook, sessionId);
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
			const space = this.deps.registry.getSpace(pending.spaceId);
			const allow = new Set(space?.permissionPolicy?.alwaysAllowTools ?? ['*']);
			if (!allow.has('*')) {
				allow.add(pending.toolName);
			}
			this.deps.registry.updateSpace(pending.spaceId, {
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
			spaceId: pending.spaceId,
			runId: pending.runId,
			decision,
		});

		// Record approval info for tool history
		if (pending.toolUseId) {
			this.deps.recordApproval(pending.toolUseId, decision === 'allow', 'PermissionRequest');
			// Emit permission_decision event (with session scope)
			this.deps.emitEvent(
				pending.spaceId,
				{
					type: 'permission_decision',
					requestId: pending.requestId,
					runId: pending.runId,
					spaceId: pending.spaceId,
					toolUseId: pending.toolUseId,
					decision: eventDecision,
					source: 'user',
					decidedAt: now,
				},
				pending.runId,
				pending.sessionId,
			);
		}

		this.deps.setRunStatus(pending.spaceId, pending.runId, 'running');

		// Delete the permission dialog message (action.ui is the actual message from Discord)
		this.deps.sendDelete(action.ui);

		pending.resolve({ decision });
	}
}
