import type {
	GatewayId,
	ProjectConfig,
	ProjectId,
	Run,
	RunId,
	SessionBackend,
	SessionId,
	SessionRecord,
} from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { Ledger } from './ledger.js';
import type { PromptComposer } from './prompt-composer.js';
import { resolveAgentConfig } from './work-items/agent-config-resolver.js';
import { getRoleDefinition } from './work-items/roles.js';

const log = createLogger({ component: 'control-plane' });

export type RunStartResult =
	| {
			ok: true;
			sessionId?: SessionId;
	  }
	| {
			ok: false;
			error: { code: string; message: string };
	  };

export class RunStarter {
	constructor(
		private readonly deps: {
			session: SessionBackend;
			ledger: Ledger;
			promptComposer: PromptComposer;
			getGatewayConnected: (gatewayId: GatewayId) => boolean;
			getProject: (projectId: ProjectId) => ProjectConfig | undefined;
			getSession: (sessionId: SessionId) => SessionRecord | undefined;
			resolveAttachments?: (input: {
				attachments?: Run['input']['attachments'];
				projectId: ProjectId;
				runId: RunId;
			}) => Promise<Run['input']['attachments'] | undefined>;
		},
	) {}

	async start(run: Run, sessionId?: SessionId): Promise<RunStartResult> {
		const detached = run.input.metadata?.mode === 'detached';
		if (!detached && !this.deps.getGatewayConnected(run.ui.gatewayId)) {
			return {
				ok: false,
				error: { code: 'gateway_disconnected', message: 'Gateway disconnected' },
			};
		}

		const project = this.deps.getProject(run.projectId);
		if (!project) {
			return { ok: false, error: { code: 'unknown_space', message: 'Unknown space' } };
		}

		const role = run.roleName ? getRoleDefinition(run.roleName) : undefined;
		const agentConfig = resolveAgentConfig(project, role);
		const backendKindOverride = role?.agentConfig?.backendKind;

		// Get session record for session-aware backend initialization
		const sessionRecord = sessionId ? this.deps.getSession(sessionId) : undefined;
		const sessionTargetName =
			typeof sessionRecord?.backend?.config?.aspTargetName === 'string'
				? sessionRecord.backend.config.aspTargetName
				: undefined;
		const sessionModel =
			typeof sessionRecord?.backend?.config?.model === 'string'
				? sessionRecord.backend.config.model
				: undefined;
		const sessionHarness =
			typeof sessionRecord?.backend?.config?.harness === 'string'
				? sessionRecord.backend.config.harness
				: undefined;

		try {
			await this.deps.session.ensureStarted(project, sessionRecord);
			this.deps.ledger.append({
				t: Date.now(),
				k: 'session',
				projectId: run.projectId,
				op: 'start',
				ok: true,
			});
		} catch (error) {
			this.deps.ledger.append({
				t: Date.now(),
				k: 'session',
				projectId: run.projectId,
				op: 'start',
				ok: false,
				reason: error instanceof Error ? error.message : 'unknown',
			});
			throw error;
		}

		const { prompt: injectedPrompt } = this.deps.promptComposer.compose({
			projectId: run.projectId,
			runId: run.runId,
			sessionId,
			basePrompt: run.input.content,
		});

		const resolvedAttachments = this.deps.resolveAttachments
			? await this.deps.resolveAttachments({
					attachments: run.input.attachments,
					projectId: run.projectId,
					runId: run.runId,
				})
			: run.input.attachments;

		await this.deps.session.sendUserPrompt(run.projectId, injectedPrompt, {
			attachments: resolvedAttachments,
			env: run.input.env,
			runId: run.runId,
			sessionId,
			// Pass work item context for CP-aware agents
			workItemId: run.workItemId,
			kind: run.kind,
			role: run.roleName,
			model: sessionModel ?? agentConfig.model,
			backendKind: backendKindOverride,
			aspTargetName: sessionTargetName ?? agentConfig.aspTarget?.targetName,
			harness: sessionHarness,
		});

		log.info('run.start.sent', {
			message: 'Run prompt sent',
			trace: { projectId: run.projectId, runId: run.runId, sessionId },
		});

		return { ok: true, sessionId };
	}
}
