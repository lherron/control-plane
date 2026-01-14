Here’s a deeper, code-informed teardown of `RunManager` and a concrete refactor plan that gets you to a *real* lifecycle engine (explicit state machine + coherent components), without a “rewrite everything and pray” migration.

## What’s actually wrong with `RunManager` today (beyond “it’s big”)

`run-manager.ts` is currently **scheduler + executor + event projector + tool formatter + agent-spaces injector + persistence adapter + partial session transcript assembler** in one mutable class. That’s not just aesthetics — it’s why you already have correctness holes and why changes will keep breaking unrelated behavior.

### Concrete correctness/robustness issues I see in the current code

1) **Cancellation is broken in multiple ways.**  
`cancelRun()` mutates `targetRun.status = 'cancelled'` and sets `completedAt`, but:
- it **does not** call `setStatus()` → no ledger entry, no persistence via `persistRun()`, no consistent state transition logging.
- it **does not remove** the run from `queueBySession` or `activeBySession`. A queued run can still be started; an active run can keep blocking the queue.
- it **does not emit** the `run_cancelled` event (type exists in `shared/src/events.ts`), so UIs/subscribers don’t get a canonical lifecycle signal.

2) **Terminal state is not guarded; `completeRun()` can overwrite `cancelled` / `failed`.**  
`completeRun()` unconditionally calls `setStatus(..., 'completed')`. If a run is cancelled mid-flight but a `Stop`/`SessionEnd` hook arrives later, you can silently “resurrect” it as completed. That’s an invariants violation.

3) **Routing fallback can cross-contaminate sessions.**  
In `onHookEvent()`, if `cp_run_id` doesn’t match and `sessionId` isn’t present, you fall back to `getActiveRun(projectId)` (first active run for project). In multi-session scenarios (which you explicitly support via `activeBySession`/`queueBySession`), that is a footgun: a hook from session A can update session B’s run.

4) **The event stream is not lifecycle-consistent.**  
You emit `run_failed` on start errors, but you do *not* emit paired `agent_end`/`turn_end` in most non-happy paths. Cancellation emits neither. This makes downstream consumers do heuristics instead of logic.

5) **Tool output formatting is mixed with lifecycle and can lie.**  
In `PostToolUse`, `Write` and `Edit` special handling overwrites output based on input even if the hook says `is_error === true`. So you can show “Created file…” while the tool actually failed.

6) **State mutation is scattered; there’s no single authority.**  
Status is mutated via `setStatus()`, directly in `cancelRun()`, and implicitly through side effects (maps and run fields) across multiple methods. That guarantees future drift.

This is why you need an explicit state machine: not “because patterns”, but because you have **real invalid states already possible**.

---

## Target architecture (what you want to end up with)

Keep `RunManager` as a public façade initially (so you don’t ripple changes everywhere), but internally split into components with a **single lifecycle authority**.

### Core principle

**All run lifecycle changes flow through one function**:

- input: `(runId, LifecycleEvent | Command)`
- output: `(newState, sideEffectIntents[])`
- interpreter executes side effects (emit events, call backend, persist)

This gives you a *functional core / imperative shell* without forcing a full rewrite.

### Proposed components

You can implement these as classes or modules; the boundary is what matters:

1) **RunStore**
- Owns the maps: `byRunId`, `activeBySession`, `queueBySession`, `completedBySession`
- Owns persistence: `persistRun(buildRunDetail(run))`
- Exposes narrow methods: `get(runId)`, `getActive(sessionKey)`, `enqueue(run)`, `dequeue(sessionKey)`, `setActive(sessionKey, runId)`, `clearActive(sessionKey)`, `markCompleted(...)`, `removeFromQueue(...)`, etc.
- Absolutely no session backend calls, no event formatting, no agent spaces.

2) **RunStateMachine (pure)**
- Defines allowed states and transitions.
- Produces “effects” instead of performing them.
- Enforces invariants like “terminal states are absorbing”.

3) **RunScheduler**
- Owns “maybe start next” logic per sessionKey.
- Decides *what* should start next; does not decide *how* to start it.

4) **RunStarter**
- The current `startRun()` becomes this module.
- Responsibilities: gateway connectivity checks, project existence, session ensureStarted, prompt composition, sendUserPrompt.
- Does *not* update maps directly; it returns success/failure back to lifecycle engine.

5) **PromptComposer**
- Takes: base prompt + runtime patches + injections + agent-space skills
- Returns: final prompt and a traceable “composition report” (useful for debugging)

6) **AgentSpacesPreparer**
- Everything in `startRun()` that materializes agent spaces, reads skill files, dedupes, syncs injections, configures pluginDirs belongs here.
- `RunStarter` calls this and gets back `(skillsMarkdown[], maybeUpdatedSessionRecord)`.

7) **HookEventHandler**
- Consumes hook payloads and returns lifecycle events like `ToolStarted`, `ToolFinished`, `RunStopObserved`, etc.
- Tool output formatting extracted to `ToolOutputFormatter` underneath it.

8) **RunEventProjector**
- Owns emission of `run_started`, `agent_start`, `turn_start`, message events, tool events, `run_completed`, `run_failed`, `run_cancelled`, etc.
- Owns correlation IDs (`turnId`, `messageId`) instead of hiding them in `RunManager.turnIds`.

This is the “coherent components” part.

---

## The explicit state machine

Don’t overthink it. Your existing `RunStatus` strings are already basically a state machine. The refactor is to make it **explicit + enforced**.

### States
Use your current `RunStatus` as phases:

- `queued`
- `launched` (terminal-launched, pre-hook)
- `injecting`
- `running`
- `awaiting_permission`
- terminal: `completed | failed | cancelled`

### Transition rules (minimum viable)

Allowed transitions (examples, not exhaustive):

- `queued -> injecting` (scheduler starts it)
- `injecting -> running` (after session started + prompt sent)
- `running -> awaiting_permission` (permission request)
- `awaiting_permission -> running` (decision)
- `{queued, launched, injecting, running, awaiting_permission} -> cancelled` (cancel)
- `{injecting, running, awaiting_permission} -> failed` (error)
- `{running, awaiting_permission} -> completed` (Stop/SessionEnd)

Disallowed transitions that must become no-ops or errors:
- `cancelled -> completed`
- `failed -> completed`
- `completed -> anything`

Make terminal states absorbing.

### Side effects tied to transitions (this is key)

Examples:
- On `queued -> injecting`: emit nothing yet; set active slot for sessionKey; persist status; ledger `run.state`.
- On `injecting -> running`: emit `run_started`, `agent_start`, `turn_start`, user message events.
- On any transition to terminal: emit `turn_end`/`agent_end` if a turn was started; emit `run_*` terminal event; clear active slot; scheduler kicks `maybeStartNext`.

This is how you stop lifecycle holes.

---

## Migration plan (PR-sized, low-risk, actually doable)

The goal is incremental extraction with guard rails, not a “big bang”.

### PR 1: Fix the lifecycle holes *before* refactoring
This is cheap and immediately reduces risk.
- Make `cancelRun()` call a single internal method that:
  - transitions via `setStatus()` (or new `transitionStatus()`)
  - removes from `queueBySession` if queued
  - clears `activeBySession` if active
  - emits `run_cancelled`
  - triggers `maybeStartNext()`
  - persists
- Add a terminal guard at top of `completeRun()`:
  - if `run.status` is `cancelled|failed|completed`, **do nothing** (or log + no-op).
- Change hook routing: **remove fallback to `getActiveRun(projectId)` for hooks that include any session hint**. If you can’t resolve run deterministically, drop the hook (and log it). This prevents cross-session poisoning.

You can do this without changing any public API.

### PR 2: Introduce `RunStore` and stop touching maps directly
- Move the following into `run-store.ts`:
  - the maps
  - `persistRun()`
  - `buildRunDetail()`
  - helper methods for active/queue/completed updates
- `RunManager` becomes “store + orchestrator” instead of “store + orchestrator + everything”.
- Add assertions in `RunStore` for invariants:
  - if a run is `running|injecting|awaiting_permission`, it must be in `activeBySession`
  - queued runs must be in exactly one queue
  - terminal runs must not be in active or queue

### PR 3: Add the real `RunStateMachine` (even if small)
- Create `run-state-machine.ts` with:
  - a transition table
  - a function like `transition(run, event) -> { runPatch, effects[] }`
- Start by routing *only* `setStatus()` through it. Keep surface area small.
- Replace direct `run.status = ...` with machine transitions.
- Update PermissionManager’s `setRunStatus` usage to a narrower call if possible (e.g., `runs.onPermissionStateChange(...)`) but you can postpone and keep `setStatus` as long as it uses the machine.

### PR 4: Extract `RunStarter` (shrink `startRun()` to 30–60 LOC)
- Move the entire `startRun()` body into `run-starter.ts`.
- `RunManager` calls:
  1) transition `queued -> injecting`
  2) `await starter.start(run)`
  3) transition `injecting -> running` and emit start events

This splits orchestration from “how to start”.

### PR 5: Extract `AgentSpacesPreparer` + `PromptComposer`
- Move agent-space materialization + skill loading + injection sync into `agent-spaces-preparer.ts`.
- Move patch/injection prompt assembly into `prompt-composer.ts`.
- `RunStarter` becomes:
  - resolve project/session
  - `agentSpaces.prepare(...)`
  - `promptComposer.compose(...)`
  - `session.ensureStarted(...)`
  - `session.sendUserPrompt(...)`

### PR 6: Extract hook handling and tool history formatting
- Create `tool-output-formatter.ts`:
  - `format(toolName, toolInput, toolResponse, isError) -> {summary, output, details}`
  - Fix the “Write/Edit lie on failure” issue: only apply pretty formatting when `!isError`, or include error prominently.
- Create `hook-event-handler.ts` that turns hook payloads into lifecycle events and tool history updates.
- RunManager’s `onHookEvent()` becomes a thin adapter:
  - resolve runId
  - `handler.handle(run, hook)` → events/patches
  - apply via state machine/store

### PR 7: Extract completion into `RunCompleter` + make terminal transitions consistent
- `RunCompleter.complete(run, hook)`:
  - computes output (transcript path vs last_response)
  - fetches sdkSessionId
  - emits correct event sequence exactly once
- Ensure all terminal outcomes produce consistent event closure:
  - if turn started → always `turn_end`
  - if agent started → always `agent_end`
  - always one of `run_completed|run_failed|run_cancelled`

### PR 8: Remove the “first active run for project” fallback
This is the last step because it may ripple:
- Deprecate `getActiveRun(projectId)` usage for anything that can be session-scoped.
- Require either `runId` or `sessionId` to mutate a run.
- Keep `getActiveRun(projectId)` only for legacy UI/status calls, not for routing events.

This is the step that makes multi-session actually safe.

---

## Tests you should add (or you’ll just re-break it)

You don’t need a huge suite, but you need tests that lock down invariants.

1) **State machine tests** (pure, fast):
- queued → injecting → running → completed
- running → awaiting_permission → running
- cancel from queued, injecting, running, awaiting_permission
- terminal states absorbing (cancel then stop hook does not complete)

2) **Scheduler tests**:
- enqueue 3 runs → only 1 active, others queued
- cancel active → next starts
- cancel queued → it never starts

3) **Hook handler tests**:
- PreToolUse creates/updates toolHistory entry
- PostToolUse updates the same entry by toolUseId
- approval info attached if recorded
- Write/Edit formatting respects `is_error`

4) **Integration-ish test with fake session backend**:
- startRun success path emits expected event order
- startRun failure emits run_failed and clears active slot

Given you already use `node:test`, you can keep it pure TS compiled to `dist/tests`.

---

## What “done” looks like (acceptance criteria)

- `run-manager.ts` shrinks from ~2k LOC to a thin façade (ideally <300–400 LOC).
- All status changes go through one transition function.
- Cancel is correct and idempotent.
- Hooks cannot update the wrong session/run.
- Every run that starts a turn also ends a turn (or never starts it).
- Adding a new backend or a new hook type does not require touching queue logic + persistence + event emission in the same PR.

If you want, I can also sketch the exact TypeScript shapes for `LifecycleEvent`, `Effect`, and the `transition()` signature so you can implement PR 3 without guessing.
