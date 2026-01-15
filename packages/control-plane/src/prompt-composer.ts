import type { CodeInjection, ProjectId, RunId, SessionId } from '@lherron/shared';
import { createLogger } from '@lherron/shared';
import type { AgentSpaceSkill } from './agent-spaces-preparer.js';
import type { InjectionRegistry } from './injection-registry.js';
import { applyPromptPatches } from './prompt-patches.js';
import type { RuntimePatchStore } from './runtime-patch-store.js';

const log = createLogger({ component: 'control-plane' });

export interface PromptComposeResult {
	prompt: string;
	patchedPrompt: string;
	runInjections: CodeInjection[];
	skillInjections: CodeInjection[];
	hookInjections: CodeInjection[];
	toolInjections: CodeInjection[];
}

export class PromptComposer {
	constructor(
		private readonly deps: {
			runtimePatches: RuntimePatchStore;
			injections: InjectionRegistry;
		},
	) {}

	compose(options: {
		projectId: ProjectId;
		runId: RunId;
		sessionId?: SessionId;
		basePrompt: string;
		agentSpaceSkills?: AgentSpaceSkill[];
	}): PromptComposeResult {
		const { projectId, runId, sessionId, basePrompt } = options;
		const agentSpaceSkills = options.agentSpaceSkills ?? [];

		const sessionPatches = sessionId ? this.deps.runtimePatches.getSessionPatches(sessionId) : [];
		const runPatches = sessionId ? this.deps.runtimePatches.consumeRunPatches(sessionId) : [];
		const userPromptPatches = [...sessionPatches, ...runPatches].filter(
			(patch) => (patch.target ?? 'composedPrompt') === 'userPrompt',
		);
		const patchedPrompt =
			userPromptPatches.length > 0
				? applyPromptPatches(basePrompt, userPromptPatches).after
				: basePrompt;

		const runInjections = sessionId ? this.deps.injections.consumeRunInjections(sessionId) : [];
		const skillInjections = runInjections.filter((entry) => entry.kind === 'skill');
		const hookInjections = runInjections.filter((entry) => entry.kind === 'hook');
		const toolInjections = runInjections.filter((entry) => entry.kind === 'tool');

		log.info('run.injections', {
			message: 'Resolved runtime injections for run',
			trace: { projectId, runId, sessionId },
			data: {
				agentSpaceSkills: agentSpaceSkills.map((skill) => skill.name),
				skills: skillInjections.map((entry) => entry.name),
				hooks: hookInjections.map((entry) => entry.name),
				tools: toolInjections.map((entry) => entry.name),
			},
		});

		const allSkillMarkdown = [
			...agentSpaceSkills.map((skill) => skill.markdown),
			...skillInjections.map((entry) => entry.markdown),
		];
		const prompt =
			allSkillMarkdown.length > 0
				? `${patchedPrompt}\n\n${allSkillMarkdown.join('\n\n')}`
				: patchedPrompt;

		return {
			prompt,
			patchedPrompt,
			runInjections,
			skillInjections,
			hookInjections,
			toolInjections,
		};
	}
}
