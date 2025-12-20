# GW↔CP Boundary Gaps (vs Clawdis) + Recommended Solutions

This document compares the **Gateway Adapter ↔ Control Plane** boundary in Rex vNext with the boundary semantics used by **Clawdis** (single always-on gateway + WS control plane). It focuses on *boundary-level* gaps: protocol, reliability, security, and operability.

---

## Protocol & Transport (GA ↔ CP over WebSocket)

- **No negotiated handshake/versioning**
  - **Gap:** Rex uses `gateway.hello` / `cp.hello` but does not negotiate protocol versions, policies, or required features.
  - **Recommended solution:** Add a mandatory `gateway.connect` request that includes `minProtocol`, `maxProtocol`, `client` identity, `caps`, and `auth`; CP responds with `cp.helloOk` containing the selected `protocol`, `serverId`, `features`, and connection `policy`. Reject incompatible clients explicitly.

- **No explicit policy/backpressure contract**
  - **Gap:** No shared limits for max frame size, buffered bytes, or timeouts.
  - **Recommended solution:** Include `policy` in `cp.helloOk` (e.g., `maxPayloadBytes`, `maxBufferedBytes`, `pingIntervalMs`, `idleTimeoutMs`) and enforce both sides:
    - Drop/close on oversize inbound frames.
    - Stop sending (or close) when outbound buffered bytes exceed a threshold.

- **No keepalive semantics**
  - **Gap:** No explicit tick/ping contract; liveness relies on TCP/WebSocket behavior.
  - **Recommended solution:** Add `cp.tick` (or implement WS ping/pong with a clear interval); treat missed ticks as degraded and trigger reconnect with backoff.

- **No graceful shutdown event**
  - **Gap:** Gateways cannot distinguish “CP intentionally shutting down” vs “random disconnect”.
  - **Recommended solution:** Add `cp.shutdown { reason, restartExpectedMs? }` and have gateways fast-reconnect with jitter/backoff; optionally delay reconnect if `restartExpectedMs` is known.

- **Capabilities declared but not enforced**
  - **Gap:** `GatewayCapabilities` exist, but CP doesn’t reliably degrade behavior based on them.
  - **Recommended solution:** Make CP capability-aware:
    - If `supportsButtons=false`, render permission requests as command-based UX.
    - If `supportsEdits=false`, avoid `edit` semantics; use append.
    - Always respect `maxMessageChars` at render time (prefer CP pre-chunking).

- **Open-ended message typing**
  - **Gap:** The envelope allows `type: string` and `payload: unknown` in many places; runtime validation is limited.
  - **Recommended solution:** Define a closed set of message types with per-type schemas; validate on both ends and respond with typed `cp.error` frames for bad requests.

---

## Reliability & “Exactly-once-ish” Delivery

- **No idempotency keys for side effects**
  - **Gap:** Retries and reconnects can duplicate work (duplicate renders, duplicate sends, duplicate deletes, duplicate permission decisions).
  - **Recommended solution:** Add `idempotencyKey` to:
    - GA→CP: `gateway.input`, `gateway.action`, `gateway.bindings.upsert`
    - CP→GA: `cp.render`, `cp.send`, `cp.delete` (and any future “do something” messages)
    - Maintain a bounded TTL dedupe cache keyed by `(gatewayId, type, idempotencyKey)`.

- **`mustAck` is not enforced**
  - **Gap:** CP emits `mustAck` but does not track pending acks, time out, or retry; acks are informational only.
  - **Recommended solution:** Implement ack tracking:
    - CP stores pending acks for any `mustAck` message with `sentAt`, `retryCount`, and `nextRetryAt`.
    - If ack not received, resend with exponential backoff up to a cap; eventually mark the render/send/delete as failed and surface it (render error + logs).
    - GA de-dupes by `env.id`/`idempotencyKey` and always responds with `cp.ack`.

- **No resend/resync after reconnect**
  - **Gap:** On reconnect, the GA has no way to ask “what did I miss?”, and CP doesn’t automatically resend required state.
  - **Recommended solution:** Add a resync flow:
    - GA sends `gateway.resync { lastSeenSeq?, knownBindingsVersion?, activeUiHandles? }`
    - CP responds with `cp.snapshot` and replays any pending `mustAck` frames.

- **No ordering model**
  - **Gap:** Render updates and actions can reorder across reconnects or network jitter.
  - **Recommended solution:** Add `seq` numbers per CP→GA connection (and optionally per-run sequence for render frames). GA detects gaps and triggers resync.

- **Gateway WS client has no auto-reconnect/backoff**
  - **Gap:** A transient CP restart or network flap takes the gateway down until a supervisor restarts it.
  - **Recommended solution:** Implement reconnection with capped exponential backoff + jitter and a clean “re-hello / resync / bindings refresh” contract.

---

## State Plane (Snapshot, Presence, Health)

- **No initial snapshot hydration**
  - **Gap:** Gateways come up “blind” and only learn bindings after asking; there is no standard “here’s the world state” response.
  - **Recommended solution:** Introduce `cp.snapshot` (sent at connect and on request) containing:
    - bindings for this gateway (plus a `bindingsVersion`)
    - server features/policy
    - active runs summary relevant to that gateway (optional)

- **No gateway presence model**
  - **Gap:** CP doesn’t expose “which gateways are connected, from where, with what capabilities”.
  - **Recommended solution:** Track and expose per-gateway presence:
    - `gatewayId`, `kind`, `connectedAt`, `lastSeenAt`, `version/build`, `capabilities`
    - Provide admin/debug endpoints and/or `cp.presence` events for UIs/ops.

- **No CP “health/status” on the same boundary**
  - **Gap:** Operators can’t use a single boundary protocol to diagnose state; it becomes “look at logs”.
  - **Recommended solution:** Add CP WS methods/events for `health`, `status`, `projects`, `bindings`, and “stuck run diagnostics”.

---

## Security & Authorization

- **Single shared token only**
  - **Gap:** Any token leak can authorize arbitrary gateways.
  - **Recommended solution:** Support per-gateway credentials/registration (even a simple `allowedGatewayIds` allowlist + rotating tokens) while keeping the dev token path.

- **No per-user authorization for actions**
  - **Gap:** Anyone who can press a button in Discord can approve/deny tool permissions (or other actions), unless the gateway enforces policy itself.
  - **Recommended solution:** Enforce action authorization in CP:
    - gate “approve/deny” to the requestor and/or an allowlisted role set
    - store/verify `actor` fields on `gateway.action`

- **Hooks permission is fail-open in many cases**
  - **Gap:** On invalid payload/unknown project/no active run, permission defaults to allow; this widens blast radius.
  - **Recommended solution:** Make fail-open/fail-closed configurable per project/environment, and at minimum fail-closed for high-risk tools unless explicitly always-allowed.

- **No replay protection**
  - **Gap:** A captured message can potentially be replayed if tokens leak.
  - **Recommended solution:** With idempotency keys, also include `ts` and reject overly old requests (simple replay window).

- **No boundary-wide sensitive logging policy**
  - **Gap:** Content can leak into logs accidentally across surfaces.
  - **Recommended solution:** Standardize boundary logging: log lengths + stable ids by default; allow full content only under an explicit `REX_LOG_SENSITIVE=1`.

---

## Observability & Debuggability

- **Trace correlation not enforced**
  - **Gap:** Not all messages reliably carry `trace` fields; hard to stitch GW↔CP↔run.
  - **Recommended solution:** Require `trace` on all boundary messages and auto-inject from context:
    - `gatewayId`, `projectId`, `runId`, `uiId`
    - `sessionId` / `toolUseId` where relevant

- **No boundary telemetry primitives**
  - **Gap:** Can’t easily answer “what’s broken”: ack latency, resend counts, render spam, reconnect loops.
  - **Recommended solution:** Emit structured events and/or compute metrics from logs:
    - ack latency + timeout counts
    - resend counts
    - render time-to-first-byte and total time-to-final
    - reconnect counts and auth failures

- **No “recent boundary events” debug surface**
  - **Gap:** Requires log spelunking; no minimal “ledger for boundary traffic”.
  - **Recommended solution:** Add a bounded in-memory ring for boundary events (redacted) exposed via `/debug` or a WS stream.

---

## Rendering & UX Contract (CP → GA)

- **Render IR too small for richer UX**
  - **Gap:** Limited ability to express UI intent: ephemeral vs persistent, edit vs append, progress groups, etc.
  - **Recommended solution:** Extend Render IR with:
    - `renderMode`: `edit|append|replace_thread`
    - `ephemeral`/`ttlMs` for transient notices
    - stable `progress_list` ids (already present) + optional grouping

- **No consistent permission UX fallback**
  - **Gap:** Permission UX assumes buttons.
  - **Recommended solution:** Standardize a command fallback:
    - `/approve <runId>` `/deny <runId>` `/always <toolName>`
    - Gateways render instructions when `supportsButtons=false`.

- **Chunking handled only in gateway**
  - **Gap:** CP can generate huge frames; gateway splits, which can spam channels.
  - **Recommended solution:** Make CP aware of gateway `maxMessageChars` and optionally produce a compact summary + expandable chunks.

---

## Run Lifecycle Robustness (GA ↔ CP ↔ Session Backend)

- **No mid-run disconnect strategy**
  - **Gap:** If gateway disconnects during a run, CP behavior is not explicit (delivery can silently fail).
  - **Recommended solution:** Define policy:
    - Continue run but mark “delivery impaired”, buffer final, send on reconnect; or
    - Abort/pause when delivery is required.

- **No run cancellation**
  - **Gap:** Operators can’t cancel runaway runs via boundary.
  - **Recommended solution:** Add `gateway.cancelRun` and admin cancel; propagate to session backend (tmux cancel / SDK abort) and render a final “canceled” frame.

- **No stuck-run watchdog**
  - **Gap:** Runs can hang without a clear timeout path at CP level.
  - **Recommended solution:** Add watchdogs based on last hook activity and backend health; emit “stuck” renders and optionally auto-restart session backend.

- **No persistence of run state across CP restart**
  - **Gap:** CP restart loses active run context and UI handle mapping.
  - **Recommended solution:** Persist minimal run metadata (active run per project, last UI handle, last render) so reconnecting gateways can rehydrate.

---

## Hooks Boundary (Hooks Runtime ↔ CP over HTTP)

- **Permission correlation is “active run at the time”**
  - **Gap:** Permissions rely on “current active run for project”, which can be ambiguous if timing slips.
  - **Recommended solution:** Include an explicit correlation key in hook ingress meta (ideally `runId` or a deterministic run correlation id).

- **No dedupe for hook events**
  - **Gap:** Replayed hook events can spam progress and confuse state.
  - **Recommended solution:** Add an event id derived from the hook payload (or computed hash) and dedupe in CP.

- **No explicit permission timeout contract surfaced to UI**
  - **Gap:** Timeouts or CP unavailability fall back to allow/deny silently depending on implementation.
  - **Recommended solution:** Make permission outcomes explicit and render them (e.g., “timed out → allowed” vs “timed out → denied”) and record them in the ledger/recordings.

- **No additional hook authentication beyond shared token**
  - **Gap:** If not strictly loopback-only, it’s easy to misuse.
  - **Recommended solution:** Keep loopback as default; if exposed, consider per-project tokens or signed payloads.

---

## Sidecar / Out-of-band (OOB) Actions

- **Pi-agent adapter is a noop**
  - **Gap:** Sidecar exists in architecture but isn’t functional.
  - **Recommended solution:** Implement a real adapter to run pi-agent tasks with:
    - strict input/output schema
    - timeouts
    - concurrency limits per project

- **No OOB streaming contract**
  - **Gap:** Gateways can’t show progress for long-running OOB work.
  - **Recommended solution:** Add `cp.oob.progress` / `cp.oob.final` events and render support.

- **No policy for OOB permissioning**
  - **Gap:** Restart/summarize/expand can be dangerous.
  - **Recommended solution:** Add per-project allowlists/policies for OOB actions and who can trigger them.

---

## Media / Attachments

- **No durable attachment storage/rehydration**
  - **Gap:** Only URL refs; URLs can expire or be inaccessible to the backend environment.
  - **Recommended solution:** Add an attachment service:
    - fetch/store with size limits + content hashing
    - stable references passed to session backend
    - retention/expiry controls

- **No content-type/size enforcement**
  - **Gap:** Large/bad attachments can cause failures or costs.
  - **Recommended solution:** Enforce max sizes and allowed MIME types at ingress; render a clear explanation of what was dropped.

- **No outbound media story**
  - **Gap:** CP→GA doesn’t have a structured “send media” contract.
  - **Recommended solution:** Define `cp.send` to support attachments (upload vs link) with capability-aware fallback.

---

## Ops & Tooling

- **No “boundary conformance” harness**
  - **Gap:** Hard to safely evolve the protocol.
  - **Recommended solution:** Add an automated gateway-simulator test that validates:
    - connect/helloOk negotiation
    - ack/resend behavior
    - dedupe/idempotency
    - snapshot/resync correctness

- **Remote access model not codified**
  - **Gap:** Boundary behavior changes when exposed on LAN vs loopback-only.
  - **Recommended solution:** Document a loopback-first model and recommended remote patterns (SSH tunnel/VPN/tailnet) and require token when non-loopback.

