# Batch Agent Runs — Implementation & Test Plan

Date: 2026-01-02
Status: Draft

## Implementation Plan

1) **Shared types / schemas**
- Add `agent-sdk-session` to `SessionBackendKind`.
- Extend `SessionBackendRef` with optional `config` object to store per-session backend settings (e.g., maxTurns).
- Update admin UI types that mirror backend kinds (if needed).

2) **SessionBackendRouter routing**
- Update router to route by `sessionId`’s backendKind when present (via SessionRepository lookup).
- Add `getBackendForKind(kind)` helper for API usage.

3) **Agent SDK session-scoped backend**
- Add `AgentSDKSessionBackend` in `packages/session-agent-sdk`:
  - Key AgentSession instances by **CP sessionId**.
  - Require sessionId on `ensureStarted` / `sendUserPrompt`.
  - `hasSession(sessionId)` helper.
- Update `AgentSession` to accept optional `onSdkSessionId` callback.
- Wire callback to update `SessionRepository.backend.sessionId`.

4) **Admin API: POST /admin/runs**
- Add request schema + validation.
- Support `mode: detached`, `session.policy: new | resume`, `backendKind` override.
- Allow per-run `model` override (haiku|sonnet|opus|opus-4-5) to avoid OAuth plan mismatches.
- Create CP Session record immediately when policy=new.
- Enqueue run via RunManager with `metadata.sessionId` + `metadata.mode=detached`.
- Enforce resume rule: last run must be `completed`; backend must have live session.

5) **RunManager detached flow**
- Allow detached runs to start without a gateway.
- Use `metadata.mode=detached` to bypass gateway connectivity check.

6) **Session ↔ SDK session id mapping**
- Update SessionRepository on SDK init (via callback).
- Ensure `GET /admin/sessions/:sessionId` exposes `backend.sessionId`.

## Test Plan

### Automated tests (Node test runner)
- Run `npm test` after build.
- Ensure existing integration tests still pass.

### Integrated (real) tests
1) Start CP with `agent-sdk-session` backend:
   - `CP_SESSION_BACKEND=agent-sdk` (default remains) but use new POST /admin/runs to request `agent-sdk-session`.
   - Provide valid Anthropic API key in env.
2) POST `/admin/runs` with `mode=detached`, `session.policy=new`.
   - Expect 200 with `{ runId, sessionId }`.
3) Poll `GET /admin/runs/:runId` until `status=completed`.
   - Verify `response.content` present.
4) Fetch `GET /admin/sessions/:sessionId`.
   - Verify `backend.sessionId` is populated.
5) Resume run:
   - POST `/admin/runs` with `session.policy=resume`, same `sessionId`.
   - Expect 200 with new `runId`.

### Manual verification (performed)
- Detached agent-sdk-session run completed with `model=opus-4-5` and populated `backend.sessionId`.

Note: If live Agent SDK is not available, document failure and retry with configured credentials.
