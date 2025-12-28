import type { OobOutcome, OobRequest } from '@lherron/shared';

export interface PiAgentAdapter {
	runTask(
		req: OobRequest,
		context: { projectRoot: string; transcriptPath?: string },
	): Promise<OobOutcome>;
}

export class NoopPiAgentAdapter implements PiAgentAdapter {
	async runTask(_req: OobRequest): Promise<OobOutcome> {
		return {
			id: _req.id,
			ok: false,
			message: 'pi-agent adapter not configured',
		};
	}
}
