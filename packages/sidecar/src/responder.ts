import type {
	ConversationRef,
	NormalizedInput,
	Persona,
	ProjectId,
	SessionId,
	SessionStatus,
	SidecarConfig,
	SidecarResponse,
	TriageResult,
} from '@lherron/shared';

export interface TriageContext {
	projectId: string;
	sessionId?: string;
	conversation?: ConversationRef;
	transcriptPath?: string;
	sidecar?: SidecarConfig;
	persona?: Persona;
}

export interface SidecarResponder {
	respond(
		input: NormalizedInput,
		triage: TriageResult,
		context: TriageContext,
	): Promise<SidecarResponse>;
}

export interface SidecarResponderDeps {
	getSessionStatus?: (projectId: ProjectId, sessionId?: SessionId) => Promise<SessionStatus>;
	restartSession?: (projectId: ProjectId, sessionId?: SessionId, reason?: string) => Promise<void>;
	now?: () => Date;
}

function defaultPersona(): Persona {
	return { id: 'master', displayName: 'Rex Master' };
}

function formatStatus(status: SessionStatus): string {
	const lines = [
		`Status: ${status.healthy ? 'healthy' : 'unhealthy'}`,
		`Backend: ${status.backendKind}`,
	];
	if (status.sessionId) lines.push(`Session: ${status.sessionId.slice(0, 8)}`);
	if (status.pid) lines.push(`PID: ${status.pid}`);
	if (status.harness) {
		lines.push(`Provider: ${status.harness.provider}`);
		if (status.harness.continuationKeyPresent) {
			lines.push('Continuation: active');
		}
	}
	if (status.active) {
		if (status.active.harnessProcessId) {
			lines.push(`Process: ${status.active.harnessProcessId.slice(0, 8)}`);
		}
		if (status.active.ghosttySurfaceId) {
			lines.push(`Ghostty: ${status.active.ghosttySurfaceId.slice(0, 8)}`);
		}
	}
	if (status.lastSeenAt) lines.push(`Last seen: ${new Date(status.lastSeenAt).toLocaleString()}`);
	return lines.join('\n');
}

export class BasicSidecarResponder implements SidecarResponder {
	private readonly deps: SidecarResponderDeps;

	constructor(deps: SidecarResponderDeps) {
		this.deps = deps;
	}

	async respond(
		input: NormalizedInput,
		_triage: TriageResult,
		context: TriageContext,
	): Promise<SidecarResponse> {
		const content = input.content.trim();
		const persona = context.persona ?? defaultPersona();
		const lower = content.toLowerCase();
		const now = this.deps.now?.() ?? new Date();

		const commandMatch = lower.match(/^\/(\w+)/);
		const command = commandMatch?.[1];

		if (command === 'status' && this.deps.getSessionStatus) {
			try {
				const status = await this.deps.getSessionStatus(input.projectId, context.sessionId);
				return {
					projectId: input.projectId,
					ui: input.ui,
					content: formatStatus(status),
					persona,
				};
			} catch (error) {
				return {
					projectId: input.projectId,
					ui: input.ui,
					content: `Status check failed: ${error instanceof Error ? error.message : String(error)}`,
					persona,
				};
			}
		}

		if (command === 'restart' && this.deps.restartSession) {
			try {
				await this.deps.restartSession(input.projectId, context.sessionId, 'sidecar');
				return {
					projectId: input.projectId,
					ui: input.ui,
					content: 'Restart requested. Give me a moment to bring things back up.',
					persona,
				};
			} catch (error) {
				return {
					projectId: input.projectId,
					ui: input.ui,
					content: `Restart failed: ${error instanceof Error ? error.message : String(error)}`,
					persona,
				};
			}
		}

		if (command === 'help') {
			return {
				projectId: input.projectId,
				ui: input.ui,
				content:
					'Quick commands:\n- /status — show session status\n- /restart — restart the session\n- /clear-session — clear Master history\n- /help — show this help\n\nNon-command messages are routed through Master, who can answer quick questions or hand work to Blaster.',
				persona,
			};
		}

		if (/what('s| is) (the )?time/i.test(content)) {
			return {
				projectId: input.projectId,
				ui: input.ui,
				content: `It’s ${now.toLocaleTimeString()} on ${now.toLocaleDateString()}.`,
				persona,
			};
		}

		if (/what('s| is) (the )?date/i.test(content)) {
			return {
				projectId: input.projectId,
				ui: input.ui,
				content: `Today is ${now.toLocaleDateString(undefined, { dateStyle: 'full' })}.`,
				persona,
			};
		}

		if (/^(hi|hello|hey)[\s!.]*$/i.test(content)) {
			return {
				projectId: input.projectId,
				ui: input.ui,
				content: 'Hey! What can I do for you?',
				persona,
			};
		}

		if (/^how are you/i.test(content)) {
			return {
				projectId: input.projectId,
				ui: input.ui,
				content: 'Running smooth. Want me to kick off any work?',
				persona,
			};
		}

		if (/^what are you (doing|working on)/i.test(content)) {
			return {
				projectId: input.projectId,
				ui: input.ui,
				content: 'I’m triaging incoming requests. Tell me what you need and I’ll route it.',
				persona,
			};
		}

		return {
			projectId: input.projectId,
			ui: input.ui,
			content: 'Got it. I can answer quick questions here or hand this off to the agent.',
			persona,
		};
	}
}
