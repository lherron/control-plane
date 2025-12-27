import type { OobOutcome, OobRequest, SpaceId } from '@lherron/shared';
import type { SidecarWorker } from './worker.js';

export type SidecarContextResolver = (
	spaceId: SpaceId,
) => { spaceRoot: string; transcriptPath?: string } | undefined;

export class SidecarOrchestrator {
	private readonly lanes = new Map<SpaceId, Promise<void>>();

	constructor(
		private readonly worker: SidecarWorker,
		private readonly resolveContext: SidecarContextResolver,
	) {}

	submit(req: OobRequest): Promise<OobOutcome> {
		const context = this.resolveContext(req.spaceId);
		if (!context) {
			return Promise.resolve({
				id: req.id,
				ok: false,
				message: `Unknown spaceId: ${req.spaceId}`,
			});
		}

		const prior = this.lanes.get(req.spaceId) ?? Promise.resolve();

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

		this.lanes.set(req.spaceId, next);
		return outcomePromise;
	}
}
