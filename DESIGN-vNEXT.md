# Rex vNext — Design Specification (DESIGN.md)

**Status:** Draft (v1)  
**Audience:** Engineers building Rex vNext (Control Plane, Gateways, Hooks Runtime, Sidecar)  
**Primary constraint:** Preserve **tmux + Claude Code** session model initially; isolate behind interfaces.

---

## 1. Summary

Rex vNext is a modular bridge between interactive frontends (Discord today; Slack/terminal later) and a long-lived Claude Code session running in tmux. It consists of:

1. **Gateway Adapters (GA):** platform-specific UIs that normalize inbound messages and render updates via a shared Render IR.
2. **Control Plane (CP):** frontend-agnostic orchestration: project/binding registry, run queue/state machine, session lifecycle, hook ingestion, permission workflow, rendering, and routing.
3. **Hooks Runtime (HR):** a shared library + `rex-hook` binary invoked by Claude Code hooks; it parses stdin payloads, posts events to CP, and for PermissionRequest it blocks until CP returns a decision and outputs decision-control JSON.
4. **Sidecar (SC):** an out-of-band agentic worker (pi-agent) that can transform prompts (expand) and execute actions (restart session, summarize), initiated by gateways, CP, or hook events.

**Default transport:**
- **GA ↔ CP:** WebSocket JSON event stream (low-latency bidirectional).
- **HR ↔ CP:** HTTP (simple for short-lived hook processes; PermissionRequest uses long-poll).

**Observability:** minimal in-memory ring-buffer ledger; optional on-demand dump.

---

## 2. Goals and Non-goals

### 2.1 Goals
- Pluggable, clean separation of **Gateway** vs **Control Plane** (multi-frontend).
- Low-latency **streaming** output and permission interactions.
- Preserve tmux+Claude Code sessions initially; hide behind a `SessionBackend`.
- Sidecar OOB requests via `~/tools/pi-mono/packages/pi-agent`.
- Shared hooks runtime with consistent parsing/validation, retries/timeouts, and minimal observability.
- Pragmatic, greenfield implementation with stable internal contracts.

### 2.2 Non-goals (v1)
- Replacing Claude Code / tmux session model.
- Distributed reliability (queues, durable event buses) beyond a single host.
- True concurrent multi-inflight runs per project. v1 enforces **1 active run per project** and queues the rest.
- Full-fidelity UI parity across platforms; Render IR is intentionally minimal.

---

## 3. Terms and Concepts

- **Project:** a configured root directory + session backend config.
- **Binding:** mapping between a gateway conversation space (Discord channel/thread, Slack channel/thread, terminal session) and a `projectId`.
- **Run:** a single user request execution unit, queued per project. Only one active run per project.
- **UI Handle:** stable reference to a render target within a gateway (message id, thread id, terminal stream id).
- **Render Frame:** platform-agnostic output emitted by CP and rendered by GA.
- **Hook Event:** Claude Code hook payload posted by HR to CP.
- **Permission Request:** special hook event requiring a user decision; HR blocks until CP returns decision.
- **OOB Request:** out-of-band action handled by Sidecar (may transform input or execute control actions).

---

## 4. High-level Architecture

```
     User
      │
      ▼
┌───────────────┐     WebSocket (event stream)     ┌────────────────────┐
│ Gateway (GA)  │  ─────────────────────────────▶  │   Control Plane     │
│ Discord/Slack │  ◀─────────────────────────────  │  Runs/State/Render  │
│ Terminal      │     renders, prompts, updates     │  Sessions/Perms     │
└───────┬───────┘                                   └─────┬──────────────┘
        │                                                   │
        │                                                   │
        │                              internal job queue   │
        │                                                   ▼
        │                                           ┌───────────────┐
        │                                           │ Sidecar (SC)   │
        │                                           │ pi-agent worker│
        │                                           └───────────────┘
        │
        │
        │ HTTP (hooks events + permission long-poll)
        ▼
┌────────────────────┐             tmux send-keys              ┌────────────────────┐
│ Hooks Runtime (HR)  │ ───────────────────────────────────▶   │ tmux + Claude Code │
│ rex-hook binary     │    (Claude Code invokes rex-hook)       │ SessionBackend v1  │
└────────────────────┘                                         └────────────────────┘
```

---

## 5. Deployment Modes

### 5.1 Default
- `rex-control-plane` (Node server)
  - WS server for gateways
  - HTTP server for hooks
  - manages tmux sessions
  - spawns sidecar worker (worker thread or child process)
- `rex-gateway-discord` (Node process)
  - connects to CP via WS
- Claude Code runs inside tmux; hooks invoke `rex-hook` and call CP over HTTP at `127.0.0.1`.

### 5.2 Dev (single process)
- `rex-dev` runs CP and Discord gateway in one Node process, still using the same protocol implementation (in-memory WS adapter or loopback WS).

---

## 6. Transports and Protocol Versioning

### 6.1 WebSocket (GA ↔ CP)
- Single bidirectional JSON event stream.
- All messages wrapped in an `Envelope`.
- Only **must-deliver** events are acked (final renders + permission prompts). Everything else is best-effort.

### 6.2 HTTP (HR ↔ CP)
- Hooks are short-lived processes; HTTP is simplest.
- PermissionRequest uses a single HTTP request that may be held open until a user decision.

### 6.3 Versioning
- Protocol version: `Envelope.v = 1`.
- Breaking changes bump `v`.
- CP rejects unsupported versions with a typed error.

---

## 7. Core Protocol: Envelope

```ts
export type EventId = string;    // uuid
export type GatewayId = string;  // stable per gateway instance
export type ProjectId = string;
export type RunId = string;

export interface Envelope<T extends object = any> {
  v: 1;
  id: EventId;
  ts: number; // epoch ms
  type: string;
  trace?: { gatewayId?: GatewayId; projectId?: ProjectId; runId?: RunId; sessionId?: string };
  payload: T;
}
```

---

## 8. Normalized Input Model

```ts
export interface ConversationRef {
  kind: 'discord' | 'slack' | 'terminal';
  workspaceId?: string; // guild/team/workspace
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

export type UiHandle =
  | { gatewayId: GatewayId; kind: 'message'; id: string; channelId?: string; threadId?: string }
  | { gatewayId: GatewayId; kind: 'thread'; id: string; channelId: string }
  | { gatewayId: GatewayId; kind: 'stream'; id: string };

export interface NormalizedInput {
  gatewayId: GatewayId;
  conversation: ConversationRef;
  projectId: ProjectId;
  ui: UiHandle;
  content: string;
  attachments?: AttachmentRef[];
  metadata?: Record<string, string>;
  receivedAt: number;

  inputKind?: 'message' | 'command';
  command?: { name: string; args?: string };
}
```

---

## 9. Render Pipeline (Render IR)

### 9.1 RenderFrame
```ts
export interface RenderFrame {
  runId: RunId;
  projectId: ProjectId;
  phase: 'queued' | 'progress' | 'permission' | 'final' | 'error';
  title?: string;
  blocks: RenderBlock[];
  actions?: RenderAction[];
  statusLine?: string;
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

### 9.2 Gateway rendering responsibilities
- Implement a renderer that maps `RenderFrame` → platform operations:
  - Discord: create placeholder message, edit message, split overflow, use buttons or reactions.
  - Terminal: stream frames to stdout.
  - Slack: blocks/messages.
- CP emits only Render IR; never Discord/Slack-specific formatting.

### 9.3 Gateway capabilities
```ts
export interface GatewayCapabilities {
  supportsEdits: boolean;
  supportsButtons: boolean;
  supportsReactions: boolean;
  maxMessageChars: number;
}
```

---

## 10. WebSocket Message Types

### 10.1 Gateway → Control Plane

#### `gateway.hello`
```ts
export interface GatewayHello {
  gatewayId: GatewayId;
  kind: 'discord'|'slack'|'terminal';
  capabilities: GatewayCapabilities;
  authToken?: string;
}
```

#### `gateway.input`
```ts
export interface GatewayInput {
  input: NormalizedInput;
}
```

#### `gateway.action`
Used for permission decisions and other UI actions.

```ts
export interface GatewayAction {
  gatewayId: GatewayId;
  projectId: ProjectId;
  runId: RunId;
  ui: UiHandle;
  actionId: string;             // from RenderAction.id
  actor?: { userId?: string; display?: string };
  at: number;
  payload?: unknown;            // future (e.g. updatedInput)
}
```

#### `gateway.bindings.upsert` (optional)
```ts
export interface BindingUpsert {
  binding: Binding;
}
```

### 10.2 Control Plane → Gateway

#### `cp.hello`
```ts
export interface ControlPlaneHello {
  serverId: string;
  protocolVersion: 1;
  features: { hooksHttp: boolean; sidecar: boolean; };
}
```

#### `cp.render`
```ts
export interface ControlPlaneRender {
  ui: UiHandle;
  frame: RenderFrame;
  mustAck?: boolean;
}
```

#### `cp.toast` (ephemeral)
```ts
export interface ControlPlaneToast {
  ui?: UiHandle;
  projectId?: ProjectId;
  level: 'info'|'warn'|'error';
  message: string;
}
```

#### `cp.ack`
```ts
export interface Ack {
  ackOf: EventId;
}
```

#### `cp.error`
```ts
export interface ControlPlaneError {
  code: string;
  message: string;
  detail?: unknown;
}
```

---

## 11. Projects and Bindings

### 11.1 Project model
Bindings are not embedded Discord-specific fields. Projects can have multiple bindings.

```ts
export interface ProjectConfig {
  projectId: ProjectId;
  rootDir: string;
  tmuxSession: string;
  createdAt: number;

  // policy/config
  permissionPolicy?: PermissionPolicy;
}
```

### 11.2 Binding model
```ts
export interface Binding {
  bindingId: string;         // uuid
  gatewayId: GatewayId;
  conversation: ConversationRef; // identifies channel/thread/terminal session
  projectId: ProjectId;
  createdAt: number;
}
```

### 11.3 Persistence
- JSON file(s) under `~/.rex/state/`:
  - `projects.json`
  - `bindings.json`
- CP loads on startup, writes on updates.
- Ledger is separate and in-memory (optionally dumpable).

---

## 12. Runs: Queue and State Machine

### 12.1 Run model
```ts
export type RunStatus =
  | 'queued'
  | 'injecting'
  | 'running'
  | 'awaiting_permission'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface Run {
  runId: RunId;
  projectId: ProjectId;
  createdAt: number;
  input: NormalizedInput;
  ui: UiHandle;
  status: RunStatus;
  lastHookAt?: number;

  // Minimal progress aggregation for rendering
  progress?: {
    toolUseId?: string;
    lastMessage?: string;
  };
}
```

### 12.2 Invariants
- At most one `activeRun` per project.
- New inputs while a run is active are queued FIFO.
- Hook events are attributed to the active run of that project.
- Permission requests transition active run to `awaiting_permission`.

### 12.3 State transitions (minimum)
- `queued` → `injecting` (RunManager selects run)
- `injecting` → `running` (sent to SessionBackend)
- `running` ↔ `awaiting_permission` (PermissionRequest hook + decision)
- `running` → `completed` (Stop/SubagentStop/SessionEnd hook or other completion signal)
- `*` → `failed` (unrecoverable)
- `*` → `cancelled` (explicit cancel)

---

## 13. Session Backend Interface (tmux + Claude Code v1)

```ts
export interface SessionStatus {
  projectId: ProjectId;
  healthy: boolean;
  tmuxSession?: string;
  lastSeenAt?: number;
  claudeSessionId?: string; // from hook payloads when observed
}

export interface SessionBackend {
  ensureStarted(project: ProjectConfig): Promise<void>;
  restart(projectId: ProjectId, reason?: string): Promise<void>;
  status(projectId: ProjectId): Promise<SessionStatus>;

  sendUserPrompt(
    projectId: ProjectId,
    text: string,
    opts?: { attachments?: AttachmentRef[] }
  ): Promise<void>;
}
```

`TmuxClaudeBackend` is the v1 implementation:
- Creates/attaches tmux session
- Runs `claude` in project root
- Injects prompt via `tmux send-keys` + Enter
- Optionally stages attachments to a temp path and references them in the prompt

---

## 14. Hooks Runtime (HR)

### 14.1 Components
- `@rex/hooks-runtime` (library)
  - `readStdinJson()`
  - schema validation (zod)
  - HTTP client with timeouts/retries
  - permission long-poll helper
- `rex-hook` (binary)
  - reads stdin payload
  - dispatches by `hook_event_name`
  - calls CP HTTP endpoints

### 14.2 HR behavior classes
- **Best-effort events** (PreToolUse/PostToolUse/Notification/Stop/SessionStart/SessionEnd/SubagentStop)
  - short timeout (500–1500ms)
  - 0–1 retries
  - failure does not block Claude (exit 0, optionally stderr debug)
- **Blocking permission** (PermissionRequest)
  - POST to CP `/hooks/permission` and wait for decision
  - on decision: print decision-control JSON to stdout, exit 0
  - on timeout/unreachable: deny (fail closed) via decision JSON, exit 0

### 14.3 CP HTTP endpoints for hooks

#### `POST /hooks/event`
- Body: `{ hook: <stdin payload>, meta: { hookRunId, pid, ts } }`
- Response: `204`

#### `POST /hooks/permission`
- Body: `{ hook: <stdin payload>, meta: { hookRunId, pid, ts } }`
- Response (delayed until decision): `200 { decision, updatedInput?, message?, interrupt? }`

### 14.4 Authentication
- All HR → CP requests include `X-Rex-Token`.
- CP binds hook server to `127.0.0.1` by default.

---

## 15. Permission Workflow (End-to-end)

1. Claude Code invokes PermissionRequest hook.
2. `rex-hook` sends blocking `POST /hooks/permission`.
3. CP creates `PendingPermission` tied to `projectId` + `runId` + `tool_use_id` (if present).
4. CP emits `cp.render` with actions: approve/deny/always allow.
5. Gateway surfaces the prompt; user selects action.
6. Gateway sends `gateway.action`.
7. CP resolves pending permission and responds to the blocked HTTP request.
8. Hook prints decision-control JSON to stdout and exits 0.

### 15.1 Permission policies
- Default: prompt user
- Optional: “always allow” rules stored per project (scope: tool name + matcher)
- Timeout: fail closed (deny)

---

## 16. Sidecar (SC)

### 16.1 Purpose
- Observe/control running sessions (restart/status)
- Handle OOB requests:
  - expand prompt before sending
  - summarize transcript/tool output for UI
  - restart Claude session
- Use pi-agent as the framework

### 16.2 OOB schema
```ts
export interface OobRequest {
  id: string; // uuid
  projectId: ProjectId;
  runId?: RunId;
  source: { kind: 'gateway'|'hook'|'cp'; ref?: string };
  kind: 'expand' | 'restart_session' | 'status' | 'summarize' | string;
  payload?: unknown;
  replyTo?: UiHandle;
  createdAt: number;
}

export interface OobOutcome {
  id: string;
  ok: boolean;
  message?: string;
  transformedPrompt?: string;
  sideEffects?: SideEffect[];
}

export type SideEffect =
  | { t: 'session.restart'; projectId: ProjectId; reason?: string }
  | { t: 'gateway.render'; ui: UiHandle; frame: RenderFrame }
  | { t: 'run.cancel'; projectId: ProjectId; runId: RunId; reason?: string };
```

### 16.3 Execution model
- CP maintains a per-project OOB queue.
- Sidecar executes in worker thread/process to isolate LLM latency and failure.
- Inline transforms (expand) block only the specific run’s injection, not CP globally.

### 16.4 Tools exposed to pi-agent (strict allowlist)
- `rex.session.status(projectId)`
- `rex.session.restart(projectId, reason?)`
- `rex.project.list()`
- `rex.run.active(projectId)`
- `rex.transcript.tail(projectId, nLines)` (optional)

No arbitrary shell execution in v1.

---

## 17. Observability: Minimal Ledger

### 17.1 Requirements
- In-memory ring buffer (default size ~2000)
- Minimal entries (no large payloads)
- Correlation via `projectId`, `runId`, `toolUseId`, `gatewayId`

### 17.2 Entry types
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

### 17.3 Debug endpoints (dev-only)
- `GET /debug/ledger?tail=N`
- `POST /debug/ledger/dump` → writes JSONL once

---

## 18. Security

- CP WS requires auth token; denies unauthenticated gateways.
- Hook HTTP server binds to `127.0.0.1`; requires `X-Rex-Token`.
- Permission requests fail closed.
- Sidecar tool allowlist (no arbitrary code execution).
- Limit log/ledger content; avoid storing full prompt text by default.

---

## 19. Failure Modes & Handling

- **Gateway disconnects:** CP continues runs; progress frames may be dropped; permission requests time out to deny.
- **CP restart:** reload projects/bindings JSON; reattach to existing tmux sessions lazily; gateways reconnect.
- **Sidecar failure:** job fails; render error; inline transforms either passthrough or abort run by policy.
- **Hook event delivery failure:** best-effort hooks time out quickly; permission is blocking and will deny on timeout.

---

## 20. Monorepo Layout

```
packages/
  shared/                 # types: Envelope, Render IR, NormalizedInput
  protocol/               # zod schemas for WS/HTTP payloads
  control-plane/          # WS + HTTP servers + core services
  gateway-core/           # base adapter + renderer helpers
  gateway-discord/        # Discord adapter implementation
  hooks-runtime/          # stdin parsing + HTTP client + decisions
  hooks-bin/              # rex-hook binary
  session-tmux-claude/    # SessionBackend v1
  sidecar/                # OOB orchestrator + worker + pi-agent adapter
  cli/                    # rex CLI (projects, bindings, status, ledger tail)
```

---

## 21. Implementation Milestones

1. **shared/protocol**: define Envelope, Render IR, NormalizedInput, schemas.
2. **control-plane skeleton**: WS server; ProjectRegistry; RunManager; basic rendering.
3. **session-tmux-claude**: start/status/restart/sendUserPrompt.
4. **hooks runtime + bin**: `/hooks/event` ingestion + `/hooks/permission` long-poll; permission decisions.
5. **gateway-discord**: bindings + placeholder UI handle + render + action handling.
6. **sidecar**: restart/status commands; then expand/summarize via pi-agent.
7. **ledger + CLI/debug**: ring buffer, tail/dump tools.

---

## 22. Assumptions to Validate Early

1. Claude Code PermissionRequest supports decision-control JSON output + exit 0 reliably.
2. Hook timeout defaults and how to set them in `.claude/settings.json` for your environment.
3. pi-agent integration API shape (library vs worker process) — isolated behind `PiAgentAdapter`.
4. One active run per project is acceptable UX for v1.
5. Hook input fields (`cwd`, `transcript_path`, `session_id`) are sufficient to map events to a project.

---
