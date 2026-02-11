## Rename + generalize `PostStartPlan`

Rename `PostStartPlan` → **`TerminalControlPlan`** and treat it as a reusable “terminal scripting” object that can be applied:

1) as part of a launch (after surfaces/panes exist), **and**  
2) later, via a dedicated endpoint, to drive an existing terminal binding.

This avoids “post-start” semantics and makes it a first-class control surface.

---

## High-level architecture

### Separation boundary (hard line)
**Terminal layer** owns: Ghostty surface creation, tmux pane/session hosting, env/cwd application, and generic terminal control actions.

**CP layer** owns: CP session + run + work linkage, agent-spaces planning (argv/env), tool/prompt/preset semantics, resume/continuation selection, and harness bindings.

The explicit interface between them is a **`LaunchPlan`** that the terminal layer can execute without knowing anything about CP.

---

## API surface (breaking changes, immediate migration)

### Terminal (non-CP)

- **POST `/api/terminal/launch`** — execute a `LaunchPlan` (no session/run/work semantics)
- **POST `/api/terminal/control`** — apply a `TerminalControlPlan` to an existing binding (Ghostty surface and/or tmux pane)

### Control Plane (CP / Work / session-first)

- **POST `/api/cp/terminal/launch`** — session-first orchestration: create/resume session, create terminal-run, build plan (agent-spaces), execute plan, bind harness + runtime, optionally inject prompt
- **POST `/api/cp/terminal/plan`** — same as `/launch` but *stops before execution* (still side-effecting because it must allocate session/run IDs to be useful)
- **POST `/api/cp/terminal/control`** — apply a `TerminalControlPlan` to the *active binding* of a CP session (derives binding from `session.active.*`)

---

## Shared schemas

These are the reuse point. CP generates a `LaunchPlan`; terminal executes it.

### `ExecTargetRef` (existing shape; keep)
```ts
type ExecTargetRef =
  | { kind: 'local' }
  | { kind: 'remote'; host?: string; user?: string; remoteRef?: string }; // still rejected today
```

### `TerminalPlacement`
```ts
type TerminalPlacement = {
  location?: 'window' | 'tab';
  parentSurfaceId?: string; // Ghostty surface id used when creating a tab
};
```

### `TerminalPresentation`
Make this explicit-only (no “auto mode” in the terminal layer). CP computes defaults.

```ts
type TerminalPresentation = {
  title?: string; // if set, terminal layer applies via OSC or ghostmux set-title

  statusbar?: {
    left?: string;
    center?: string;
    right?: string;
    visible?: boolean;
    toggle?: boolean;
    scope?: 'surface' | 'window';
    fgColor?: string;
    bgColor?: string;
  };

  colors?: {
    foreground?: string; // '#RRGGBB' or 'RRGGBB'
    background?: string;
  };
};
```

### `HostingPlan`
```ts
type HostingPlan = {
  tmux?: {
    enabled: boolean;
    execTarget?: ExecTargetRef;   // only local supported today
    panePolicy?: 'new';           // only 'new' supported today
    sessionName?: string;         // if omitted, terminal layer generates ephemeral
  };
};
```

### `ProcessPlan`
```ts
type ProcessPlan =
  | { kind: 'shell'; command: string }    // string executed by shell
  | { kind: 'argv'; argv: string[] };     // joined+quoted by terminal layer
```

### `ExecutionPlan`
```ts
type ExecutionPlan = {
  cwd?: string;                    // absolute or relative-to-project-root
  env?: Record<string, string>;
  keepOpen?: boolean;              // if true, append '; exec $SHELL -l'
  hosting?: HostingPlan;
  process: ProcessPlan;
};
```

---

## `TerminalControlPlan` (replaces `PostStartPlan`)

### Design goals
- Reusable across launch-time and later control calls.
- Sequential semantics (order matters).
- Targets refer to **binding parts** rather than raw IDs per step (easier to reuse).

### Binding reference type
Used for control calls and returned from launch.

```ts
type LaunchBinding = {
  ghosttySurfaceId: string;             // always present for terminal launch
  terminalId: string;                   // alias of ghosttySurfaceId

  tmuxPane?: { execTarget: ExecTargetRef; paneId: string };
  tmuxSessionName?: string;             // useful for cleanup

  // optional future: process pid, etc.
};
```

For `/api/terminal/control`, allow a *partial binding* but require at least one target:
```ts
type BindingRef = {
  ghosttySurfaceId?: string;
  tmuxPane?: { execTarget?: ExecTargetRef; paneId: string };
  tmuxSessionName?: string;
};
```

### Control steps
```ts
type ControlTarget = 'primary' | 'ghosttySurface' | 'tmuxPane';

type TerminalControlPlan = {
  steps: TerminalControlStep[];
  onError?: 'stop' | 'continue'; // default: 'stop'
};

type TerminalControlStep =
  | { kind: 'delay'; ms: number }

  // Input injection
  | {
      kind: 'sendKeys';
      target?: ControlTarget; // default: 'primary'
      text: string;
      enter?: boolean;        // default true
      literal?: boolean;      // for ghostmux: --literal
    }

  // Raw terminal output (escape sequences, etc)
  | {
      kind: 'sendOutput';
      target?: 'ghosttySurface'; // default: 'ghosttySurface' (only valid target)
      data: string;              // utf8 string (supports embedding ESC sequences)
      encoding?: 'utf8' | 'base64'; // default utf8; base64 decoded then sent
    }

  // Presentation controls (allowed any time)
  | {
      kind: 'setTitle';
      target?: 'ghosttySurface';
      title: string;
    }
  | {
      kind: 'setColors';
      target?: 'ghosttySurface';
      foreground?: string; // '#RRGGBB' or 'RRGGBB'
      background?: string;
    }
  | {
      kind: 'setStatusBar';
      target?: 'ghosttySurface';
      statusbar: TerminalPresentation['statusbar'];
    };
```

### Target resolution rules
Given a `BindingRef`:

- `ghosttySurface` resolves iff `ghosttySurfaceId` exists, else 400.
- `tmuxPane` resolves iff `tmuxPane` exists, else 400.
- `primary` resolves to `tmuxPane` if present; otherwise `ghosttySurface`. If neither exists, 400.

### Implementation mapping
- `sendKeys`:
  - Ghostty: call `ghostmux send-keys -t <surfaceId> "<text>"` (default Enter), add `--no-enter` if `enter=false`, add `--literal` if `literal=true`.
  - tmux: call `tmux send-keys -t <paneId> <text>` plus `Enter` if `enter=true`.

- `sendOutput`:
  - Use `ghosttyClient.sendOutput(surfaceId, data)` (after decoding base64 if requested).

- `setTitle`:
  - Prefer `ghosttyClient.sendOutput(surfaceId, "\u001b]0;TITLE\u0007")` (OSC 0) for consistency (no extra dependency), or `ghostmux set-title` if you want parity with ghostmux behavior. Pick one and document it; OSC is simplest.

- `setColors`:
  - Normalize hex; send OSC 10/11 via `ghosttyClient.sendOutput` (reuse existing `normalizeHexColor` + `buildColorOsc`).

- `setStatusBar`:
  - Reuse existing `buildStatusbarRequest()` conversion and `ghosttyClient.setStatusBar()`.

---

## `LaunchPlan` (terminal-layer executable)

```ts
type LaunchPlan = {
  projectId: string;

  terminal?: TerminalPlacement;

  execution: ExecutionPlan;

  presentation?: TerminalPresentation;

  // Generic control script executed after surface/pane exists.
  // This is the renamed+generalized PostStartPlan.
  control?: TerminalControlPlan;

  meta?: {
    origin?: string;
    labels?: Record<string, string>;
  };
};
```

---

## Endpoint specs

### 1) POST `/api/terminal/launch` (BREAKING)

**Purpose:** Execute `LaunchPlan` and return binding IDs. No CP session/run/work semantics.

#### Request
Body: `LaunchPlan`

#### Response (200)
```ts
type TerminalLaunchResponse = {
  success: true;
  binding: LaunchBinding;

  // Optional: debugging aid
  effective?: {
    cwd?: string;     // resolved absolute cwd used for execution
    env?: Record<string, string>;
    command?: string; // final command string actually executed/attached
  };
};
```

#### Validation rules (400 unless noted)
- `projectId` must exist in `registry` (404 if missing).
- `execution.process.kind === 'shell'` ⇒ `command` required non-empty.
- `execution.process.kind === 'argv'` ⇒ `argv.length >= 1`.
- `execution.cwd`:
  - if absolute: use as-is
  - if relative: resolve against `project.rootDir` (reuse existing `resolveWorkingDirectory`)
- tmux:
  - `hosting.tmux.panePolicy` must be `'new'` if present (else 400)
  - `hosting.tmux.execTarget.kind === 'remote'` ⇒ 400 (“not supported yet”)
- `presentation.colors.*` must normalize to `#rrggbb` or 400.
- `control` step target constraints enforced (e.g., `sendOutput` cannot target tmuxPane).

#### Behavior
- If `terminal.location === 'tab'` and `terminal.parentSurfaceId` is missing, auto-resolve to focused terminal ID (existing `/new` behavior). If no focused terminal exists, fall back to `location: 'window'`.
- If tmux enabled:
  - create tmux session+pane first (`tmux new-session -d -P -F '#{pane_id}' -s <sessionName> ...`)
  - Ghostty surface runs `tmux attach -t <sessionName>`
  - env/cwd are applied to tmux pane creation (not Ghostty)
- If tmux disabled:
  - Ghostty executes the process directly
  - env/cwd passed to Ghostty `createTerminal`
- Apply `presentation` (statusbar/colors/title) after terminal creation.
- Apply `control` after terminal creation (and after tmux pane creation if applicable).

---

### 2) POST `/api/terminal/control`

**Purpose:** Apply a `TerminalControlPlan` to an existing binding (reusable control surface).

#### Request
```ts
type TerminalControlRequest = {
  binding: BindingRef;            // must include at least ghosttySurfaceId or tmuxPane
  control: TerminalControlPlan;
};
```

#### Response (200)
```ts
type TerminalControlResponse = {
  success: true;
  results: Array<{
    index: number;
    kind: TerminalControlStep['kind'];
    ok: boolean;
    error?: string;
  }>;
};
```

#### Validation / behavior
- `binding` must include at least one target (else 400).
- Default `onError='stop'`.
- Execute steps sequentially; return per-step results. If `onError='stop'`, stop at first failure and return 500 with the partial results (or 200 with `ok:false` in last step; pick one and standardize—recommend **500** to make failures obvious).

---

## CP endpoint specs

### CP request model

#### `CpSessionContext` (session-first + work intertwined)
```ts
type CpWorkContext = {
  workItemId?: string;     // stored on session when creating a new session
  roleName?: string;       // stored on session when creating a new session

  // run-level metadata (not stored on session)
  kind?: string;
  agentId?: string;
  parentRunId?: string;
  workspaceId?: string;
};

type CpSessionContext = {
  policy?: 'new' | 'resume';
  sessionId?: string;      // required if resume
  name?: string;

  backend?: {
    kind?: 'asp' | 'mock' | 'playback';
    model?: string;
    aspTargetName?: string;
  };

  work?: CpWorkContext;
};
```

#### `TurnIntent` (optional; defaults to interactive claude)
```ts
type TurnIntent = {
  preset?: 'wrkq.triage' | 'wrkq.implement' | 'interactive';

  // Optional wrkq “task hint” (only needed for wrkq presets + title/status defaults)
  task?: { id: string; slug?: string; title?: string };

  prompt?: string;

  tool?: {
    kind?: 'claude' | 'codex' | 'shell';
    shellCommand?: string; // required if kind=shell
    resume?: {
      policy?: 'auto' | 'force' | 'never';
      continuationKey?: string; // explicit override
    };
  };
};
```

#### Plan overrides (schema reuse)
CP accepts a partial `LaunchPlan` for terminal concerns. CP fills in `execution.process`, and also may fill defaults for presentation/control.

```ts
type CpPlanOverrides = {
  terminal?: TerminalPlacement;
  presentation?: TerminalPresentation;
  execution?: Omit<Partial<ExecutionPlan>, 'process'>;
  control?: TerminalControlPlan; // optional additional control steps appended after CP’s own
  meta?: LaunchPlan['meta'];
};
```

#### Binding policy
Strongly recommended for correctness and to replace implicit “resume → 409” coupling.
```ts
type BindingPolicy = 'errorIfActive' | 'reuseActive' | 'replaceActive';
```

---

### 3) POST `/api/cp/terminal/plan`

**Purpose:** Produce a `LaunchPlan` from CP semantics + allocate IDs. Does *not* execute terminal creation.

This is intentionally side-effecting because it creates/resumes session and creates a terminal-run so env can include `CP_RUN_ID`.

#### Request
```ts
type CpTerminalPlanRequest = {
  projectId: string;
  session?: CpSessionContext;
  turn?: TurnIntent;
  plan?: CpPlanOverrides;
  bindingPolicy?: BindingPolicy; // validated but not applied (no execution); included for symmetry
};
```

#### Response (200)
```ts
type CpTerminalPlanResponse = {
  success: true;
  sessionId: string;
  runId?: string;
  plan: LaunchPlan;

  derived?: {
    toolKind: 'claude' | 'codex' | 'shell';
    provider: 'anthropic' | 'openai' | 'unknown';
    resumeContinuationKey?: string;
  };
};
```

---

### 4) POST `/api/cp/terminal/launch`

**Purpose:** End-to-end session-first launch: session + run + plan + execute + bindings.

#### Request
Same as `/plan`.

#### Response (200)
```ts
type CpTerminalLaunchResponse = {
  success: true;

  sessionId: string;
  runId?: string;

  harnessProcessId?: string;

  binding: LaunchBinding;

  links?: {
    sessionEventsSse?: string;
    session?: string;
    run?: string;
  };

  // Include for debuggability; optional if you want smaller payloads
  plan?: LaunchPlan;
};
```

#### Validation / behavior
- Session handling:
  - default `policy='new'`
  - if `resume`: `sessionId` required; must exist and belong to project; backend constraints same as current handler
  - if creating new session and `session.work.workItemId/roleName` provided, store them on the session
  - if resuming and request includes workItemId/roleName that mismatch stored session values, return 400 (prevents accidental cross-linking)

- Binding policy behavior:
  - `errorIfActive` (default): if resuming and session has `active` attachments, return 409 with `active` payload (same shape as today).
  - `reuseActive`: return 200 with existing `active` binding without creating a new terminal.
  - `replaceActive`: unbind existing via `harnessProcessManager.unbindGhosttySurface` + `unbindTmuxPane` (and optionally stop/mark harness process) then proceed.

- Run creation:
  - If `runManager` available, call `createTerminalRun(projectId, {...})` using sessionId + run-level work metadata.
  - Inject env vars: `CP_RUN_ID`, `CP_SESSION_ID`, `CP_WORK_ITEM_ID`, `CP_ROLE`, `CP_KIND` (as current handler does).

- Tool planning:
  - default tool: `claude`
  - if no `turn.preset` and no prompt and tool != shell, treat as `interactive` (i.e., open tool with no injected prompt)
  - if `tool.kind='shell'`: require `tool.shellCommand`
  - resume continuation key resolution:
    - if provided explicitly: use it
    - else if resume policy != never: try `sessionRecord.harness.continuationKey`
    - if `policy='force'` and still missing: 400

- Agent-spaces invocation:
  - Build `spec = buildSpaceSpec(project, aspTargetName?)` (same as today)
  - Call `agentSpacesClient.buildProcessInvocationSpec({ cpSessionId, aspHome, spec, provider, frontend, model, interactionMode:'interactive', ioMode:'pty', continuation, cwd, env })`
  - Prefer `ProcessPlan.kind='argv'` with `argv=spec.argv` and merge env `spec.env` into plan env (or use `spec.env` as the launch env, consistent with today)

- Prompt injection:
  - If tool != shell and `turn.prompt` is set, add `plan.control.steps`:
    - `{ kind:'delay', ms: 350 }`
    - `{ kind:'sendKeys', target:'primary', text: prompt, enter:true }`
  - Also allow caller `plan.control` to be appended after CP’s own steps.

- Tmux hosting:
  - If `plan.execution.hosting.tmux.enabled` true, CP should set `sessionName = cp_<sessionId>` (reuse existing `buildTmuxSessionName()`).

- Harness bindings:
  - After terminal execution returns `binding`, create harness process:
    - `harnessProcessManager.createProcess({ sessionId, projectId, provider, frontend, interactionMode:'interactive', ioMode:'pty', execTarget: binding.tmuxPane?.execTarget ?? {kind:'local'} })`
  - Then bind tmux pane (if present) and ghostty surface using existing manager methods (same as current handler).

---

### 5) POST `/api/cp/terminal/control`

**Purpose:** Drive the active terminal binding for a CP session.

#### Request
```ts
type CpTerminalControlRequest = {
  projectId: string;
  sessionId: string;
  control: TerminalControlPlan;
};
```

#### Response
Same as `/api/terminal/control`.

#### Behavior
- Load session; ensure belongs to project.
- Derive `BindingRef` from `session.active.*`:
  - `ghosttySurfaceId = session.active.ghosttySurfaceId` (if set)
  - `tmuxPane = session.active.tmuxPane` (if set)
- Apply `TerminalControlPlan` using the same control executor used by `/api/terminal/control`.

---

## Error shapes (keep consistent with existing router)

Keep current conventions for familiarity:

- Zod validation: `400 { error: 'Validation error', details: [{path, message}...] }`
- Simple validation: `400 { error: '...' }`
- Not found: `404 { error: '...' }`
- Conflict: `409 { error: '...', sessionId, active: {...} }` (reuse existing payload)
- Ghostty unavailable: `503 { error: 'Ghostty not available', message: '...' }`

---

## Implementation spec (what the team builds)

### Code organization (recommended)
Create these new modules; keep the router thin.

1) `packages/control-plane/src/terminal/terminal-schemas.ts`  
Exports Zod schemas + TS types for:
- `LaunchPlan`
- `TerminalControlPlan`
- `LaunchBinding`

2) `packages/control-plane/src/terminal/terminal-launcher.ts`  
Exports:
- `executeLaunchPlan(plan, deps) => { binding, effective }`

Deps:
- `ghosttyClient`, `registry` (project lookup + rootDir), plus `execFileAsync` wrapper.

3) `packages/control-plane/src/terminal/terminal-controller.ts`  
Exports:
- `applyTerminalControl(bindingRef, controlPlan, deps) => results[]`

Deps:
- `ghosttyClient`, plus `execFileAsync`, plus helper `normalizeHexColor/buildColorOsc/buildStatusbarRequest`.

4) `packages/control-plane/src/cp-terminal/cp-terminal-planner.ts`  
Exports:
- `buildCpTerminalLaunchPlan(req, deps) => { sessionRecord, runId, provider, toolKind, plan }`

Deps:
- `registry`, `sessionRepo`, `sessionBackends`, `defaultBackendKind`, `runManager`, `wrkqCli`, `aspHome`, `agentSpaces client`

5) `packages/control-plane/src/cp-terminal-router.ts`  
Defines:
- `/api/cp/terminal/plan`
- `/api/cp/terminal/launch`
- `/api/cp/terminal/control`

6) `packages/control-plane/src/terminal-router.ts`  
Becomes:
- existing endpoints unchanged (`/new`, `/list`, `/screen`, etc)
- **replace** `/launch` with new plan executor
- add `/control`

7) Wire it in `packages/control-plane/src/index.ts`  
- Keep `app.use('/api/terminal', createTerminalRouter(...))` but update deps (it no longer needs wrkq/session/asp stuff).
- Add `app.use('/api/cp/terminal', createCpTerminalRouter(...))`.

---

## Refactor plan for the current `/api/terminal/launch` handler

This maps the existing monolith into two cohesive components.

### Step 1: Extract terminal primitives (pure terminal layer)
Move these functions out of `terminal-router.ts` into `terminal/terminal-utils.ts` (or inline into `terminal-launcher.ts`):
- `normalizeHexColor`, `buildColorOsc`
- `buildStatusbarRequest`
- `resolveWorkingDirectory`
- `buildEnvPrefix`
- `createTmuxPane`
- `delayMs`
- `sendTmuxPrompt`, `sendGhosttyPrompt` (these become `sendKeys` control steps)

### Step 2: Implement `executeLaunchPlan()`
This function encapsulates:
- project lookup + cwd resolution
- tmux pane/session creation (if enabled)
- ghostty surface creation (tab/window logic, parent auto-resolve)
- apply `presentation`
- apply `control`

Once it exists, the new `/api/terminal/launch` route is ~20 LOC: parse schema → call executor → return.

### Step 3: Implement `applyTerminalControl()`
This consolidates “prompt injection”, “colors”, “title”, “statusbar” operations into a single reusable engine (used by both terminal and CP control endpoints, and by launch-time control).

### Step 4: Move CP + wrkq + agent-spaces planning into CP planner
From the current handler, move these blocks into `buildCpTerminalLaunchPlan()`:
- tool/preset resolution (`interactive` defaulting)
- wrkq task fetch + env defaults + title/statusbar default computation
- cp session create/resume validation logic
- continuationKey resolution logic
- run creation + CP env var injection
- agent-spaces invocation spec building (argv/env), model normalization + fallback
- construction of `LaunchPlan` including tmux sessionName `cp_<sessionId>` and prompt-injection control steps

### Step 5: CP executor endpoint (`/api/cp/terminal/launch`)
This replaces the current “CP launch” behavior in terminal-router:
- apply bindingPolicy checks / conflict behavior
- call `executeLaunchPlan(plan)`
- create harness process + bind tmux pane + bind ghostty surface
- return `{ sessionId, runId, harnessProcessId, binding, links, plan? }`

### Step 6: Delete old schema + handler code paths
Remove `LaunchSchema`, `ToolSchema`, `CpSessionSchema`, `WorkItemContextSchema` from `terminal-router.ts` once the CP router is in place.

---

## Usage examples

### A) Non-CP: simple terminal launch (no tmux)
```bash
curl -s -X POST "http://127.0.0.1:18420/api/terminal/launch" \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{
    "projectId": "rex",
    "terminal": { "location": "window" },
    "execution": {
      "cwd": ".",
      "keepOpen": true,
      "process": { "kind": "shell", "command": "echo hello-from-basic; sleep 1" }
    },
    "presentation": {
      "title": "basic-launch",
      "statusbar": { "left": "basic", "right": "rex", "visible": true },
      "colors": { "foreground": "#ffffff", "background": "#000000" }
    }
  }' | jq .
```

### B) Non-CP: tmux-hosted launch (attach in Ghostty)
```bash
curl -s -X POST "http://127.0.0.1:18420/api/terminal/launch" \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{
    "projectId": "rex",
    "terminal": { "location": "tab" },
    "execution": {
      "cwd": ".",
      "env": { "SMOKE": "1" },
      "keepOpen": true,
      "hosting": { "tmux": { "enabled": true, "execTarget": { "kind": "local" }, "panePolicy": "new" } },
      "process": { "kind": "shell", "command": "echo tmux-hosted; sleep 2" }
    }
  }' | jq .
```

### C) Drive an existing terminal (reuses `TerminalControlPlan`)
```bash
SURFACE_ID="paste-from-launch-response"

curl -s -X POST "http://127.0.0.1:18420/api/terminal/control" \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d "{
    \"binding\": { \"ghosttySurfaceId\": \"$SURFACE_ID\" },
    \"control\": {
      \"steps\": [
        { \"kind\": \"sendKeys\", \"text\": \"echo driven-later\", \"enter\": true },
        { \"kind\": \"delay\", \"ms\": 250 },
        { \"kind\": \"setTitle\", \"title\": \"driven\" }
      ]
    }
  }" | jq .
```

### D) CP: session-first launch with deterministic shell output
```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="rex"
SMOKE_ID="cp-smoke-$(date +%s)"

PARENT_SURFACE_ID=$(curl -s "$BASE/api/terminal/list" -H "$TOKEN" | \
  jq -r '.terminals[] | select(.rows != null) | .id' | head -n 1)

curl -s -X POST "$BASE/api/cp/terminal/launch" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"session\": { \"policy\": \"new\", \"name\": \"$SMOKE_ID\" },
    \"turn\": {
      \"tool\": { \"kind\": \"shell\", \"shellCommand\": \"echo $SMOKE_ID; sleep 2\" }
    },
    \"plan\": {
      \"terminal\": { \"location\": \"tab\", \"parentSurfaceId\": \"$PARENT_SURFACE_ID\" },
      \"execution\": { \"keepOpen\": true, \"hosting\": { \"tmux\": { \"enabled\": true, \"execTarget\": { \"kind\": \"local\" } } } }
    },
    \"bindingPolicy\": \"errorIfActive\"
  }" | jq .
```

### E) CP: drive the active session terminal
```bash
SESSION_ID="paste"
curl -s -X POST "$BASE/api/cp/terminal/control" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"sessionId\": \"$SESSION_ID\",
    \"control\": { \"steps\": [ { \"kind\": \"sendKeys\", \"text\": \"echo hi-from-cp-control\" } ] }
  }" | jq .
```

---

## E2E smoke runbook (functional, like existing runbooks)

Below is a **new** runbook you can drop into `control-plane/runbooks/terminal-launch-plan-smoke-runbook.md` and update the existing `terminal-launch-tmux-smoke-runbook.md` to point to it (since `/api/terminal/launch` is now non-CP).

---

# Terminal Launch (Plan Executor + CP Orchestrator) Smoke Test Runbook

Manual smoke test for:
- `/api/terminal/launch` (LaunchPlan executor)
- `/api/terminal/control` (TerminalControlPlan)
- `/api/cp/terminal/launch` (session-first orchestrator)
- `/api/cp/terminal/control` (drive active session binding)

## Prerequisites

### 1) Verify CP is running
```bash
curl -s 'http://127.0.0.1:18420/admin/status' -H 'x-cp-token: dev' | jq .
```

### 2) Verify Ghostty + ghostmux
```bash
curl -s 'http://127.0.0.1:18420/api/terminal/status' -H 'x-cp-token: dev' | jq .
ghostmux status
ghostmux list-surfaces --json | jq .
```

If Ghostty is not running:
```bash
open -a ScriptableGhostty
```

### 3) Verify tmux
```bash
tmux -V
```

### 4) Confirm a project exists
```bash
curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'
```

## Set Variables
```bash
BASE="http://127.0.0.1:18420"
TOKEN="x-cp-token: dev"
PROJECT="rex"  # adjust
SMOKE_ID="launchplan-smoke-$(date +%s)"
echo "SMOKE_ID=$SMOKE_ID"
```

Pick a visible Ghostty surface to parent new tabs:
```bash
PARENT_SURFACE_ID=$(curl -s "$BASE/api/terminal/list" -H "$TOKEN" | \
  jq -r '.terminals[] | select(.rows != null) | .id' | head -n 1)
echo "PARENT_SURFACE_ID=$PARENT_SURFACE_ID"
```

---

## Test 1: Basic `/api/terminal/launch` (no tmux)

```bash
LAUNCH_JSON=$(curl -s -X POST "$BASE/api/terminal/launch" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"terminal\": { \"location\": \"tab\", \"parentSurfaceId\": \"$PARENT_SURFACE_ID\" },
    \"execution\": {
      \"keepOpen\": true,
      \"process\": { \"kind\": \"shell\", \"command\": \"echo $SMOKE_ID basic; sleep 1\" }
    },
    \"presentation\": { \"title\": \"basic-$SMOKE_ID\", \"statusbar\": { \"left\": \"basic\", \"visible\": true } }
  }")

echo "$LAUNCH_JSON" | jq .
SURFACE_ID=$(echo "$LAUNCH_JSON" | jq -r '.binding.ghosttySurfaceId')
echo "SURFACE_ID=$SURFACE_ID"
```

Verify output:
```bash
sleep 2
curl -s "$BASE/api/terminal/screen/$SURFACE_ID" -H "$TOKEN" | jq -r '.contents' | tee /tmp/basic-launch.txt
grep -F "$SMOKE_ID basic" /tmp/basic-launch.txt
```

---

## Test 2: Drive terminal using `/api/terminal/control`

```bash
curl -s -X POST "$BASE/api/terminal/control" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"binding\": { \"ghosttySurfaceId\": \"$SURFACE_ID\" },
    \"control\": { \"steps\": [
      { \"kind\": \"sendKeys\", \"text\": \"echo $SMOKE_ID driven\" },
      { \"kind\": \"delay\", \"ms\": 250 }
    ]}
  }" | jq .
```

Verify driven output:
```bash
sleep 1
curl -s "$BASE/api/terminal/screen/$SURFACE_ID" -H "$TOKEN" | jq -r '.contents' | tee /tmp/driven.txt
grep -F "$SMOKE_ID driven" /tmp/driven.txt
```

---

## Test 3: CP `/api/cp/terminal/launch` (tmux-hosted, deterministic shell)

```bash
CP_JSON=$(curl -s -X POST "$BASE/api/cp/terminal/launch" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"session\": { \"policy\": \"new\", \"name\": \"$SMOKE_ID\" },
    \"turn\": { \"tool\": { \"kind\": \"shell\", \"shellCommand\": \"echo $SMOKE_ID cp; sleep 2\" } },
    \"plan\": {
      \"terminal\": { \"location\": \"tab\", \"parentSurfaceId\": \"$PARENT_SURFACE_ID\" },
      \"execution\": {
        \"keepOpen\": true,
        \"hosting\": { \"tmux\": { \"enabled\": true, \"execTarget\": { \"kind\": \"local\" }, \"panePolicy\": \"new\" } }
      }
    },
    \"bindingPolicy\": \"errorIfActive\"
  }")

echo "$CP_JSON" | jq .
SESSION_ID=$(echo "$CP_JSON" | jq -r '.sessionId')
CP_SURFACE_ID=$(echo "$CP_JSON" | jq -r '.binding.ghosttySurfaceId')
TMUX_PANE_ID=$(echo "$CP_JSON" | jq -r '.binding.tmuxPane.paneId')
echo "SESSION_ID=$SESSION_ID CP_SURFACE_ID=$CP_SURFACE_ID TMUX_PANE_ID=$TMUX_PANE_ID"
```

Verify session runtime bindings:
```bash
curl -s "$BASE/admin/sessions/$SESSION_ID" -H "$TOKEN" | jq '.active'
```

Verify output (Ghostty capture):
```bash
sleep 2
curl -s "$BASE/api/terminal/screen/$CP_SURFACE_ID" -H "$TOKEN" | jq -r '.contents' | tee /tmp/cp-launch.txt
grep -F "$SMOKE_ID cp" /tmp/cp-launch.txt
```

Fallback verification via tmux capture:
```bash
tmux capture-pane -pt "$TMUX_PANE_ID" -S -200 -E -1 | tee /tmp/cp-launch-tmux.txt
grep -F "$SMOKE_ID cp" /tmp/cp-launch-tmux.txt
```

---

## Test 4: CP drive active binding `/api/cp/terminal/control`

```bash
curl -s -X POST "$BASE/api/cp/terminal/control" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"sessionId\": \"$SESSION_ID\",
    \"control\": { \"steps\": [ { \"kind\": \"sendKeys\", \"text\": \"echo $SMOKE_ID cp-driven\" } ] }
  }" | jq .
```

Verify output:
```bash
sleep 1
tmux capture-pane -pt "$TMUX_PANE_ID" -S -200 -E -1 | tee /tmp/cp-driven-tmux.txt
grep -F "$SMOKE_ID cp-driven" /tmp/cp-driven-tmux.txt
```

---

## Test 5: Conflict behavior (bindingPolicy = errorIfActive)

```bash
curl -s -X POST "$BASE/api/cp/terminal/launch" \
  -H "$TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{
    \"projectId\": \"$PROJECT\",
    \"session\": { \"policy\": \"resume\", \"sessionId\": \"$SESSION_ID\" },
    \"turn\": { \"tool\": { \"kind\": \"shell\", \"shellCommand\": \"echo $SMOKE_ID resume\" } },
    \"plan\": { \"execution\": { \"hosting\": { \"tmux\": { \"enabled\": true, \"execTarget\": { \"kind\": \"local\" } } } } },
    \"bindingPolicy\": \"errorIfActive\"
  }" | jq .
```

**Expected:** HTTP 409 with `error: "session already has active bindings"` and `active` IDs.

---

## Cleanup

```bash
# Close Ghostty surfaces
ghostmux kill-surface "$SURFACE_ID" --force || true
ghostmux kill-surface "$CP_SURFACE_ID" --force || true

# Kill tmux session (CP uses cp_<sessionId>)
tmux kill-session -t "cp_${SESSION_ID}" || true
```

Optional: verify session active cleared
```bash
curl -s "$BASE/admin/sessions/$SESSION_ID" -H "$TOKEN" | jq '.active'
```

---

## Notes the implementation team should not miss

The key “gotchas” from the current code path that the refactor must preserve:

- The “tab with no parent” fallback behavior (auto focused terminal, else window) currently exists in `/terminal/new`; the plan executor should replicate it so callers don’t have to.
- When tmux hosting is enabled, Ghostty must **attach** to tmux rather than try to run the tool directly; env/cwd should be applied to tmux pane creation, not Ghostty.
- Prompt injection timing: the current handler uses a fixed `~350ms` delay. Keep that behavior initially (as a control step) so existing behavior doesn’t regress; later you can improve it with a readiness signal if needed.
- Preserve current continuationKey resolution semantics from session.harness.continuationKey (with `force` requiring it).
- Keep the existing 409 payload shape for conflict; it’s already baked into runbooks and tooling.

