# Session / Run / Event Lifecycle (CP + pi)

This is the **runtime flow** the Swift gateway should expect when speaking to CP.

## 1) Connection + subscription lifecycle
1) **WS connect** to `ws://<cp-host>:<cp-port>/ws`.
2) Send `gateway.hello` with `gatewayId`, `kind`, `capabilities`, and `authToken`.
3) CP replies with `cp.hello` and `cp.bindings.snapshot`.
4) Send `gateway.session.subscribe`:
   - `mode: "watch"` for project stream (`streamId: "main"`).
   - `mode: "attach"` for a specific `runId`.
   - `streamId` can also be a **sessionId** for session-scoped events.
5) CP replies with `cp.session.subscribe.ack`, including a **snapshot** and current `seq`.

Event fanout is managed by **EventHub**:
- Each stream has a monotonically increasing `seq`.
- `since.seq` enables replay after reconnect.

## 2) Session resolution (how CP picks a session)
When the gateway sends `gateway.session.input`:
1) If a binding explicitly pins a `sessionId`, CP uses it.
2) If the conversation is a Discord thread, CP uses (or creates) a **thread session**.
3) Otherwise CP uses (or creates) the **default session** for the project.

Session metadata is persisted in `REX_STATE_DIR/sessions/index.json`.

## 3) Run lifecycle (CP-owned)
- Input -> `run_queued` event.
- Run is **queued per session** (FIFO per session).
- CP sets status transitions in `Run.status`:
  `queued -> injecting -> running -> awaiting_permission? -> completed|failed|cancelled`.

Relevant CP log events:
- `run.enqueue` (run created + queued)
- `run.state` (status changes)
- `run.start.failed` (backend start failure)

## 4) Session backend lifecycle (pi)
- CP ensures the session backend is started.
- For `pi` backend: pi-coding-agent runs **in-process**, and CP forwards its
  `AgentSessionEvent` stream into Rex events.
- CP passes the CP runId into pi for event correlation.

Important pi detail:
- **Permission gating is not enforced before tool execution** in the current pi backend.
  Permission events may arrive *after* a tool already ran ("trusted mode").

## 5) Event lifecycle (RexSessionEvent)
Typical event flow for a run:
1) `run_queued`
2) `run_started`
3) `agent_start`
4) `turn_start`
5) `message_start` -> `message_update`* -> `message_end`
6) `tool_execution_start/update/end`* (optional)
7) `turn_end`
8) `agent_end`
9) `run_completed` (or `run_failed`/`run_cancelled`)

*Some events may be repeated multiple times (streaming deltas, multiple tools).

## 6) Where events are cached
- EventHub caches the **last ~10 minutes** of events (up to 100) per project
  for replay on reconnect.
- The **ledger** is a separate in-memory ring buffer of recent control-plane
  actions (not full session events).

## 7) Gateway implementation notes (context only)
Current gateways (`gateway-discord`, `gateway-terminal`) use `gateway-core` for
WS protocol handling and render **RenderFrame** from session events. The Swift
gateway should treat these as reference implementations only -- debugging is done
via CP logs + admin/debug endpoints, not via gateway code.
