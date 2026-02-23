# Control-Plane Run/Input Hardening and API Surface Proposal

**Status:** Proposed  
**Date:** 2026-02-22  
**Audience:** Control-plane maintainers, gateway clients (terminal/discord/animata/admin-ui)

## 1) Why This Exists

The current CP turn path works, but it leaks internal queueing races to clients.

Observed production symptom:

- Client submits follow-up input while a run is ending.
- CP attempts in-flight delivery, backend rejects with `No active in-flight run for cpSessionId ...`.
- CP then correctly falls back to enqueuing a normal run.
- User turn succeeds, but client UI sees `user_input_rejected` and renders a red error.

This means CP is **functionally resilient** but **contractually brittle**: clients must interpret internals to know whether input truly failed.

## 2) Problem Statement

Current client-facing surface couples clients to execution internals:

1. Clients reason about `deliveryMode`, active-run state, and backend-specific in-flight behavior.
2. Run events are overloaded to communicate both run lifecycle and input lifecycle.
3. A transient reroute condition (`in-flight miss, fallback queued`) is reported with failure semantics (`user_input_rejected`).
4. CP’s active-run pointer and backend in-flight state can diverge briefly during completion.

## 3) Goals

1. Make client contract stable: “Was my input accepted, where was it routed, and did it complete?”
2. Hide run-queue and in-flight routing internals behind CP.
3. Keep existing clients working while introducing a better surface.
4. Make session/run/input state transitions deterministic and race-tolerant.
5. Standardize reason codes so clients do not parse free-form error strings.

## 4) Non-Goals

1. Removing run-level events; they remain for observability and tooling.
2. Immediate removal of `gateway.session.input` or `deliveryMode`.
3. Rewriting backend implementations before introducing compatibility shims.

## 5) Canonical Model (New Shared Vocabulary)

### 5.1 Core Nouns

1. **Session**
- Conversation continuity boundary.
- Owns input ordering.

2. **Run**
- Execution unit that produces assistant/tool events.
- May process one or multiple user inputs (in-flight continuation).

3. **Input Attempt**
- One user submission intent (what the user sent now).
- Identified by `inputId`.
- Must reach terminal state exactly once.

4. **Routing Decision**
- CP decision for an input attempt:
  - `in_flight`
  - `queued_run`
  - `rejected_terminal`

5. **Input Lifecycle Event**
- Input-scoped event stream keyed by `inputId`.
- Independent from run event stream.

### 5.2 Invariants

1. Every accepted input attempt has exactly one terminal outcome.
2. Input attempts are ordered per session.
3. Client success/failure is derived from input lifecycle, not run internals.
4. Run lifecycle may outlive or diverge from input routing details, but never invalidates invariant #1.
5. CP never emits terminal failure for an input that was rerouted and accepted.

## 6) API Surface: Proposed Evolution

## 6.1 Keep Existing Entry Point (Compatibility)

Continue supporting:

- `gateway.session.input` (current)

Behavior change:

- `deliveryMode` becomes a **routing hint**, not a hard contract.

## 6.2 Add Input Identity

Accept optional `inputId` from clients; if omitted CP generates one.

```json
{
  "projectId": "...",
  "sessionId": "...",
  "content": "...",
  "inputId": "in_01H...",
  "deliveryMode": "auto"
}
```

## 6.3 Add Immediate Ack Envelope

New envelope:

- `cp.session.input.accepted`

```json
{
  "type": "cp.session.input.accepted",
  "payload": {
    "projectId": "...",
    "sessionId": "...",
    "inputId": "in_01H...",
    "accepted": true,
    "initialHandling": "in_flight|queued_run",
    "runId": "optional"
  }
}
```

If terminally rejected before acceptance:

```json
{
  "type": "cp.session.input.accepted",
  "payload": {
    "projectId": "...",
    "sessionId": "...",
    "inputId": "in_01H...",
    "accepted": false,
    "reasonCode": "invalid_session|auth_failed|rate_limited|invalid_payload"
  }
}
```

## 6.4 Add Input Lifecycle Events (Session Stream)

New `cp.session.event` event types:

1. `input_received`
2. `input_routed`
3. `input_applied`
4. `input_terminal`

All include:

- `inputId`, `sessionId`, `projectId`, `reasonCode?`, `runId?`

`input_terminal` outcome:

- `status: "accepted" | "rejected_terminal"`

Notes:

- `accepted` here means CP successfully applied input either in-flight or via queued run.
- True terminal rejection means no run path accepted the input.

## 6.5 Standard Reason Codes

Replace string parsing with stable codes.

Routing-level (non-fatal if rerouted):

- `in_flight_missing`
- `in_flight_mismatch`
- `in_flight_already_completed`
- `in_flight_not_supported`
- `interrupt_failed`

Terminal:

- `invalid_payload`
- `invalid_session`
- `auth_failed`
- `rate_limited`
- `backend_unavailable`
- `internal_error`

## 6.6 Existing Event Compatibility

Keep existing events for older clients:

- `user_input_received`
- `user_input_queued_in_flight`
- `user_input_applied_in_flight`
- `user_input_rejected`

Compatibility rule:

- `user_input_rejected` should only be emitted for terminal rejection.
- reroute scenarios use new lifecycle events + reason code and should not map to terminal failure semantics.

## 7) Internal Hardening Plan

## 7.1 Session Input Coordinator (Single Writer)

Introduce per-session coordinator in CP:

- serializes routing decisions for input attempts
- enforces invariant: exactly one terminal state per inputId
- centralizes fallback policy

## 7.2 Explicit Session Routing State

Track per session:

1. `activeRunId` (run-manager view)
2. `backendInFlightRunId` (backend truth)
3. `runPhase` (`running|finalizing|idle`)

Routing policy:

1. Prefer in-flight only when `runPhase=running` and backend confirms same run.
2. If mismatch/miss, classify with reason code and reroute to queued run.
3. Never emit terminal rejection if reroute succeeded.

## 7.3 Finalization Race Closure

Current race window: run marked active in CP while backend in-flight context is already gone.

Hardening options (recommend both):

1. Add backend query primitive:
- `sessionBackend.getInFlightRun(projectId, sessionId): { runId } | null`

2. Add CP run phase:
- transition `running -> finalizing -> terminal`
- in `finalizing`, skip in-flight route and enqueue new run directly.

## 7.4 Idempotency

Store input attempts by `(sessionId, inputId)`.

- Duplicate submission returns current input lifecycle state.
- Prevents duplicate runs on reconnect/retry.

## 7.5 Event Ordering Guarantees

For each inputId:

1. `input_received`
2. `input_routed`
3. `input_applied` (optional if terminal rejection)
4. `input_terminal`

Guarantee monotonic seq ordering per session stream.

## 8) Data Model Additions

Recommended new table: `input_attempts`

- `input_id TEXT PRIMARY KEY`
- `project_id TEXT NOT NULL`
- `session_id TEXT NOT NULL`
- `run_id TEXT NULL`
- `status TEXT NOT NULL` (`received|routed|applied|accepted|rejected_terminal`)
- `routing TEXT NULL` (`in_flight|queued_run`)
- `reason_code TEXT NULL`
- `reason_detail TEXT NULL`
- `content_preview TEXT NULL`
- `created_at INTEGER NOT NULL`
- `updated_at INTEGER NOT NULL`

Indexes:

- `(project_id, session_id, created_at)`
- `(session_id, input_id)`
- `(status, updated_at)`

## 9) Rollout Plan

## Phase 0: Instrumentation Only

1. Add structured reason codes internally.
2. Add logs/metrics for reroute scenarios.
3. No client-visible behavior change.

## Phase 1: New Input Lifecycle Events + Ack

1. Emit `cp.session.input.accepted`.
2. Emit `input_*` lifecycle events.
3. Keep old events unchanged.

## Phase 2: Compatibility Semantics Fix

1. Stop emitting `user_input_rejected` for reroute cases.
2. Emit it only for terminal rejection.
3. Update CP docs and schemas.

## Phase 3: Client Migration

1. Migrate gateway-terminal, gateway-discord, animata to input lifecycle contract.
2. Render run events as secondary detail, not submission success source.

## Phase 4: De-emphasize Queueing Hints

1. Document `deliveryMode` as advisory.
2. Optionally add `routingPreference` naming in v2 payload.

## 10) Testing Strategy

## 10.1 Unit Tests

1. Reason-code mapping (`in_flight_missing`, `in_flight_mismatch`, etc.).
2. Input coordinator invariant checks.
3. Duplicate `inputId` idempotency.

## 10.2 Concurrency/Race Tests

1. Backend completes while new input arrives in same tick.
2. CP active run stale but backend has no in-flight run.
3. Interrupt succeeds but queue submission fails.
4. Interrupt fails, queued fallback succeeds.

## 10.3 End-to-End Tests

1. Client receives non-error terminal status when reroute occurs.
2. Exactly one accepted terminal outcome per inputId.
3. Legacy clients still function with old events.

## 11) Observability

Add counters/histograms:

1. `cp_input_attempts_total{routing,status}`
2. `cp_input_reroutes_total{reason_code}`
3. `cp_input_terminal_rejections_total{reason_code}`
4. `cp_input_time_to_terminal_ms`

Add structured logs with keys:

- `projectId`, `sessionId`, `inputId`, `runId`, `routing`, `reasonCode`, `outcome`

## 12) Backward Compatibility Contract

1. Existing clients can continue using `gateway.session.input` unchanged.
2. Existing run events continue to flow.
3. Semantics improve over time: reroutes no longer appear as terminal failures.
4. New clients should rely on input lifecycle + ack for user-facing status.

## 13) Open Questions

1. Should `inputId` be mandatory after Phase 2 or remain optional forever?
2. Should `input_attempts` be persisted indefinitely or TTL-pruned?
3. Do we expose an admin endpoint `/admin/sessions/:sessionId/inputs` for audit/debug?
4. Should `deliveryMode` be renamed (`routingPreference`) in a protocol v2?

## 14) Acceptance Criteria

This proposal is complete when:

1. CP can reroute transient in-flight misses without emitting terminal rejection semantics.
2. Clients can determine submission success from input lifecycle alone.
3. One input attempt maps to one terminal outcome, even under race conditions.
4. Existing clients remain operational during migration.

## 15) Exact Type/Schema Additions (Implementation Contract)

This section is normative for implementation.

## 15.1 Shared TS Types (`packages/shared/src/events.ts`)

Add:

```ts
export type InputRouting = 'in_flight' | 'queued_run';

export type InputReasonCode =
	| 'in_flight_missing'
	| 'in_flight_mismatch'
	| 'in_flight_already_completed'
	| 'in_flight_not_supported'
	| 'interrupt_failed'
	| 'invalid_payload'
	| 'invalid_session'
	| 'auth_failed'
	| 'rate_limited'
	| 'backend_unavailable'
	| 'internal_error';

export interface InputReceivedEvent {
	type: 'input_received';
	inputId: string;
	deliveryMode: UserInputDeliveryMode;
	inputPreview: string;
	receivedAt: number;
}

export interface InputRoutedEvent {
	type: 'input_routed';
	inputId: string;
	routing: InputRouting;
	runId?: RunId;
	reasonCode?: InputReasonCode;
	routedAt: number;
}

export interface InputAppliedEvent {
	type: 'input_applied';
	inputId: string;
	routing: InputRouting;
	runId?: RunId;
	appliedAt: number;
}

export interface InputTerminalEvent {
	type: 'input_terminal';
	inputId: string;
	status: 'accepted' | 'rejected_terminal';
	runId?: RunId;
	routing?: InputRouting;
	reasonCode?: InputReasonCode;
	reason?: string;
	terminalAt: number;
}

export type InputLifecycleEvent =
	| InputReceivedEvent
	| InputRoutedEvent
	| InputAppliedEvent
	| InputTerminalEvent;

export interface ControlPlaneSessionInputAccepted {
	projectId: ProjectId;
	sessionId?: SessionId;
	inputId: string;
	accepted: boolean;
	initialHandling?: InputRouting;
	runId?: RunId;
	reasonCode?: InputReasonCode;
	reason?: string;
}
```

Wire into unions:

1. Include `InputLifecycleEvent` in `SessionRuntimeEvent` union.
2. Update `isSessionRuntimeEvent(...)` to include:
- `input_received`
- `input_routed`
- `input_applied`
- `input_terminal`

## 15.2 Shared Zod Schemas (`packages/shared/src/schemas/session-events.ts`)

Add:

```ts
export const InputRoutingSchema = z.enum(['in_flight', 'queued_run']);

export const InputReasonCodeSchema = z.enum([
	'in_flight_missing',
	'in_flight_mismatch',
	'in_flight_already_completed',
	'in_flight_not_supported',
	'interrupt_failed',
	'invalid_payload',
	'invalid_session',
	'auth_failed',
	'rate_limited',
	'backend_unavailable',
	'internal_error',
]);

export const InputReceivedEventSchema = z.object({
	type: z.literal('input_received'),
	inputId: z.string(),
	deliveryMode: UserInputDeliveryModeSchema,
	inputPreview: z.string(),
	receivedAt: z.number(),
});

export const InputRoutedEventSchema = z.object({
	type: z.literal('input_routed'),
	inputId: z.string(),
	routing: InputRoutingSchema,
	runId: z.string().optional(),
	reasonCode: InputReasonCodeSchema.optional(),
	routedAt: z.number(),
});

export const InputAppliedEventSchema = z.object({
	type: z.literal('input_applied'),
	inputId: z.string(),
	routing: InputRoutingSchema,
	runId: z.string().optional(),
	appliedAt: z.number(),
});

export const InputTerminalEventSchema = z.object({
	type: z.literal('input_terminal'),
	inputId: z.string(),
	status: z.enum(['accepted', 'rejected_terminal']),
	runId: z.string().optional(),
	routing: InputRoutingSchema.optional(),
	reasonCode: InputReasonCodeSchema.optional(),
	reason: z.string().optional(),
	terminalAt: z.number(),
});
```

Update unions:

1. Add all `Input*EventSchema` entries to `SessionRuntimeEventSchema`.
2. `RexSessionEventSchema` automatically inherits via `SessionRuntimeEventSchema`.

Add ack payload schema:

```ts
export const ControlPlaneSessionInputAcceptedSchema = z
	.union([
		z.object({
			projectId: z.string(),
			sessionId: z.string().optional(),
			inputId: z.string(),
			accepted: z.literal(true),
			initialHandling: InputRoutingSchema,
			runId: z.string().optional(),
		}),
		z.object({
			projectId: z.string(),
			sessionId: z.string().optional(),
			inputId: z.string(),
			accepted: z.literal(false),
			reasonCode: InputReasonCodeSchema,
			reason: z.string().optional(),
		}),
	])
	.describe('cp.session.input.accepted payload');
```

## 15.3 Session Input Schema (`packages/shared/src/schemas/session-events.ts`)

Extend `GatewaySessionInputSchema`:

```ts
inputId: z.string().optional(),
```

Extend `GatewaySessionSubscribeSchema`:

```ts
clientFeatures: z
	.object({
		inputLifecycleV1: z.boolean().optional(),
	})
	.optional(),
```

## 15.4 WS Hello Feature Schema (`packages/shared/src/schemas/ws.ts`)

Extend `ControlPlaneHelloSchema.features`:

```ts
features: z.object({
	hooksHttp: z.boolean(),
	inputLifecycleV1: z.boolean().optional(),
}),
```

And mirror in TS type (`packages/shared/src/types.ts`):

```ts
export interface ControlPlaneHello {
	serverId: string;
	protocolVersion: 2;
	features: { hooksHttp: boolean; inputLifecycleV1?: boolean };
}
```

## 16) Concrete File-Touch Map by Phase

## Phase 0 (Instrumentation + reason codes, no new client contract)

1. `packages/control-plane/src/index.ts`
2. `packages/control-plane/src/session-backend-router.ts`
3. `packages/session-agent-spaces/src/asp-client-backend.ts`
4. `packages/control-plane/src/tests/asp-client-backend.test.ts`
5. `packages/control-plane/src/tests/session-backend-router.test.ts`

## Phase 1 (inputId + ack + input lifecycle events)

1. `packages/shared/src/events.ts`
2. `packages/shared/src/schemas/session-events.ts`
3. `packages/shared/src/schemas/ws.ts`
4. `packages/shared/src/types.ts`
5. `packages/control-plane/src/gateway-server.ts`
6. `packages/control-plane/src/event-hub.ts`
7. `packages/control-plane/src/index.ts`
8. `packages/control-plane/src/repository-interfaces.ts`
9. `packages/control-plane/src/db/repositories/input-attempts-repository.ts` (new)
10. `packages/control-plane/src/db/migrations/035-input-attempts.ts` (new)
11. `packages/control-plane/src/db/migrations/index.ts`
12. `packages/control-plane/src/tests/event-hub-run-meta.test.ts` (extend for new events)
13. `packages/control-plane/src/tests/*session-input*` (new integration-focused tests)

## Phase 2 (compat semantics switch)

1. `packages/control-plane/src/index.ts`
2. `packages/control-plane/src/tests/*session-input*`
3. `packages/shared/src/events.ts` (doc comments + semantics)
4. `packages/shared/src/schemas/session-events.ts` (if `user_input_rejected` constraints tighten)

## Phase 3 (gateway/client adoption)

1. `packages/gateway-terminal/src/hooks/useSessionEventsConnection.ts`
2. `packages/gateway-discord/src/session-events-manager.ts`
3. `../animata/packages/animata-facilitator/src/control-plane.ts`
4. `../animata/packages/animata-cli/src/facilitator-run-tracker.ts`

## 17) Migration Plan (Exact)

Use next migration version:

- `035-input-attempts.ts`

### 17.1 SQL Shape

```sql
CREATE TABLE IF NOT EXISTS input_attempts (
	input_id TEXT PRIMARY KEY,
	project_id TEXT NOT NULL,
	session_id TEXT NOT NULL,
	run_id TEXT,
	delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('auto','queue_run','in_flight_queue','interrupt')),
	routing TEXT CHECK (routing IN ('in_flight','queued_run')),
	status TEXT NOT NULL CHECK (status IN ('received','routed','applied','accepted','rejected_terminal')),
	reason_code TEXT,
	reason_detail TEXT,
	content_preview TEXT,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS input_attempts_scope_created
	ON input_attempts(project_id, session_id, created_at);

CREATE INDEX IF NOT EXISTS input_attempts_session_input
	ON input_attempts(session_id, input_id);

CREATE INDEX IF NOT EXISTS input_attempts_status_updated
	ON input_attempts(status, updated_at);

CREATE INDEX IF NOT EXISTS input_attempts_run
	ON input_attempts(run_id)
	WHERE run_id IS NOT NULL;
```

### 17.2 Repository Contract (new)

Add interface in `packages/control-plane/src/repository-interfaces.ts`:

```ts
export interface InputAttemptRecord {
	inputId: string;
	projectId: ProjectId;
	sessionId: SessionId;
	runId?: RunId;
	deliveryMode: UserInputDeliveryMode;
	routing?: 'in_flight' | 'queued_run';
	status: 'received' | 'routed' | 'applied' | 'accepted' | 'rejected_terminal';
	reasonCode?: string;
	reasonDetail?: string;
	contentPreview?: string;
	createdAt: number;
	updatedAt: number;
}
```

Required repo methods:

1. `upsertReceived(...)`
2. `transition(...)` (monotonic status transitions only)
3. `getByInputId(...)`
4. `listBySession(...)`

## 18) Feature Flag + Capability Handshake (Exact)

## 18.1 Server Feature Flag

1. Name: `CP_INPUT_LIFECYCLE_V1`
2. Default: `0` (disabled)
3. Enabled when value is `1`

## 18.2 Hello Feature Advertisement

When enabled, CP sends:

```json
{
  "type": "cp.hello",
  "payload": {
    "serverId": "...",
    "protocolVersion": 2,
    "features": {
      "hooksHttp": true,
      "inputLifecycleV1": true
    }
  }
}
```

## 18.3 Client Opt-In

Extend `GatewaySessionSubscribe` with:

```ts
clientFeatures?: {
	inputLifecycleV1?: boolean;
};
```

Routing/emit rule:

1. New ack/event surface is emitted only when:
- server flag enabled
- subscription has `clientFeatures.inputLifecycleV1 === true`

2. Legacy events are always emitted until Phase 3 is complete.

## 19) First PR Slice (Execution-Ready)

Title: `feat(cp): add input lifecycle scaffolding (phase 0/1a)`
Scope:

1. Add `inputId` to `GatewaySessionInput` (types + zod).
2. Add `ControlPlaneSessionInputAccepted` type/schema.
3. Add new input lifecycle event types/schemas and include in unions.
4. Add `CP_INPUT_LIFECYCLE_V1` flag wiring + `cp.hello.features.inputLifecycleV1`.
5. Add migration `035-input-attempts.ts` + repo skeleton (create/read/update).
6. In `index.ts`, emit:
- `input_received`
- `input_routed`
- `input_terminal`
  in addition to existing events (no semantic behavior change yet).
7. Persist attempts in `input_attempts` with monotonic state transitions.

Out of scope for first PR:

1. Removing/changing `user_input_rejected` semantics.
2. Full per-session input coordinator.
3. Client-side migration.

### 19.1 Test Files for First PR

1. `packages/shared/src/schemas/session-events.test.ts` (new/extend)
2. `packages/shared/src/schemas/ws.test.ts` (new/extend)
3. `packages/control-plane/src/tests/session-input-lifecycle.test.ts` (new)
4. `packages/control-plane/src/tests/event-hub-run-meta.test.ts` (extend)
5. `packages/control-plane/src/tests/gateway-server.test.ts` (new/extend for `cp.hello.features`)
6. `packages/control-plane/src/tests/db-input-attempts-repository.test.ts` (new)

### 19.2 Pass Criteria for First PR

1. New schemas parse and round-trip for all added payloads.
2. `cp.hello` includes `inputLifecycleV1` only when feature flag is enabled.
3. Input attempts are persisted and transition monotonically.
4. Existing event consumers continue to parse session events without behavior regression.
5. Existing integration tests remain green; new lifecycle tests pass.
