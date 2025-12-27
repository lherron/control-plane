import type { OobOutcome, OobRequest } from '@lherron/shared';
import type { PiAgentAdapter } from './pi-agent.js';

export class SidecarWorker {
	constructor(private readonly piAgent: PiAgentAdapter) {}

	async run(
		req: OobRequest,
		context: { projectRoot: string; transcriptPath?: string },
	): Promise<OobOutcome> {
		switch (req.kind) {
			case 'restart_session':
				return {
					id: req.id,
					ok: true,
					message: 'Restart requested',
					sideEffects: [{ t: 'session.restart', projectId: req.projectId, reason: 'sidecar' }],
				};
			case 'status':
				return {
					id: req.id,
					ok: true,
					message: 'Status requested',
				};
			case 'expand':
			case 'summarize':
				return this.piAgent.runTask(req, context);
			default:
				return {
					id: req.id,
					ok: false,
					message: `Unknown OOB kind: ${req.kind}`,
				};
		}
	}
}
