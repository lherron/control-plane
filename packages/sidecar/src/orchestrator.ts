import type { OobOutcome, OobRequest, ProjectId } from '@lherron/shared';
import type { SidecarWorker } from './worker.js';

export type SidecarContextResolver = (
	projectId: ProjectId,
) => { projectRoot: string; transcriptPath?: string } | undefined;

export class SidecarOrchestrator {
	private readonly lanes = new Map<ProjectId, Promise<void>>();

	constructor(
		private readonly worker: SidecarWorker,
		private readonly resolveContext: SidecarContextResolver,
	) {}

	submit(req: OobRequest): Promise<OobOutcome> {
		const context = this.resolveContext(req.projectId);
		if (!context) {
			return Promise.resolve({
				id: req.id,
				ok: false,
				message: `Unknown projectId: ${req.projectId}`,
			});
		}

		const prior = this.lanes.get(req.projectId) ?? Promise.resolve();

		let settle: (outcome: OobOutcome) => void;
		const outcomePromise = new Promise<OobOutcome>((resolve) => {
			settle = resolve;
		});

		const next = prior
			.catch(() => {
				// lane errors should not block subsequent work
			})
			.then(async () => {
				const outcome = await this.worker.run(req, context);
				settle(outcome);
			})
			.then(() => {
				// keep lane alive
			});

		this.lanes.set(req.projectId, next);
		return outcomePromise;
	}
}
