import { randomUUID } from 'node:crypto';
import type { ProjectId, Run, SessionBackend, SessionId } from '@lherron/shared';
import { createLogger, extractLastAssistantResponse } from '@lherron/shared';
import type { EmitEvent } from './hook-event-handler.js';
import { truncateText } from './run-text.js';

const log = createLogger({ component: 'control-plane' });

const MAX_RESPONSE_BYTES = Number.parseInt(process.env.CP_RUN_RESPONSE_MAX_BYTES || '131072', 10);

export class RunCompleter {
	constructor(
		private readonly deps: {
			session: SessionBackend;
			emitEvent: EmitEvent;
			setStatus: (projectId: ProjectId, runId: string, status: Run['status']) => void;
		},
	) {}

	async complete(options: {
		projectId: ProjectId;
		run: Run;
		hook: Record<string, unknown>;
		sessionId?: SessionId;
		turnId?: string;
	}): Promise<{ output: string; sdkSessionId?: string }> {
		const { projectId, run, hook, sessionId, turnId } = options;
		const transcriptPath =
			typeof hook.transcript_path === 'string' ? hook.transcript_path : undefined;
		const lastResponse = typeof hook.last_response === 'string' ? hook.last_response : undefined;

		let sdkSessionId: string | undefined;
		try {
			const status = await this.deps.session.status(projectId, sessionId);
			sdkSessionId = status.sdkSessionId;
		} catch {
			// Ignore - sdkSessionId will be undefined
		}
		if (sdkSessionId) {
			log.info('run.sdk-session', {
				message: 'Resolved SDK session id for run',
				trace: { projectId, runId: run.runId, sessionId },
				data: { sdkSessionId },
			});
		}

		let output: string;
		if (transcriptPath) {
			output = extractLastAssistantResponse(transcriptPath);
		} else if (lastResponse) {
			output = lastResponse;
		} else {
			output = '[completed]';
		}

		const now = Date.now();
		this.deps.setStatus(projectId, run.runId, 'completed');
		run.completedAt = now;

		if (output !== '[completed]') {
			const response = truncateText(output, MAX_RESPONSE_BYTES);
			run.finalOutput = response.value;
			run.finalOutputTruncated = response.truncated;
		}

		if (output !== '[completed]') {
			const assistantMessageId = randomUUID();
			this.deps.emitEvent(
				projectId,
				{
					type: 'message_start',
					messageId: assistantMessageId,
					message: {
						role: 'assistant',
						content: output,
					},
				},
				run.runId,
				sessionId,
			);
			this.deps.emitEvent(
				projectId,
				{
					type: 'message_end',
					messageId: assistantMessageId,
					message: {
						role: 'assistant',
						content: output,
					},
				},
				run.runId,
				sessionId,
			);
		}

		this.deps.emitEvent(
			projectId,
			{
				type: 'turn_end',
				turnId,
			},
			run.runId,
			sessionId,
		);

		this.deps.emitEvent(
			projectId,
			{
				type: 'agent_end',
				sessionId: sessionId ?? run.runId,
				sdkSessionId,
				reason: 'completed',
			},
			run.runId,
			sessionId,
		);

		this.deps.emitEvent(
			projectId,
			{
				type: 'run_completed',
				runId: run.runId,
				projectId,
				completedAt: now,
				...(output !== '[completed]' && { finalOutput: output }),
				...(sdkSessionId && { sdkSessionId }),
			},
			run.runId,
			sessionId,
		);

		return { output, sdkSessionId };
	}
}
