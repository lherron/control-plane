# GW↔CP Protocol Upgrade Plan (Align to `AgentSessionEvent`)

This plan reshapes the **Gateway (GW) ↔ Control Plane (CP)** protocol so that the primary “UI update” stream is a **typed, ordered stream of `AgentSessionEvent`-style events**, mirroring the subscription/consumption model described in `docs/PI-ARCH.md` and implemented in `~/tools/pi-mono`.

## 0) References (source-of-truth)

- Rex today (v1):
	- Types: `packages/shared/src/types.ts`
	- Schemas: `packages/protocol/src/ws.ts`
	- CP WS server: `packages/control-plane/src/gateway-server.ts`
	- CP render fanout: `packages/control-plane/src/render-hub.ts`
	- Run state machine: `packages/control-plane/src/run-manager.ts`
	- Permission flow: `packages/control-plane/src/permission-manager.ts`
	- Gateways: `packages/gateway-discord/src/index.ts`, `packages/gateway-terminal/src/hooks/useGatewayConnection.ts`
- Pi event model to match:
	- Event union: `~/tools/pi-mono/packages/ai/src/agent/types.ts` (`AgentEvent`)
	- Session event union: `~/tools/pi-mono/packages/coding-agent/src/core/agent-session.ts` (`AgentSessionEvent`)
	- Semantics overview: `docs/PI-ARCH.md` §2 + §9

## 1) Goal / Non-goals

**Goal**
- Make the GW render/update path consume a stream of **`AgentSessionEvent`-shaped events** (turn/message/tool lifecycle), rather than CP pushing pre-rendered `RenderFrame`s.
- Preserve Rex features that don’t exist in pi (queueing, permission gating, cross-gateway watch/attach) by adding **Rex-specific event extensions** while keeping the core event grammar compatible with pi’s.

**Non-goals (for this upgrade)**
- Replacing session backends (tmux / agents-sdk / playback).
- Full token-level assistant streaming if the backend can’t provide it (we can add later).
- Redesigning UI/UX (Discord + terminal can continue to present “frames” derived from events during migration).

## 2) Current state (v1) summary

Today the WS protocol is “render-frame centric”:

- GW→CP: `gateway.input`, `gateway.action`, `gateway.subscribe`
- CP→GW: `cp.render` (full `RenderFrame`), `cp.subscribe.ack` (optional `RenderFrame` snapshot), `cp.send`, `cp.delete`, `cp.toast`
- CP maintains `RenderHub` for project-level fanout to watchers (“watch/attach”).

This makes CP a *renderer* (opinionated about UI), while pi’s `AgentSessionEvent` model makes the “core” a *producer of events* and keeps rendering in the UI layer.

## 3) Target end-state (v2): “event-stream centric”

### 3.1 Event stream contract (match pi)

The primary stream is a sequence of discriminated-union events with `type`:

- `agent_start` / `agent_end`
- `turn_start` / `turn_end`
- `message_start` / `message_update` / `message_end`
- `tool_execution_start` / `tool_execution_update` / `tool_execution_end`

…plus Rex extensions (see §3.3).

The intent is that **any GW UI (Discord, terminal, Slack, etc.) can subscribe once and render purely from this stream**, like pi’s TUI and RPC mode both consume `AgentSessionEvent`.

### 3.2 Wire protocol shape

Add a new stream kind: `session_events` (or `agent_session_events`).

- GW→CP: `gateway.subscribe` (extend) *or* add `gateway.session.subscribe`
	- `streamKind: 'session_events'`
	- `projectId`
	- `mode: 'watch' | 'attach'`
	- `runId?` (only meaningful for `attach`)
	- `streamId?` (client-chosen logical name, default `'main'`)
	- `wantSnapshot?: boolean`
	- `since?: { seq?: number; lastEventId?: string; ts?: number }` (resync)
- CP→GW: `cp.subscribe.ack` (extend)
	- `streamKind`
	- `streamId`
	- `projectId`, `mode`, `runId?`
	- `snapshot?: SessionEventsSnapshot` (new; see below)
- CP→GW: `cp.session.event` (new)
	- `streamId`
	- `seq` (monotonic per `(projectId, streamId)` stream)
	- `event: AgentSessionEvent | RexSessionEvent`
	- CP SHOULD also fill `env.trace` with `{ gatewayId, projectId, runId, sessionId }` whenever known.

**Snapshot shape (minimal + evolvable)**
- `SessionEventsSnapshot` should be “enough to render immediately” for a late-joiner:
	- `seq` (latest emitted seq)
	- `focusedRunId?: string` (best-effort in watch mode)
	- `runs: Array<{ runId, status, createdAt, inputPreview?: string }>` (for headers)
	- `replay?: RexSessionEvent[]` (optional bounded replay; e.g. last N events for focused run)
	- (later) `state?: { messages, pendingToolCalls, queuedPrompts }` if we choose to mirror pi’s `get_state`

### 3.3 Rex-specific event extensions (keep pi-compatible core)

Rex has concepts that pi’s `AgentSessionEvent` doesn’t encode. Add them as *additional* event variants rather than overloading pi’s core ones:

- Run queueing/lifecycle (CP-owned):
	- `{ type: 'run_queued', runId, projectId, queuedAt, input }`
	- `{ type: 'run_started', runId, projectId, startedAt }` (can coincide with `agent_start`)
	- `{ type: 'run_completed', runId, projectId, completedAt, outcome: 'success'|'error'|'cancelled' }` (can coincide with `agent_end`)
- Permission gating (CP-owned):
	- `{ type: 'permission_request', runId, projectId, toolUseId, toolName, toolInput, ui, requestedAt }`
	- `{ type: 'permission_decision', runId, projectId, toolUseId, decision: 'allow'|'deny'|'always_allow', source, decidedAt }`
- Cross-gateway routing/debug:
	- `{ type: 'toast', level, message, projectId?, runId? }` (optional; could reuse `cp.toast` too)

Guideline: **when possible, express progress using the pi core events** (tool start/end, message lifecycle) and use Rex extensions only for “control-plane-only” concerns (queue/permissions).

## 4) Mapping: Rex hook + run model → `AgentSessionEvent`

Implement a single adapter in CP that translates *what CP knows today* into the event grammar:

### 4.1 From gateway input / RunManager

- On `RunManager.enqueue()`:
	- emit `run_queued`
- On `RunManager.startRun()`:
	- emit `agent_start` + `turn_start`
	- emit `message_start` + `message_end` for the user prompt
		- message shape can be minimal: `{ role: 'user', content: [{ type: 'text', text }] }` or `{ role: 'user', content: string }` (choose once; keep consistent)

### 4.2 From hooks

Hook name → event mapping (best-effort; token streaming optional):

- `PreToolUse`:
	- emit `tool_execution_start` with `{ toolCallId: tool_use_id, toolName, args: tool_input }`
- `PostToolUse`:
	- emit `tool_execution_end` with `{ result: { content: [{type:'text', text: <tool output> }], details: <raw> }, isError }`
	- optionally also emit `message_start/message_end` for a synthetic `toolResult` message (pi style)
- `Notification`:
	- either:
		- emit `tool_execution_update` (if it can be attributed to a current toolUseId), or
		- emit a Rex extension `{ type: 'run_note', ... }` (avoid spamming `message_update` with non-assistant text)
- `Stop` / `SessionEnd` / `SubagentStop`:
	- emit `message_start/message_end` for the assistant (with final text from transcript/last_response)
	- emit `turn_end` (including any tool results we emitted)
	- emit `agent_end`

### 4.3 Permission flow (PermissionManager)

- When a permission is requested:
	- emit `permission_request` (Rex extension)
	- ALSO (recommended) emit `tool_execution_start` with `args` so UIs can render “what is being requested” without understanding Rex extensions.
- When decided:
	- emit `permission_decision` (Rex extension)
	- optionally emit a `tool_execution_end` with `isError=true` for denied tools (so the stream is self-describing even if a UI ignores permission-specific events).

## 5) Migration strategy (minimize churn)

### Phase 1 — Add v2 event protocol in parallel (no UI rewrite yet)

- Add new shared types + zod schemas:
	- `packages/shared`: introduce `AgentEvent`/`AgentSessionEvent`-compatible TS unions (subset first).
	- `packages/protocol`: add schemas for:
		- new subscribe fields (`streamKind`, `since`)
		- `cp.session.event` and `SessionEventsSnapshot`
	- Fix schema drift while here (e.g. `RenderBlock` currently includes `t:'tool'` in `@rex/shared` but it is missing from `packages/protocol/src/ws.ts`).

- CP emits both:
	- legacy `cp.render` (so existing gateways keep working)
	- new `cp.session.event` stream (for early adopters / terminal gateway)

### Phase 2 — Provide a shared “event reducer → RenderFrame” bridge

To avoid rewriting gateway renderers immediately:

- Add an event reducer (state machine) in a shared place (`packages/shared` or `packages/gateway-core`):
	- input: `RexSessionEvent` stream
	- output: a derived `RenderFrame` (or “view model”) compatible with existing Discord/terminal rendering
	- this reducer should be deterministic and support replay (for snapshots and tests)

This keeps gateways simple:
- GW receives `cp.session.event`
- GW feeds events into reducer
- GW renders the resulting `RenderFrame` using existing rendering code (`renderToDiscord`, terminal `BlockRenderer`, etc.)

### Phase 3 — Migrate gateways

- `gateway-terminal` first (it already has reconnect logic and watch/attach semantics):
	- switch to subscribing to `streamKind: 'session_events'`
	- render via reducer-derived frames
- `gateway-discord` next:
	- switch from `cp.render` to `cp.session.event`
	- keep `gateway.action`/buttons flow; map to permission decisions as before

### Phase 4 — Deprecate v1 render frames

- Remove `cp.render` / `RenderHub` once all gateways are on event streams.
- Keep a short compatibility window if needed behind feature flags.

## 6) Reliability and resync (align with event streams)

Event streams are only useful if reconnect/resync is well-defined.

- Add `seq` to `cp.session.event` (monotonic per stream).
- On reconnect, GW resends `gateway.subscribe` with `since.seq` (last processed).
- CP replies with:
	- `cp.subscribe.ack.snapshot` containing either:
		- bounded replay of missed events, or
		- a state snapshot + a fresh `seq` baseline.

Keep existing “must ack” semantics, but apply it to **critical events only**:
- permission_request (must be seen)
- final/completed notification (optional)

## 7) Tests (prove the new contract)

Add/adjust integration tests under `tests/integration/`:

- `session-events-subscribe.test.js`
	- subscribe returns ack with `streamKind:'session_events'`
	- snapshot includes `seq` and at least one run summary (when applicable)
- `session-events-watch-fanout.test.js`
	- producer starts a run; subscriber receives a consistent event sequence
	- validate ordering: `agent_start` → `message_* user` → tool events → assistant `message_end` → `agent_end`
- `session-events-resync.test.js`
	- subscriber disconnects mid-run; reconnects with `since.seq`; receives replay or snapshot without gaps
- Update existing render-hub tests or split them:
	- keep `render-hub-subscribe.test.js` for v1 until deprecation, then remove/replace.

## 8) Open questions / decisions to lock early

- **Message shape compatibility:** do we copy pi’s `Message` + content blocks exactly, or define a Rex-minimal subset and provide a converter?
- **Assistant streaming:** can any backend provide deltas? If not, is it acceptable to emit only `message_start` + `message_end` for assistant?
- **Snapshot policy:** bounded replay vs full state snapshot (size limits, privacy, memory).
- **Permission representation:** treat permission as a first-class Rex event, or encode it as a tool lifecycle with a `requiresApproval` flag?
- **Where does “rendering” live long-term?**
	- End state likely pushes more rendering into gateways (pi style),
	- but we can keep a shared reducer that produces `RenderFrame` as a stable intermediate UI model.

