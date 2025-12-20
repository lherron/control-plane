Below is a greenfield, end-to-end architecture/design spec for **Rex vNext**: a pluggable “Gateway → Control Plane → tmux/Claude Code” bridge with a **sidecar OOB agent** (pi-agent) and a **minimal in-memory ledger**, built to support low-latency streaming UIs (Discord now, Slack/terminal later).

Where this spec references Claude Code hook semantics (stdin payloads, exit codes, decision-control JSON), it is grounded in the current official docs.  [oai_citation:0‡Claude Code](https://code.claude.com/docs/en/hooks)

---

# Rex vNext Design Spec

## 0. Executive summary

Rex vNext is split into four first-class subsystems:

1) **Gateway Adapters (GA)**: platform-specific UIs (Discord/Slack/Terminal) that translate inbound user input into a normalized message model and render progress/final output using a shared render IR.

2) **Control Plane (CP)**: frontend-agnostic orchestration: routing, per-project run queue/state machine, session lifecycle, hook ingestion, permission workflow, and output rendering (as UI-agnostic frames).

3) **Hooks Runtime (HR)**: a shared library + single hook binary invoked by Claude Code hooks. It parses stdin payloads, adds correlation metadata, and posts events to CP (best-effort), and for PermissionRequest it blocks waiting for CP’s decision and prints structured JSON to stdout (exit 0) to allow/deny.  [oai_citation:1‡Claude Code](https://code.claude.com/docs/en/hooks)

4) **Sidecar (SC)**: an OOB job processor that uses `~/tools/pi-mono/packages/pi-agent` to execute agentic requests (expand, summarize, restart session, status). It can be triggered by gateways or by CP/hook events. It runs as a CP-managed worker (in-process abstraction; actual execution in a worker process/thread) to avoid blocking CP.

Default topology: **CP is a server**, gateways connect over **WebSocket** (bidirectional streaming). Hooks call CP over **HTTP** (simple, local). All major actions emit tiny entries into an **in-memory ring ledger**, optionally dumped on demand.

---

## 1. Goals and non-goals

### Goals
- Clean separation of **Gateway** vs **Control Plane** with a stable interface so new UIs can be added without touching CP.
- **Low-latency streaming** updates from CP → GA (progress, tool status, partial output) and GA → CP (user input, permission decisions).
- Preserve the **tmux + Claude Code session model** initially, isolated behind `SessionBackend`.
- Provide a **sidecar** for OOB requests using pi-agent, supporting both inline transforms (“expand before sending”) and async actions (“restart session”).
- Instrument all hooks via a common runtime, with consistent parsing, retries/timeouts, and minimal observability.
- Keep ledger **minimal + in-memory** by default; no DB.

### Non-goals (v1)
- Replacing Claude Code with API-based agents.
- Perfect multi-inflight correlation between a tool event and a specific user message if Claude runs multiple parallel actions; we enforce “1 active run per project” and queue others.
- Full multi-node reliability (queues, persistent message buses). This is a local/dev-tool topology first.

---

## 2. Core concepts and terminology

- **Project**: a configured root directory + session backend config. Multiple gateway “bindings” can point to the same project.
- **Binding**: mapping between a gateway conversation space (Discord channel, Slack channel/thread, terminal) and a projectId.
- **Run**: one user-request execution unit. At most one active run per project; additional runs are queued.
- **UI Handle**: stable pointer to a render target in a gateway (Discord message id, Slack ts/thread_ts, terminal stream id).
- **Render Frame**: UI-agnostic output representation (blocks + actions) emitted by CP and rendered by GA.
- **Hook Event**: Claude Code hook invocation payload from stdin posted to CP.  [oai_citation:2‡Claude Code](https://code.claude.com/docs/en/hooks)
- **OOB Request**: out-of-band action handled by Sidecar (may or may not touch Claude).

---

## 3. High-level architecture

```
                   ┌──────────────────────────┐
                   │     Gateway Adapter      │
User ↔ Discord/Slack/│  (Discord now, more)    │
Terminal UI         └──────────┬──────────────┘
                               │ WebSocket (streaming events)
                               ▼
                   ┌──────────────────────────┐
                   │       Control Plane      │
                   │  Runs/State/Rendering    │
                   │  Hook ingestion (HTTP)   │
                   │  Permissions, Sessions   │
                   │  OOB orchestration       │
                   └───────┬─────────┬────────┘
                           │         │
                HTTP (local)         │ internal RPC
              hook events + perm     ▼
                           │   ┌───────────────────┐
                           │   │      Sidecar      │
                           │   │   pi-agent jobs   │
                           │   └───────────────────┘
                           │
                           ▼
                   ┌──────────────────────────┐
                   │   tmux + Claude Code     │
                   │ (SessionBackend v1)      │
                   └──────────────────────────┘
```

---

## 4. Processes and deployment modes

### Recommended default (v1)
- `rex-control-plane` (Node server)
  - WS server for gateways
  - HTTP server for hooks
  - manages tmux sessions
  - spawns sidecar worker process (or worker thread)
- `rex-gateway-discord` (Node process)
  - connects to CP via WS
- Claude Code runs inside tmux sessions; hooks invoke `rex-hook` binary and call CP over HTTP to `127.0.0.1`.

### Alternate dev mode
- `rex-dev` launches CP + Discord gateway in one process (still uses WS transport over loopback/in-memory adapter for parity).

---

## 5. Transport choices

### Gateway ↔ Control Plane: WebSocket (JSON event stream)
Rationale: low-latency, bidirectional, simple to implement in TS, and maps naturally to “streaming updates + actions.” gRPC streaming is stronger typing but higher friction.

### Hooks ↔ Control Plane: HTTP
Hooks are short-lived processes invoked by Claude Code; HTTP is simplest and robust locally. For PermissionRequest, CP will hold an HTTP request open until the user decides (long-poll), which aligns with the fact that PermissionRequest must block Claude’s flow anyway.  [oai_citation:3‡Claude Code](https://code.claude.com/docs/en/hooks)

---

## 6. Public protocol: event envelope + message types

All WS messages use an envelope:

```ts
export type EventId = string; // uuid
export type GatewayId = string; // stable per gateway instance
export type ProjectId = string;
export type RunId = string;

export interface Envelope<T extends object = any> {
  v: 1;
  id: EventId;
  ts: number; // epoch ms
  type: string; // e.g. "gateway.input"
  trace?: { gatewayId?: GatewayId; projectId?: ProjectId; runId?: RunId; sessionId?: string };
  payload: T;
}
```

### WS message types (minimum set)

Gateway → CP:
- `gateway.hello` (capabilities, auth token)
- `gateway.input` (normalized user input + ui handle)
- `gateway.action` (button/reaction/text decision; includes `actionId`, `runId`)
- `gateway.bindings.upsert` (optional: create/update a binding)
- `gateway.bindings.list` (optional: ask CP for current bindings)

CP → Gateway:
- `cp.hello` (version, server capabilities)
- `cp.render` (render frame → update UI handle)
- `cp.toast` (ephemeral notices)
- `cp.bindings.snapshot` (bindings relevant to that gateway)
- `cp.error` (typed error)

Acking: only for “must deliver” events (permissions + finals). Implement via `Envelope.type = "cp.ack"` with `ackOf: EventId`. Everything else is best-effort.

---

## 7. Normalized message model

```ts
export interface ConversationRef {
  // identifies where the user spoke (channel/thread/etc.)
  kind: 'discord' | 'slack' | 'terminal';
  workspaceId?: string; // guild/team
  channelId?: string;
  threadId?: string;
  userId?: string;
}

export interface AttachmentRef {
  kind: 'url' | 'file';
  url?: string;
  filename?: string;
  contentType?: string;
  sizeBytes?: number;
  sha256?: string;
}

export interface NormalizedInput {
  gatewayId: GatewayId;
  conversation: ConversationRef;
  projectId: ProjectId;
  ui: UiHandle;                 // where CP should render updates
  content: string;
  attachments?: AttachmentRef[];
  metadata?: Record<string, string>;
  receivedAt: number;
  inputKind?: 'message' | 'command';
  command?: { name: string; args?: string };
}
```

Notes:
- `projectId` is determined by the gateway via its binding lookup (channel→project). If no binding exists, the gateway can ask CP or treat it as an error.
- Attachments are passed as refs; session backend decides whether/how to download.

---

## 8. Renderer pipeline: UI handles + RenderFrames

### UI Handle
A stable pointer to a render target:

```ts
export type UiHandle =
  | { gatewayId: GatewayId; kind: 'message'; id: string; channelId?: string; threadId?: string }
  | { gatewayId: GatewayId; kind: 'thread'; id: string; channelId: string }
  | { gatewayId: GatewayId; kind: 'stream'; id: string }; // terminal-like
```

### RenderFrame
CP emits UI-agnostic frames; gateway renders them appropriately.

```ts
export interface RenderFrame {
  runId: RunId;
  projectId: ProjectId;
  phase: 'queued' | 'progress' | 'permission' | 'final' | 'error';
  title?: string;
  blocks: RenderBlock[];
  actions?: RenderAction[];   // e.g. approve/deny
  statusLine?: string;        // single-line status
  updatedAt: number;
}

export type RenderBlock =
  | { t: 'markdown'; md: string }
  | { t: 'code'; lang?: string; code: string }
  | { t: 'kv'; items: Array<{ k: string; v: string }> }
  | { t: 'progress_list'; items: Array<{ id: string; text: string; state: 'running'|'done'|'fail' }> };

export type RenderAction =
  | { id: string; kind: 'approve'|'deny'|'always_allow'; label: string; style?: 'primary'|'danger' };
```

### Gateway capabilities
Each gateway advertises its capabilities so it can render actions as buttons, reactions, or text fallback:

```ts
export interface GatewayCapabilities {
  supportsEdits: boolean;
  supportsButtons: boolean;
  supportsReactions: boolean;
  maxMessageChars: number;
}
```

---

## 9. Control Plane internal architecture

### CP modules
- **GatewayServer**
  - WS server, auth, connection management
  - routes `gateway.*` events into CP core
  - emits `cp.render` frames to the correct gateway connection

- **ProjectRegistry**
  - stores projects (`projectId`, root path, tmux session name)
  - stores bindings (`gatewayId + conversationRef` → `projectId`)
  - persistence: JSON files (small). (Ledger is separate and in-memory.)

- **RunManager**
  - per-project run queue + state machine
  - guarantees: ≤1 active run per project
  - owns `runId`, `run.status`, `run.uiHandle`

- **SessionManager**
  - per-project session lifecycle: start, restart, status, send input
  - delegates to `SessionBackend` interface (tmux+claude initially)

- **HookIngress**
  - HTTP endpoints for hook events + permission blocking
  - validates payload shapes from stdin schema
  - maps hook events to projectId via cwd/transcript_path/session registry  [oai_citation:4‡Claude Code](https://code.claude.com/docs/en/hooks)

- **PermissionManager**
  - creates permission prompts on hook PermissionRequest
  - emits a RenderFrame with actions to gateway
  - awaits gateway decision
  - resolves the pending permission request back to HookIngress (which replies to hook runtime)
  - policy hooks: allowlist/denylist, “always allow” per project, timeout behavior

- **RenderModel**
  - converts internal state (tool events, progress, errors) into RenderFrames
  - CP never constructs Discord-specific formatting; only RenderBlocks.

- **SidecarOrchestrator**
  - accepts OOB requests, queues per-project
  - runs inline transforms or async actions via SidecarWorker
  - emits RenderFrames/side effects back into CP

- **Ledger**
  - in-memory ring buffer; stores minimal typed events
  - supports: `tail(n)`, `dump(path)`.

### Run state machine (minimal)
Per project:

- `idle` → `queued` when input arrives
- `queued` → `injecting` (optional inline sidecar)
- `injecting` → `running` when sent to session backend
- `running` ↔ `awaiting_permission` on PermissionRequest hooks
- `running` → `completed` on Stop hook or detected completion
- `*` → `failed` on unrecoverable error
- `*` → `cancelled` on explicit cancel (optional)

Invariants:
- If a run is `awaiting_permission`, further user inputs are queued (or optionally rejected with “busy”).
- Hook events are attributed to the **active run** for that project (by design). This becomes incorrect only if Claude runs multiple simultaneous prompts in one session; v1 assumes it does not.

---

## 10. Session backend interface (tmux + Claude Code v1)

```ts
export interface SessionStatus {
  projectId: ProjectId;
  healthy: boolean;
  tmuxSession?: string;
  claudePid?: number;
  lastSeenAt?: number;
  sessionId?: string;     // Claude session_id from hooks once observed
}

export interface SessionBackend {
  ensureStarted(project: ProjectConfig): Promise<void>;
  restart(projectId: ProjectId, reason?: string): Promise<void>;
  status(projectId: ProjectId): Promise<SessionStatus>;
  sendUserPrompt(projectId: ProjectId, text: string, opts?: { attachments?: AttachmentRef[] }): Promise<void>;
}
```

Implementation `TmuxClaudeBackend`:
- `ensureStarted`: create/attach tmux session, cd to project root, start `claude` CLI with configured flags.
- `sendUserPrompt`: inject prompt into tmux (send-keys + enter). Attachments: optionally download into a temp dir and include paths in prompt (“Attached files saved to …”).
- `restart`: kill and recreate the session.
- `status`: best-effort (tmux has-session, process existence).

---

## 11. Hooks runtime design (single binary + library)

### Why this matters
Claude Code invokes hook commands with JSON on stdin. It has exit-code semantics (0 processed; 2 is blocking and ignores stdout JSON), and supports decision-control via structured JSON output for several hooks, including PermissionRequest.  [oai_citation:5‡Claude Code](https://code.claude.com/docs/en/hooks) Hooks also have a default 60s execution limit (configurable), run in parallel, and are deduplicated.  [oai_citation:6‡Claude Code](https://code.claude.com/docs/en/hooks)

### Hooks runtime package layout
- `@rex/hooks-runtime` (library)
  - `readStdinJson()`
  - schema validation
  - `postEventBestEffort()`
  - `requestPermissionDecision()` (blocking; long-poll)
  - structured logging helpers

- `rex-hook` (binary)
  - reads stdin JSON; inspects `hook_event_name`  [oai_citation:7‡Claude Code](https://code.claude.com/docs/en/hooks)
  - dispatches to per-event handler

### Hook handler behaviors (v1)

**PreToolUse / PostToolUse / Notification / Stop / SubagentStop / SessionStart / SessionEnd**
- Parse stdin payload; attach metadata.
- POST to CP `/hooks/event` with a **short timeout** (e.g. 500–1500ms).
- If CP is unavailable: return exit code 0 (or non-blocking error) so Claude isn’t stalled; log to stderr only in debug mode.
  - This matches the requirement “don’t block Claude unnecessarily.”

**PermissionRequest**
- Parse stdin payload.
- POST to CP `/hooks/permission` and **wait** for CP response (up to a configured max, e.g. 10 minutes).
- On decision:
  - print decision-control JSON to stdout and exit 0.  [oai_citation:8‡Claude Code](https://code.claude.com/docs/en/hooks)
- On timeout/unreachable:
  - fail closed: output a **deny** decision with a message + interrupt (optional), exit 0. (Do NOT use exit code 2 unless you deliberately want Claude to treat it as a permission denial with stderr-only.)  [oai_citation:9‡Claude Code](https://code.claude.com/docs/en/hooks)

Decision JSON shape (per docs):

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PermissionRequest",
    "decision": {
      "behavior": "allow",
      "updatedInput": { "command": "npm run lint" }
    }
  }
}
```

 [oai_citation:10‡Claude Code](https://code.claude.com/docs/en/hooks)

### Hook input fields we rely on
We rely only on:
- `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`  [oai_citation:11‡Claude Code](https://code.claude.com/docs/en/hooks)
- plus event-specific fields like `tool_name`, `tool_input`, `tool_response`, `tool_use_id`, `prompt`, `message`, etc.  [oai_citation:12‡Claude Code](https://code.claude.com/docs/en/hooks)

### CP HTTP endpoints for hooks (v1)
- `POST /hooks/event`
  - body: `{ hook: <stdin payload>, meta: { hookRunId, host, pid, ts } }`
  - response: `204 No Content`
- `POST /hooks/permission`
  - body: `{ hook: <stdin payload>, meta: ... }`
  - response: `200` with `{ decision: 'allow'|'deny', updatedInput?, message?, interrupt? }`
  - server holds request open until gateway decision or timeout

---

## 12. Permission flow end-to-end (sequence)

1) Claude requests permission → Claude Code invokes PermissionRequest hook.  [oai_citation:13‡Claude Code](https://code.claude.com/docs/en/hooks)  
2) `rex-hook` posts `/hooks/permission` (blocking).
3) CP registers `PendingPermission { requestId, projectId, runId, tool_name, tool_input, tool_use_id }`.
4) CP emits `cp.render` frame with actions (approve/deny/always allow).
5) User clicks button/reacts/types → gateway sends `gateway.action` with `actionId`.
6) CP resolves `PendingPermission`:
   - updates RenderFrame (mark resolved)
   - replies to waiting `/hooks/permission` request with the decision payload.
7) Hook prints decision-control JSON, exit 0 → Claude proceeds/denies.  [oai_citation:14‡Claude Code](https://code.claude.com/docs/en/hooks)

Key reliability choices:
- If gateway disconnects mid-permission, CP can time out and deny.
- “Always allow” is stored as project policy and applied next time without prompting.

---

## 13. Sidecar design (pi-agent integration)

### Placement
Sidecar is a CP-owned service with a **worker execution unit**:
- The control surface is in CP (`SidecarOrchestrator`) so CP can queue jobs and emit render frames.
- Execution is in a **worker process or worker thread** (`SidecarWorker`) to isolate LLM latency and failures.

### OOB request schema (minimal)

```ts
export interface OobRequest {
  id: string;             // uuid
  projectId: ProjectId;
  runId?: RunId;
  source: { kind: 'gateway'|'hook'|'cp'; ref?: string };
  kind: 'expand' | 'restart_session' | 'status' | 'summarize' | string;
  payload?: unknown;
  replyTo?: UiHandle;     // where to render results (optional)
  createdAt: number;
}

export interface OobOutcome {
  id: string;             // same as request id
  ok: boolean;
  message?: string;       // human-readable status
  transformedPrompt?: string; // for expand-like transforms
  sideEffects?: SideEffect[];
}

export type SideEffect =
  | { t: 'session.restart'; projectId: ProjectId; reason?: string }
  | { t: 'gateway.render'; ui: UiHandle; frame: RenderFrame }
  | { t: 'run.cancel'; projectId: ProjectId; runId: RunId; reason?: string };
```

### Integration points
- **Gateway initiated**: user types `/rex restart`, `/rex expand: ...`, etc.
  - Gateway can either parse platform-native slash commands and send `gateway.input` with `inputKind:'command'`, or send raw text and CP parses.
- **Hook initiated**: CP receives a hook event and triggers an OOB request (e.g. “tool output too large; summarize for UI”).

### Inline transform (“expand before sending to Claude”)
Flow:
1) GA input arrives → CP creates a Run in `injecting`.
2) CP queues an `OobRequest(kind:'expand')` and renders “expanding…” progress.
3) Sidecar returns `transformedPrompt`.
4) CP sends transformed prompt to SessionBackend, transitions to `running`.

This blocks injection (by design), but CP continues processing other projects concurrently.

### Async actions (“restart session”)
Flow:
1) GA input arrives recognized as command.
2) CP responds immediately with a RenderFrame (“restarting…”).
3) Sidecar triggers `session.restart` side effect.
4) CP renders completion/failure.

### Tools exposed to pi-agent (minimal allowlist)
SidecarWorker may expose a very small toolset to pi-agent:
- `rex.session.status(projectId)`
- `rex.session.restart(projectId, reason?)`
- `rex.project.list()`
- `rex.run.active(projectId)`
- `rex.transcript.tail(projectId, nLines)` (optional; reads transcript_path from CP state)

Keep this strict: do not expose arbitrary shell execution through sidecar tools in v1.

### pi-agent invocation model (two viable options)
Because we don’t have pi-agent’s exact API shape in this spec, we define an adapter boundary:

- **Option A (preferred if API is stable):** import pi-agent as a library in SidecarWorker.
- **Option B (more isolating):** spawn a persistent `pi-agent` worker process and speak JSON over stdio.

In both cases, SidecarWorker implements:

```ts
export interface PiAgentAdapter {
  runTask(req: OobRequest, context: { projectRoot: string; transcriptPath?: string }): Promise<OobOutcome>;
}
```

---

## 14. Minimal observability: in-memory ledger

### Requirements
- Minimal, in-memory
- Correlation: gateway ↔ run ↔ hook ↔ permission ↔ OOB
- Dumpable for debugging

### Ring buffer design
- store last N events (e.g. 2000)
- fixed-size; overwrites oldest
- each entry is a small union

```ts
export type LedgerEvent =
  | { t:number; k:'gateway.input'; projectId:ProjectId; runId:RunId; gatewayId:GatewayId; ui:string }
  | { t:number; k:'run.state'; projectId:ProjectId; runId:RunId; from:string; to:string }
  | { t:number; k:'hook.event'; projectId:ProjectId; runId?:RunId; hook:string; toolUseId?:string }
  | { t:number; k:'perm.request'; projectId:ProjectId; runId:RunId; toolUseId?:string }
  | { t:number; k:'perm.decision'; projectId:ProjectId; runId:RunId; decision:'allow'|'deny' }
  | { t:number; k:'oob'; projectId:ProjectId; id:string; kind:string; ok:boolean }
  | { t:number; k:'session'; projectId:ProjectId; op:'start'|'restart'|'status'; ok:boolean; reason?:string };
```

Optional dump endpoint (dev-only):
- `GET /debug/ledger?tail=200`
- `POST /debug/ledger/dump` (writes JSONL once)

---

## 15. Security and safety

### Local-only defaults
- CP HTTP hook ingress binds to `127.0.0.1`.
- Gateways authenticate to CP WS with a pre-shared token (env var).
- Hook runtime includes a token header (`X-Rex-Token`) on all HTTP requests; CP rejects without it.

### Permissions policy
- Default: prompt for permission decisions that Claude asks for.
- Timeouts: fail closed (deny) if no decision arrives.
- “Always allow” must be stored per project + tool matcher, and should be explicit user action (button).

### Hooks execution risk
Claude Code warns hooks execute arbitrary commands with user privileges.  [oai_citation:15‡Claude Code](https://code.claude.com/docs/en/hooks) Rex hook scripts should be minimal, avoid shelling out, and avoid touching project files.

---

## 16. Failure modes and handling

- **Gateway disconnected**
  - Runs continue; CP buffers RenderFrames minimally (or just drops progress frames).
  - Permission requests: if no gateway connected to the project, deny after timeout (fail closed).
- **CP restart**
  - Gateways reconnect and send `gateway.hello`.
  - CP reloads project registry/bindings from JSON.
  - Active tmux sessions may still exist; CP can reattach lazily.
  - Hook events arriving during restart are lost unless hook runtime retries (best-effort for non-permission; permission blocks and will retry/deny).
- **Sidecar failure**
  - OOB tasks fail with a user-visible error frame.
  - Inline transforms fall back to passthrough or abort run depending on policy.
- **Hooks best-effort delivery**
  - For Pre/PostToolUse/etc, time out quickly to avoid stalling Claude.  [oai_citation:16‡Claude Code](https://code.claude.com/docs/en/hooks)

---

## 17. Repo / package structure (greenfield monorepo)

```
packages/
  shared/                 # types, schemas, envelope, render IR
  protocol/               # zod schemas + versioning for WS/HTTP payloads
  control-plane/          # CP server (WS + HTTP + core services)
  gateway-core/           # gateway adapter base + helpers
  gateway-discord/        # Discord implementation (renderer + bindings)
  hooks-runtime/          # stdin parsing + HTTP client + decision helpers
  hooks-bin/              # rex-hook binary (dispatch by hook_event_name)
  session-tmux-claude/    # TmuxClaudeBackend
  sidecar/                # CP sidecar orchestrator + worker + pi-agent adapter
  cli/                    # rex CLI: add-project, bind, status, tail-ledger
```

---

## 18. TypeScript interfaces (canonical)

### GatewayAdapter (implementation-side)
```ts
export interface GatewayAdapter {
  readonly gatewayId: GatewayId;
  readonly kind: 'discord'|'slack'|'terminal';
  capabilities(): GatewayCapabilities;

  connect(cpUrl: string, token: string): Promise<void>;
  disconnect(): Promise<void>;

  // internally: listen to platform events and emit WS events to CP
  // plus render frames from CP
  render(ui: UiHandle, frame: RenderFrame): Promise<void>;
}
```

### Control Plane API (conceptual; implemented as WS+HTTP)
```ts
export interface ControlPlane {
  // WS:
  onGatewayInput(input: NormalizedInput): Promise<void>;
  onGatewayAction(action: GatewayAction): Promise<void>;

  // HTTP:
  onHookEvent(evt: HookIngressEvent): Promise<void>;
  onHookPermissionRequest(req: HookPermissionRequest): Promise<HookPermissionDecision>;

  // Internal:
  submitOob(req: OobRequest): Promise<void>;
}
```

### Sidecar API
```ts
export interface SidecarService {
  submit(req: OobRequest): Promise<void>;      // queues
  cancel(id: string): Promise<void>;           // optional
}
```

### Hooks runtime API
```ts
export interface HookRuntime {
  readStdin(): Promise<any>;  // validated to specific event schemas
  postEventBestEffort(evt: HookIngressEvent, opts?: { timeoutMs: number }): Promise<void>;
  requestPermissionDecision(req: HookPermissionRequest, opts?: { timeoutMs: number }): Promise<HookPermissionDecision>;
}
```

---

## 19. Implementation plan (greenfield milestones)

1) **shared/protocol**
   - Envelope, RenderFrame/blocks/actions, NormalizedInput, core zod schemas

2) **control-plane skeleton**
   - WS server (`gateway.hello`, `gateway.input`, `cp.render`)
   - ProjectRegistry with JSON persistence
   - RunManager with per-project queue + simple render frames (“queued/running/final”)

3) **session-tmux-claude**
   - ensureStarted, sendUserPrompt, restart, status

4) **hooks-runtime + hooks-bin**
   - `/hooks/event` ingestion + `/hooks/permission` long-poll
   - PermissionRequest end-to-end with decision JSON output  [oai_citation:17‡Claude Code](https://code.claude.com/docs/en/hooks)
   - best-effort event posting for Pre/Post/Stop with short timeouts (avoid Claude stalls)  [oai_citation:18‡Claude Code](https://code.claude.com/docs/en/hooks)

5) **gateway-discord**
   - bindings (channel → projectId)
   - placeholder reply to create UiHandle
   - renderer mapping RenderFrames to edits/splits/buttons/reactions
   - action handling (approve/deny)

6) **sidecar (pi-agent adapter)**
   - OobRequest queue per project
   - restart/status commands (no LLM required)
   - expand/summarize via pi-agent
   - render progress + results

7) **ledger + debug tooling**
   - ring buffer
   - CLI commands: `rex status`, `rex tail-ledger`, `rex bind discord-channel project`

---

## 20. Assumptions to validate early

1) **Claude Code PermissionRequest behavior**: that returning JSON decision control (exit 0) reliably allows/denies without needing manual terminal interaction. The docs describe this explicitly.  [oai_citation:19‡Claude Code](https://code.claude.com/docs/en/hooks)  
2) **Claude Code hook timeout defaults** and impact on your flow (60s per command by default). We will set hook timeouts explicitly in `.claude/settings.json` for non-permission hooks.  [oai_citation:20‡Claude Code](https://code.claude.com/docs/en/hooks)  
3) **pi-agent integration shape**: whether it’s intended as a library import or a worker/CLI. This spec isolates it behind `PiAgentAdapter`.  
4) **Prompt injection via tmux** still triggers the expected hooks (PreToolUse/PostToolUse/Stop/PermissionRequest) consistently; the hook input schema supports the needed fields.  [oai_citation:21‡Claude Code](https://code.claude.com/docs/en/hooks)  
5) **1 active run per project** is acceptable UX; if you need true concurrency per project, you’ll need deeper correlation between hook events and prompt submissions (harder).

---

If you want this as an actual `DESIGN.md` ready to drop into the new repo (with the package list, protocol enums, and endpoint definitions as formal tables), say so and I’ll format it as a cohesive markdown doc with explicit event schemas for each WS message and each HTTP endpoint.
