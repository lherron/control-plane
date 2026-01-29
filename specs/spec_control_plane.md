../asp-session-separation is the worktree for the ASP changes (complete)

# Control-Plane Spec: CP-Canonical Sessions + Runtime Attachments (tmux pane + ghostty surface)

**Status:** Draft spec for a breaking-change rewrite (after agent-spaces rewrite).  
**Scope:** Changes required in `control-plane` to realize the canonical model as written in the reference doc and additional notes, including new runtime/process state and event taxonomy.

---

## 0) Canonical intent (separation of concerns)

The to-be model makes **CP session** the only “session” primitive and cleanly separates:

1) **Work units** — Runs / turns (CP-initiated units of work)  
2) **Continuity** — provider-typed `HarnessContinuationKey` stored on CP session  
3) **Runtime execution + attachments** — harness process + tmux pane + ghostty surface (CP owned)

This implies:
- Runs stop carrying provider continuity IDs.
- Session runtime facts are *not* run events (often no runId).
- Session log JSONL becomes the natural durable record for session-runtime history.

---

## 1) Canonical terminology (CP)

- **CP session**: canonical orchestration record; only “session” noun in the system.
- **HarnessContinuationKey**: provider-native opaque continuation pointer typed by provider.
- **HarnessProcess** (`HarnessProcess` class name): in-flight process executing a harness frontend for a CP session.
- **tmux pane**: reattach metadata; does not define running state.
- **ghostty surface**: canonical noun for a Ghostty UI surface (env: `GHOSTTY_SURFACE_UUID`).

---

## 2) Model changes (shared types, DB, runtime)

### 2.1 SessionRecord (breaking)
Replace provider/session-id leakage with a single continuity field.

**Old:** `SessionRecord.harnessSessionId?: string` plus backend-specific `backend.sessionId`, `SessionStatus.sdkSessionId`, `claudeSessionId`, etc.  
**New:** `SessionRecord.harness: { provider, continuationKey? }` and `active` runtime bindings.

Proposed shape (conceptual, not persistence):

```ts
type ProviderDomain = 'anthropic' | 'openai' | 'unknown';
type HarnessContinuationKey = string;

type TmuxPaneRef = { execTarget: { kind:'local' } | { kind:'remote', remoteRef:string }; paneId: string };

type SessionRuntimeBinding = {
  harnessProcessId?: string;
  tmuxPane?: TmuxPaneRef;
  ghosttySurfaceId?: string;
};

export interface SessionRecord {
  sessionId: SessionId;            // CP canonical id
  projectId: ProjectId;
  status: 'active' | 'archived';
  createdAt: number;
  lastActivityAt: number;
  name?: string;
  description?: string;

  backendKind: SessionBackendKind; // keep ('asp'|'mock'|'playback') unless simplifying further
  backend?: Record<string, unknown>; // backend config only; no continuation id here

  workItemId?: WorkItemId;
  roleName?: WorkItemRoleName;

  harness: {
    provider: ProviderDomain;
    continuationKey?: HarnessContinuationKey;
  };

  active?: SessionRuntimeBinding;
}
```

### 2.2 Runs are work units; add optional bridge pointers
Runs remain “one CP-initiated unit of work.” They are not responsible for interactive process lifecycle.

Recommended minimal run additions (optional, bridge-only):
- `harnessProcessId?: HarnessProcessId`
- `ghosttySurfaceId?: GhosttySurfaceId` (only if a run is UX-tied to a surface)

No provider continuity ids live on runs.

### 2.3 HarnessProcess: new first-class runtime model (persisted)
Introduce a `harness_processes` repository/table and in-memory manager.

`HarnessProcess` records:
- provider domain + harness frontend
- interactionMode + ioMode
- execTarget (local/remote) + native handle (PID or opaque remote handle)
- status: starting/running/exited/unknown
- optional tmux pane ref + ghostty surface id (reattach/render metadata)

---

## 3) Event model changes (WS protocol + persistence)

### 3.1 Session runtime events: new event taxonomy branch
Your WS envelope already supports `runId?:` so session-runtime events can be delivered without forcing them into run lifecycles.

Extend:

```ts
// old:
type RexSessionEvent = AgentEvent | RunLifecycleEvent | PermissionEvent | UtilityEvent;

// new:
type RexSessionEvent =
  | AgentEvent
  | RunLifecycleEvent
  | PermissionEvent
  | UtilityEvent
  | SessionRuntimeEvent;
```

`SessionRuntimeEvent` union (names flexible; intent fixed):

- `continuation_key_observed` { provider, continuationKey }
- `harness_process_started` { harnessProcessId, provider, frontend, interactionMode, ioMode, execTarget }
- `harness_process_exited` { harnessProcessId, exitCode? }
- `tmux_pane_bound` / `tmux_pane_unbound` { tmuxPane }
- `ghostty_surface_bound` / `ghostty_surface_unbound` { ghosttySurfaceId }

**Key rule:** these events are session-scoped facts and often have **no runId**.

### 3.2 Remove provider continuity IDs from run lifecycle events
Current `run_completed` and core `agent_start/agent_end` events carry `sdkSessionId`. Under the new model:

- remove `sdkSessionId` from those events
- emit `continuation_key_observed` as a session-runtime event when a key first appears/updates

This ensures a single canonical continuity location: CP session record.

### 3.3 SessionEventsSnapshot must address runtime state
Two coherent options; choose one as canonical:

**Option A (single-channel):** include `sessionRuntime` summary in `SessionEventsSnapshot`  
**Option B (split):** runtime state fetched from CP session API separately

This spec selects **Option A** to keep terminals/late-joiners self-contained:

```ts
export interface SessionEventsSnapshot {
  seq: number;
  focusedRunId?: RunId;
  runs: RunSummary[];
  replay?: ReplayEntry[];
  replayInfo?: ReplayInfo;

  sessionRuntime?: {
    provider: ProviderDomain;
    continuationKeyPresent: boolean;
    active?: {
      harnessProcessId?: string;
      tmuxPane?: TmuxPaneRef;
      ghosttySurfaceId?: string;
      harnessProcessStatus?: 'starting'|'running'|'exited'|'unknown';
    };
  };
}
```

### 3.4 Persistence split becomes intentional
- `run_events` table remains run-scoped event durability (replay a run after cache expiration).
- **session log JSONL** becomes the durable record for:
  - continuation key appearance
  - harness process lifecycle
  - tmux/surface binding changes
  - other session-scoped facts

Do **not** push session-runtime events into `run_events` just for durability.

### 3.5 Session log meta extension (optional but recommended)
Extend `meta.json` for quick inspection (still `v:1` structurally):

- `provider`
- `lastSeenContinuationKey?` or `continuationKeyPresent: boolean`
- `lastActiveBindings` (pane/surface/process id)

---

## 4) SessionStatus model (breaking)

Current `SessionStatus` mixes pid + sdkSessionId + claudeSessionId. Replace with runtime summary:

```ts
export interface SessionStatus {
  projectId: ProjectId;
  sessionId?: SessionId; // CP session id
  healthy: boolean;

  backendKind: SessionBackendKind;

  harness: { provider: ProviderDomain; continuationKeyPresent: boolean };

  active?: {
    harnessProcessId?: string;
    harnessProcessStatus?: 'starting'|'running'|'exited'|'unknown';
    execTarget?: { kind:'local' } | { kind:'remote', remoteRef:string };
    nativeHandle?: string; // PID or opaque handle
    tmuxPane?: TmuxPaneRef;
    ghosttySurfaceId?: string;
  };

  lastSeenAt?: number;
}
```

---

## 5) Terminal + SDK separation (final boundary)

### 5.1 Control-plane owns terminals and mux
CP is the only layer that:
- creates/destroys/binds ghostty surfaces
- creates/binds tmux panes (or runs raw OS processes)
- manages attach/reattach state

### 5.2 Agent-spaces stays unaware of tmux/ghostty
Agent-spaces only:
- materializes spaces
- provides `ProcessInvocationSpec` for CLI harnesses
- executes nonInteractive SDK turns and returns observed continuation keys

### 5.3 SDK execution remains in agent-spaces (final)
CP orchestrates runs and state; agent-spaces remains the harness backend boundary for SDK execution.

---

## 6) Code changes required (control-plane repo)

### 6.1 Shared package changes (`packages/shared`)
- Update canonical types:
  - `SessionRecord` -> include `harness.provider` + `harness.continuationKey?` + `active?`
  - remove `harnessSessionId` from `SessionRecord` and `SessionBackendRef`
  - add `ProviderDomain`, `HarnessContinuationKey`, `TmuxPaneRef`, `GhosttySurfaceId`, `HarnessProcessId`
- Update event schemas:
  - remove `sdkSessionId` fields from `AgentStartEvent/AgentEndEvent` and `run_completed`
  - add `SessionRuntimeEvent` union and schemas
  - update snapshot schema with `sessionRuntime` (Option A)

### 6.2 Session repository changes
`SessionRepositoryDb`:
- replace `harness_session_id` handling with `harness_provider` + `harness_continuation_key`
- add read/write of `active_*` runtime binding fields

### 6.3 New HarnessProcess repository + manager
Add `HarnessProcessRepositoryDb`:
- create/read/update process rows
- query active process for a session
- record status transitions and attachment metadata

Add runtime manager to:
- spawn local processes (direct or via tmux)
- track pid/exit code and reconcile status
- update session active bindings

### 6.4 Session-agent-spaces backend rewrite (`packages/session-agent-spaces`)
- Replace `updateHarnessSessionId` with `updateContinuationKey(provider,key)` on CP session record.
- Use agent-spaces:
  - `runTurnNonInteractive` for SDK turns
  - `buildProcessInvocationSpec` when CP wants to spawn a CLI harness process
- Remove all “sdkSessionId” propagation in run events; replace with session runtime event or session record update.

### 6.5 Gateway-terminal / terminal router updates
- Replace any “resume by sdkSessionId” API with “resume by cpSessionId” (CP looks up continuation key).
- Surface binding:
  - when a terminal connects with `GHOSTTY_SURFACE_UUID`, CP binds it to the CP session active surface id
  - enforce active uniqueness (1 surface ↔ 1 CP session)

---

## 7) Database schema changes + migration

### 7.1 Summary of DB changes
- **sessions** table:
  - replace `harness_session_id` → `(harness_provider, harness_continuation_key)`
  - add `active_harness_process_id`, `active_tmux_pane_json`, `active_ghostty_surface_id`, `runtime_updated_at`
  - add uniqueness index on `active_ghostty_surface_id` (active uniqueness)

- new **harness_processes** table:
  - persisted process history + attachment metadata

- **runs** table:
  - add optional `harness_process_id` (bridge)

### 7.2 Fully formed migration script (SQLite)

A new migration file: `packages/control-plane/src/db/migrations/029-cp-session-runtime-model.ts`  
(see separate script in this response bundle; also included as pure SQL).

---

## 8) Phased implementation plan (CP executed after agent-spaces)

### Phase CP-1 — Shared type + schema cutover
- Update `packages/shared` types + zod schemas
- Update all compile breakpoints in CP packages
- Introduce `SessionRuntimeEvent` types but do not emit yet (stubs)

**Exit criteria:** `bun test` passes for shared and CP compilation passes.

### Phase CP-2 — DB migration + repositories
- Implement migration 029
- Update `SessionRepositoryDb` to new columns
- Add `HarnessProcessRepositoryDb`

**Exit criteria:** tests pass; creating sessions works; session list shows provider/continuation fields.

### Phase CP-3 — Continuity relocation (remove sdkSessionId)
- Update `session-agent-spaces` backend to:
  - persist continuation key onto CP session record
  - emit `continuation_key_observed` session-runtime event when first discovered
- Remove `sdkSessionId` fields from any events/payloads.

**Exit criteria:** a nonInteractive run produces a session runtime event and updates session record.

### Phase CP-4 — Runtime attachment management (process/pane/surface)
- Implement harness process lifecycle + active binding updates
- Record tmux pane + ghostty surface bindings in session record and session log
- Emit session runtime events for binding changes

**Exit criteria:** CP can spawn an interactive/headless CLI harness process via ProcessInvocationSpec and track it.

### Phase CP-5 — Gateway-terminal + UX wiring
- Bind ghostty surfaces to CP sessions
- Add “reattach” using tmux pane ref + surface id + process handle
- Ensure late join snapshot includes `sessionRuntime` summary

**Exit criteria:** terminal attach/resume is reliable and consistent with invariants.

---

## 9) Acceptance criteria (system-level)

- CP session is the only “session” primitive exposed externally.
- Continuity is stored only on CP session (`provider + continuationKey?`), not run-scoped.
- tmux pane and ghostty surface are first-class runtime attachments tracked by CP.
- run events persist run-scoped activity; session log persists session-runtime facts.
- Agent-spaces remains unaware of tmux/ghostty and returns structured invocation specs for CLI harnesses.
