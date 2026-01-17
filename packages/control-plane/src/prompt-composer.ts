import type { ProjectId, RunId, SessionId } from '@lherron/shared';
import { applyPromptPatches } from './prompt-patches.js';
import type { RuntimePatchStore } from './runtime-patch-store.js';

export interface PromptComposeResult {
	prompt: string;
	patchedPrompt: string;
}

export class PromptComposer {
	constructor(
		private readonly deps: {
			runtimePatches: RuntimePatchStore;
		},
	) {}

	compose(options: {
		projectId: ProjectId;
		runId: RunId;
		sessionId?: SessionId;
		basePrompt: string;
	}): PromptComposeResult {
		const { sessionId, basePrompt } = options;

		const sessionPatches = sessionId ? this.deps.runtimePatches.getSessionPatches(sessionId) : [];
		const runPatches = sessionId ? this.deps.runtimePatches.consumeRunPatches(sessionId) : [];
		const userPromptPatches = [...sessionPatches, ...runPatches].filter(
			(patch) => (patch.target ?? 'composedPrompt') === 'userPrompt',
		);
		const patchedPrompt =
			userPromptPatches.length > 0
				? applyPromptPatches(basePrompt, userPromptPatches).after
				: basePrompt;

		const prompt = patchedPrompt;

		return {
			prompt,
			patchedPrompt,
		};
	}
}
