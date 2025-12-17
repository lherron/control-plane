import { randomUUID } from 'node:crypto';
import type {
	GatewayAction,
	GatewayId,
	HookPermissionResponse,
	LedgerEvent,
	ProjectId,
	RenderAction,
	RenderFrame,
	Run,
	RunId,
	UiHandle,
} from '@rex/shared';
import type { Ledger } from './ledger.js';
import type { ProjectRegistry } from './registry.js';
import { renderPermission, renderProgress } from './render.js';

type SendRender = (ui: UiHandle, frame: RenderFrame, opts?: { mustAck?: boolean }) => void;

interface PendingPermission {
	requestId: string;
	projectId: ProjectId;
	runId: RunId;
	toolName?: string;
	toolUseId?: string;
	resolve: (resp: HookPermissionResponse) => void;
	timer: NodeJS.Timeout;
}

export class PermissionManager {
	private readonly pending = new Map<string, PendingPermission>();

	constructor(
		private readonly deps: {
			registry: ProjectRegistry;
			ledger: Ledger;
			sendRender: SendRender;
			permissionTimeoutMs: number;
			getActiveRun: (projectId: ProjectId) => Run | undefined;
			setRunStatus: (projectId: ProjectId, runId: RunId, status: Run['status']) => void;
			isGatewayConnected: (gatewayId: GatewayId) => boolean;
		},
	) {}

	async requestDecision(
		projectId: ProjectId,
		hook: Record<string, unknown>,
	): Promise<HookPermissionResponse> {
		const run = this.deps.getActiveRun(projectId);
		if (!run) {
			return { decision: 'deny', message: 'No active run for project', interrupt: true };
		}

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
		if (toolName && policy?.alwaysAllowTools?.includes(toolName)) {
			this.deps.ledger.append({
				t: Date.now(),
				k: 'perm.decision',
				projectId,
				runId: run.runId,
				decision: 'allow',
			});
			return { decision: 'allow' };
		}

		if (!this.deps.isGatewayConnected(run.ui.gatewayId)) {
			return { decision: 'deny', message: 'Gateway disconnected', interrupt: true };
		}

		// Use short request ID to keep Discord customIds under 100 chars
		const requestId = randomUUID().slice(0, 8);
		const actions: RenderAction[] = [
			{ id: `perm:${requestId}:allow`, kind: 'approve', label: 'Approve', style: 'primary' },
			{ id: `perm:${requestId}:deny`, kind: 'deny', label: 'Deny', style: 'danger' },
			{ id: `perm:${requestId}:always`, kind: 'always_allow', label: 'Always allow', style: 'primary' },
		];

		const frame = renderPermission(run, { name: toolName, toolUseId, input: toolInput }, actions);
		this.deps.sendRender(run.ui, frame, { mustAck: true });
		this.deps.setRunStatus(projectId, run.runId, 'awaiting_permission');

		return new Promise<HookPermissionResponse>((resolve) => {
			const timer = setTimeout(() => {
				this.pending.delete(requestId);
				this.deps.ledger.append({
					t: Date.now(),
					k: 'perm.decision',
					projectId,
					runId: run.runId,
					decision: 'deny',
				});
				this.deps.setRunStatus(projectId, run.runId, 'running');
				resolve({ decision: 'deny', message: 'Timed out waiting for approval', interrupt: true });
			}, this.deps.permissionTimeoutMs);

			this.pending.set(requestId, {
				requestId,
				projectId,
				runId: run.runId,
				toolName,
				toolUseId,
				resolve,
				timer,
			});
		});
	}

	handleGatewayAction(action: GatewayAction): void {
		if (!action.actionId.startsWith('perm:')) return;
		const [, requestId, decisionKind] = action.actionId.split(':', 3);
		const pending = requestId ? this.pending.get(requestId) : undefined;
		if (!pending) return;

		clearTimeout(pending.timer);
		this.pending.delete(pending.requestId);

		const decision = decisionKind === 'deny' ? ('deny' as const) : ('allow' as const);

		if (decisionKind === 'always' && pending.toolName) {
			const project = this.deps.registry.getProject(pending.projectId);
			const allow = new Set(project?.permissionPolicy?.alwaysAllowTools ?? []);
			allow.add(pending.toolName);
			this.deps.registry.updateProject(pending.projectId, {
				permissionPolicy: {
					...(project?.permissionPolicy ?? {}),
					alwaysAllowTools: [...allow.values()],
				},
			});
		}

		this.deps.ledger.append({
			t: Date.now(),
			k: 'perm.decision',
			projectId: pending.projectId,
			runId: pending.runId,
			decision,
		});

		this.deps.setRunStatus(pending.projectId, pending.runId, 'running');

		const run = this.deps.getActiveRun(pending.projectId);
		if (run) this.deps.sendRender(run.ui, renderProgress(run, 'permission resolved'));

		pending.resolve({ decision });
	}
}
