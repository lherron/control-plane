# Feature Request: In-Flight User Input for Agent SDK Sessions

Date: 2026-02-14
Owner: control-plane
Status: Proposal

## Summary
Enable control-plane sessions to accept additional user inputs while a run is already in progress, instead of forcing every new input to become a separate queued run.

This should support two behaviors exposed by the Agent SDK docs:
- Queue additional user messages while a response is streaming.
- Interrupt the current turn to apply a higher-priority follow-up input.

## Why This Is Needed
Current control-plane behavior is run-serialized at the run-manager layer:
- New `gateway.session.input` always enqueues a new run (`packages/control-plane/src/run-manager.ts`).
- `RunStarter` invokes blocking `session.sendUserPrompt(...)` per run (`packages/control-plane/src/run-starter.ts`).
- ASP backend executes via `runTurnNonInteractive(...)` and returns only when the turn is done (`packages/session-agent-spaces/src/asp-client-backend.ts`).

That model works for strict run queues, but it prevents Agent SDK in-flight input semantics from being used end-to-end.

## External Capability Evidence (Agent SDK)
The Agent SDK docs indicate in-flight input is supported when using streaming input:
- `query()` accepts an `AsyncIterable<SDKUserMessage>` prompt stream.
- `query().interrupt()` is available.
- Streaming input docs state additional messages can be queued and interruption is possible while a response is in progress.

Reference docs:
- https://docs.anthropic.com/en/docs/claude-code/sdk/sdk-typescript
- https://docs.anthropic.com/en/docs/claude-code/sdk/sdk-streaming
- https://docs.anthropic.com/en/docs/claude-code/sdk/sdk-message-types

## Existing Internal Precedent
Legacy session-agent-sdk backend already had this shape:
- One long-lived session per CP session.
- `sendPrompt(...)` into session-owned queue.
- Prompt queue types exported (`PromptQueue`, `SDKUserMessage`).

Reference:
- `packages/session-agent-sdk/dist/agent-sdk-session-backend.js`
- `packages/session-agent-sdk/dist/agent-session.d.ts`
- `packages/session-agent-sdk/dist/prompt-queue.d.ts`

## Requested Behavior
When a user submits input to a session with an active run:
1. Default behavior: send input in-flight to active session/turn context (Agent SDK stream), not a new run.
2. Support explicit interrupt behavior for urgent follow-up.
3. Preserve current queue behavior as fallback when backend does not support in-flight input.

## Proposed Control-Plane Changes

### 1) Protocol: Extend Session Input Semantics
Extend `gateway.session.input` payload with optional delivery policy:
- `deliveryMode?: 'auto' | 'queue_run' | 'in_flight_queue' | 'interrupt'`
- Default `auto`:
  - If backend/session supports in-flight input and run is active: use in-flight queue.
  - Else: enqueue new run (current behavior).

No breaking changes: existing clients can keep sending plain `content`.

### 2) Session Backend Capability Surface
Extend `SessionBackend` interface to optionally support in-flight input:
- `supportsInFlightInput?(projectId, sessionId): Promise<boolean> | boolean`
- `sendInFlightInput?(projectId, text, opts): Promise<void>`
- `interruptInFlight?(projectId, opts): Promise<void>`

Backends not implementing these methods continue with run-queue semantics.

### 3) Run Manager Routing Logic
In `onSessionInput` / enqueue path:
- If active run exists for session and delivery resolves to in-flight:
  - Route to backend `sendInFlightInput` / `interruptInFlight`.
  - Do **not** create a new run.
- Else keep existing `enqueue(...)` behavior.

### 4) Event Model Additions
Add session events to describe in-flight user input lifecycle:
- `user_input_received` (session-scoped)
- `user_input_queued_in_flight` (session-scoped)
- `user_input_applied_in_flight` (session-scoped)
- `user_input_interrupt_requested` (session-scoped)
- `user_input_interrupt_applied` (session-scoped)
- `user_input_rejected` (session-scoped, with reason)

These are session-runtime metadata events, not transcript events.

### 5) ASP / Agent-Spaces Backend Work
Implement in-flight input path in ASP-backed sessions:
- Keep an active per-session prompt stream writer while run is active.
- Map CP in-flight input calls to SDK `SDKUserMessage` streaming writes.
- Map interrupt requests to SDK interrupt primitive.
- Maintain continuation integrity and existing event mapping.

### 6) Gateway UI Behavior (Terminal/Text Viewer)
- Show in-flight pending/queued user inputs in status area.
- Keep transcript output unchanged unless assistant emits final text.
- On reconnect, replay should include the new session-runtime input events.

## Compatibility and Fallback
- Default behavior must remain safe for non-Agent-SDK-capable backends.
- `deliveryMode=auto` should degrade to `queue_run` when in-flight is unsupported.
- Existing clients and tests should pass unchanged.

## Risks
- Concurrency complexity around active run vs session lifecycle.
- Potential ordering ambiguities between run events and in-flight input events.
- Need strict session scoping to avoid cross-session input leakage.

## Implementation Plan
1. Add shared schema/types for delivery mode and new session events.
2. Add optional in-flight methods to `SessionBackend` interface.
3. Update control-plane input router + run manager routing logic.
4. Implement ASP backend in-flight plumbing.
5. Update gateway-terminal/text-viewer reducers to render new events.
6. Add e2e tests:
   - Submit second input while first turn is streaming (auto mode).
   - Interrupt active turn with urgent input.
   - Fallback to queued run on unsupported backend.

## Acceptance Criteria
- A second input during active run is accepted without creating a second run when backend supports in-flight input.
- Interrupt request can stop current generation and apply new input in same session.
- When unsupported, input is transparently queued as a new run.
- Event stream reflects in-flight input lifecycle with deterministic ordering and replay.
- No regression to existing queued-run semantics and permission workflows.
