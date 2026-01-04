# Batch Agent Runs (Detached + Resume) — Spec

Date: 2026-01-02
Status: Draft
Owner: Control Plane

## Summary

Introduce a generic Control Plane HTTP API to run **detached/batch agent runs** (no live gateway)
using **Agent SDK**, with per-run **new SDK sessions** and the ability to **resume** the same CP
session later **only after the previous run completes**. The API returns a CP session id immediately
so webwrkq can store it and later resolve the SDK session id. CP remains a conduit; webwrkq is
responsible for writing wrkq fields.

Key additions:
- `POST /admin/runs` for generic batch/detached runs
- A **session-scoped agent-sdk backend** that keys sessions by CP session id
- CP session ↔ SDK session id mapping on SessionRepository
- Resume support in `POST /admin/runs` for completed runs
- Recommendation for completion notification (polling initially; SSE/webhook optional)

---

## Goals

1. **New SDK session per batch run**: First triage turn uses a fresh Agent SDK session, not the
   per-project long-lived session.
2. **Resume with same SDK session**: Subsequent `POST /admin/runs` can continue the same CP
   session **only if the prior run is completed** (no concurrent runs on a session).
3. **Generic API**: No wrkq-specific endpoint or logic in CP.
4. **CP returns session id immediately**: webwrkq stores CP session id; later fetches SDK session id
   from CP and writes to wrkq field.
5. **Permissions bypassed** for detached runs.

## Non-goals

- CP does not write wrkq fields or comments.
- CP does not guarantee SDK session resume across process restarts.
- Building an interactive UI for batch runs is out of scope.

---

## Concepts & Terminology

- **Detached/Batch run**: A run that executes without a connected gateway and does not require
  interactive permission gating.
- **CP Session**: Canonical session record stored in `SessionRepository` (CP session id).
- **SDK Session**: The session id emitted by the Agent SDK (`sdkSessionId`), used by Claude Code
  terminal resume.

---

## API: POST /admin/runs (new)

### Request (JSON)

```json
{
  "projectId": "rex-control-plane",
  "prompt": "...",
  "mode": "detached",
  "session": {
    "policy": "new" | "resume",
    "sessionId": "S-...",
    "backendKind": "agent-sdk-session"
  },
  "maxTurns": 1,
  "metadata": {
    "origin": "batch",
    "purpose": "triage",
    "correlationId": "wrkq:T-12345"
  },
  "attachments": []
}
```

### Response (immediate)

```json
{
  "runId": "R-...",
  "sessionId": "S-...",
  "status": "queued"
}
```

### Behavior Rules

**mode**
- `detached` runs do not require a gateway connection.
- `detached` bypasses permission gating.

**session.policy = "new"**
- CP creates a new `SessionRepository` record immediately.
- `backendKind` defaults to `agent-sdk-session` for batch runs if omitted.
- CP creates a fresh Agent SDK query and runs the prompt.

**session.policy = "resume"**
- `sessionId` is required.
- CP **must verify** the most recent run for that session is **completed** (not queued/running/awaiting_permission).
- If the session’s Agent SDK backend instance is still alive, reuse it (no new SDK query).
- If the instance is not alive, return `409` (cannot resume) **unless** a supported SDK-resume mode
  exists (future extension).

### Error Cases
- `400`: Missing required fields, invalid policy.
- `404`: projectId or sessionId not found.
- `409`: resume requested but last run not completed, or session backend is not resumable.

---

## Backend Changes

### 1) New SessionBackendKind: `agent-sdk-session`

Add a new backend kind that is **session-scoped** instead of project-scoped.

**Rationale**
- Guarantees a new Agent SDK query per CP session.
- Avoids reuse of the per-project long-lived AgentSession.

**Key properties**
- Internal map keyed by **CP sessionId**, not `projectId`.
- On `ensureStarted(project, sessionRecord)`, create a new `AgentSession` if one does not exist
  for the given `sessionId`.
- On `sendUserPrompt(projectId, text, { sessionId })`, route to the session-scoped AgentSession.

**Resume**
- If `sessionId` is provided and the session already exists, reuse it.
- If no existing session exists for that `sessionId`, return a 409 for resume (unless a future
  SDK-resume capability is added).

### 2) Capture SDK Session ID in SessionRepository

When the SDK emits `system/init`, update the CP Session record:

- `SessionRecord.backend.sessionId = sdkSessionId`

This ensures `GET /admin/sessions/:sessionId` returns the SDK session id for webwrkq to store.

---

## RunManager Changes

### Detached execution
- Allow `detached` runs to start without `gatewayId` connectivity checks.
- If UI is required by existing code, use a synthetic internal UI handle (e.g. `gatewayId: "internal"`).

### Resume constraint enforcement
- On `session.policy = "resume"`, check run history for that session.
- Reject if the last run is not `completed`.

### Completion handling
- No websocket subscribers required. Run completion is still persisted via RunHistory.
- On completion, prefer updating SessionRepository with SDK session id if it hasn’t been set yet.

---

## Permission Handling

Detached runs bypass permissions entirely. Tool calls are auto‑allowed (no blocking UI).

---

## Notification / Completion Strategy (Recommendation)

**Recommended (near-term): polling**
- webwrkq calls `POST /admin/runs` and receives `{ runId, sessionId }` immediately.
- Poll `GET /admin/runs/:runId` with exponential backoff until `status=completed`.
- Then fetch `GET /admin/sessions/:sessionId` to read `backend.sessionId` (SDK session id).

**Optional (mid-term): SSE or webhook**
- SSE: `GET /admin/runs/:runId/events/stream` for run lifecycle events (lightweight, reuses EventHub).
- Webhook: allow `callbackUrl` in `POST /admin/runs`; CP POSTs completion payload.

Given current CP surfaces, **polling is the safest initial implementation**; SSE/webhook can be
added later without changing the core run/session model.

---

## End-to-End Flows

### A) New detached batch run
1. webwrkq → `POST /admin/runs` with `mode: detached`, `session.policy: new`.
2. CP creates CP Session record immediately; returns `{ runId, sessionId }`.
3. CP starts new Agent SDK session and processes the prompt.
4. Run completes; output is stored in run history and returned via GET `/admin/runs/:runId`.
5. CP stores `backend.sessionId` (SDK session id) on the Session record.
6. webwrkq fetches SDK session id via `GET /admin/sessions/:sessionId` and writes wrkq field.

### B) Resume run (single-turn) on existing session
1. webwrkq → `POST /admin/runs` with `session.policy: resume` + `sessionId`.
2. CP validates last run for session is completed.
3. CP reuses the existing in-memory Agent SDK session (no new query) and executes one turn.
4. Run completes; output available via `GET /admin/runs/:runId`.

---

## Open Questions / Follow-ups

- **Session lifetime / eviction**: define a TTL for session-scoped Agent SDK sessions (e.g., 24h),
  or require explicit cleanup endpoint.
- **SDK resume across CP restarts**: if not supported, return 409 and instruct user to resume in
  Claude Code terminal app using stored SDK session id.
- **Run metadata**: formalize a `metadata` shape in shared types (optional).

---

## Minimal Code Touchpoints (for implementation planning)

- `packages/shared/src/types.ts`
  - Add `SessionBackendKind = 'agent-sdk-session'`.
  - (Optional) add run `mode` / `origin` fields.

- `packages/control-plane/src/index.ts`
  - Register new backend factory for `agent-sdk-session`.

- `packages/session-agent-sdk/src/agent-sdk-backend.ts`
  - Add session-scoped backend variant or new file `agent-sdk-session-backend.ts`.

- `packages/control-plane/src/run-manager.ts`
  - Allow detached runs without gateway.
  - Add resume enforcement (last run completed).

- `packages/control-plane/src/admin-router.ts`
  - Add `POST /admin/runs` endpoint.
  - Add request validation schema.

- `packages/control-plane/src/session-repository.ts`
  - Update backend.sessionId on SDK init.

