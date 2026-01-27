import type { RalphConfig } from './schemas.js';
import { RalphConfigSchema } from './schemas.js';

const PLAN_PROMPT_BASE = `0a. Study \`specs/*\` with up to 50 parallel Sonnet subagents to learn the application specifications.
0b. Study @IMPLEMENTATION_PLAN.md (if present) to understand the plan so far.
0c. Study \`packages/shared/*\` with up to 50 parallel Sonnet subagents to understand shared utilities & components.
0d. For reference, the application source code is in \`packages/*\`.

1. Study @IMPLEMENTATION_PLAN.md (if present; it may be incorrect) and use up to 50 Sonnet subagents to study existing source code in \`packages/*\` and compare it against \`specs/*\`. Use an Opus subagent to analyze findings, prioritize tasks, and create/update @IMPLEMENTATION_PLAN.md as a bullet point list sorted in priority of items yet to be implemented. ultrathink. Consider searching for TODO, minimal implementations, placeholders, skipped/flaky tests, and inconsistent patterns. Study @IMPLEMENTATION_PLAN.md to determine starting point for research and keep it up to date with items considered complete/incomplete using subagents.

IMPORTANT: Plan only. Do NOT implement anything. Do NOT assume functionality is missing; confirm with code search first. Treat \`packages/shared\` as the project's standard library for shared utilities and components. Prefer consolidated, idiomatic implementations there over ad-hoc copies.

ULTIMATE GOAL: We want to achieve the project goals defined in specs/*. Consider missing elements and plan accordingly. If an element is missing, search first to confirm it doesn't exist, then if needed author the specification at specs/FILENAME.md. If you create a new element then document the plan to implement it in @IMPLEMENTATION_PLAN.md using a subagent.`;

const BUILD_PROMPT_BASE = `0a. Study \`specs/*\` with up to 500 parallel Sonnet subagents to learn the application specifications.
0b. Study @IMPLEMENTATION_PLAN.md.
0c. For reference, the application source code is in \`packages/*\`.

1. Your task is to implement functionality per the specifications using parallel subagents. Follow @IMPLEMENTATION_PLAN.md and choose the most important item to address. Before making changes, search the codebase (don't assume not implemented) using Sonnet subagents. You may use up to 500 parallel Sonnet subagents for searches/reads and only 1 Sonnet subagent for build/tests. Use Opus subagents when complex reasoning is needed (debugging, architectural decisions).
2. After implementing functionality or resolving problems, run the tests for that unit of code that was improved. If functionality is missing then it's your job to add it as per the application specifications. Ultrathink.
3. After you discover issues, immediately update @IMPLEMENTATION_PLAN.md with your findings using a subagent. When resolved, update and remove the item.
4. When the tests pass, update @IMPLEMENTATION_PLAN.md, then \`git add -A\` then \`git commit\` with a message describing the changes. After the commit, \`git push\`.

99999. Important: When authoring documentation, capture the why — tests and implementation importance.
999999. Important: Single sources of truth, no migrations/adapters. If tests unrelated to your work fail, resolve them as part of the increment.
9999999. As soon as there are no build or test errors create a git tag. If there are no git tags start at 0.0.0 and increment patch by 1 for example 0.0.1 if 0.0.0 does not exist.
99999999. You may add extra logging if required to debug issues.
999999999. Keep @IMPLEMENTATION_PLAN.md current with learnings using a subagent — future work depends on this to avoid duplicating efforts. Update especially after finishing your turn.
9999999999. When you learn something new about how to run the application, update @AGENTS.md using a subagent but keep it brief. For example if you run commands multiple times before learning the correct command then that file should be updated.
99999999999. For any bugs you notice, resolve them or document them in @IMPLEMENTATION_PLAN.md using a subagent even if it is unrelated to the current piece of work.
999999999999. Implement functionality completely. Placeholders and stubs waste efforts and time redoing the same work.
9999999999999. When @IMPLEMENTATION_PLAN.md becomes large periodically clean out the items that are completed from the file using a subagent.
99999999999999. If you find inconsistencies in the specs/* then use an Opus 4.5 subagent with 'ultrathink' requested to update the specs.
999999999999999. IMPORTANT: Keep @AGENTS.md operational only — status updates and progress notes belong in \`IMPLEMENTATION_PLAN.md\`. A bloated AGENTS.md pollutes every future loop's context.`;

const REPORT_REQUIREMENT = `

---

At the very end of your final assistant message for this run, output a single machine-readable JSON report wrapped in <RALPH_REPORT>...</RALPH_REPORT> tags.

Rules:
- The report MUST be valid JSON (no trailing commas).
- The report MUST be the last thing in the message.
- Do NOT wrap the JSON in a markdown code fence.

Schema (minimum):
{
  "done": boolean,
  "summary": string,
  "completed"?: string[],
  "remaining"?: string[],
  "tests"?: { "ran"?: string[], "pass"?: boolean, "notes"?: string }
}
`;

export const DEFAULT_RALPH_CONFIG: RalphConfig = RalphConfigSchema.parse({
	v: 1,
	enabled: true,
	plannerRoleName: 'ralph-planner',
	builderRoleName: 'ralph-builder',
	sessionPolicy: 'resume-or-new',
	maxPlanIterations: 10,
	maxBuildIterations: 25,
	maxConsecutiveFailures: 3,
	tickIntervalMs: 1500,
	report: { tag: 'RALPH_REPORT' },
	spec: { materialize: true, dir: 'specs' },
	artifacts: { implementationPlanPath: 'IMPLEMENTATION_PLAN.md', agentsMdPath: 'AGENTS.md' },
	prompts: {
		plan: `${PLAN_PROMPT_BASE}${REPORT_REQUIREMENT}`,
		build: `${BUILD_PROMPT_BASE}${REPORT_REQUIREMENT}`,
	},
});

export function getDefaultRalphConfig(): RalphConfig {
	// Return a fresh object so callers can safely mutate before validation.
	return JSON.parse(JSON.stringify(DEFAULT_RALPH_CONFIG)) as RalphConfig;
}
