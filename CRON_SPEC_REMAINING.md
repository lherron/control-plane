# CRON_SPEC Remaining Work

This document tracks what is still missing relative to `CRON_SPEC.md`, based on the current code state in this branch.

## Current Baseline (Already Landed)

- Shared cron/heartbeat/system-event types in `packages/shared/src/types.ts`
- SQLite migration + tables:
  - `cron_jobs`
  - `system_events`
  - `heartbeat_config`
- Repositories:
  - `CronJobsRepositoryDb`
  - `SystemEventsRepositoryDb`
  - `HeartbeatConfigRepositoryDb`
- Scheduler utilities:
  - duration/absolute/cron schedule parsing and next-run computation
  - heartbeat text token helpers
- Runtime cron loop:
  - due-job polling
  - lease acquisition
  - state updates
  - `systemEvent` enqueue
  - `agentTurn` enqueue
- Admin cron APIs:
  - list/get/create/patch/delete
  - force run endpoint

## Remaining Spec Features

## P0 - Required for Full Spec Parity

- [ ] Implement `HeartbeatService` runtime loop.
  - active interval scheduling
  - wake coalescing (`HeartbeatWake`)
  - busy retry behavior
- [ ] Implement heartbeat preflight gating:
  - active hours bypass semantics
  - `HEARTBEAT.md` empty-content gating
  - pending system-event bypass semantics
- [ ] Implement heartbeat execution pipeline:
  - claim/drain/release `system_events`
  - prompt selection (cron reminder prompt vs default heartbeat prompt)
  - output classification (`HEARTBEAT_OK`, `NO_REPLY`)
  - delivery decision and send path
- [ ] Enforce cron job shape constraints from spec:
  - `main` => `systemEvent`
  - `isolated` => `agentTurn`
  - announce delivery only for isolated jobs
- [ ] Implement `wakeMode` behavior (`now` vs `next-heartbeat`) in runtime, not just schema/storage.
- [ ] Implement job timeout + interrupt behavior for cron-run execution.
- [ ] Implement execution error backoff (consecutive error delay).
- [ ] Implement stuck-running cleanup for stale `running_at_ms`.
- [ ] Implement delivery execution for cron jobs:
  - `announce` target resolution and send
  - `webhook` POST with auth token support
- [ ] Add webhook safety controls:
  - protocol validation
  - optional host allowlist
  - private-IP policy guard
- [ ] Complete isolated cron run semantics:
  - fresh session per run
  - wait for completion
  - capture output
  - apply delivery mode
  - update `lastRunSessionId`/`lastRunId`

## P1 - Visibility, UX, and Admin Observability

- [ ] Populate `ControlPlaneSessionEvent.run` metadata in EventHub envelopes.
- [ ] Add gateway-side suppression for internal runs (`visibility='internal'`).
- [ ] Add RunManager/internal snapshot filtering (`includeInternal` option).
- [ ] Add heartbeat admin APIs:
  - `GET/PUT /admin/projects/:projectId/heartbeat`
  - `POST /admin/projects/:projectId/heartbeat/wake`
  - `POST /admin/projects/:projectId/heartbeat/runOnce`
- [ ] Add system-event debug APIs:
  - `GET /admin/projects/:projectId/sessions/:sessionId/system-events`
  - `DELETE /admin/projects/:projectId/sessions/:sessionId/system-events`

## P2 - Operations and Lifecycle

- [ ] Add cron isolated-session reaper/retention logic (keep latest per job, prune old).
- [ ] Wire operational env/config knobs from spec:
  - `CP_CRON_*`
  - `CP_HEARTBEAT_*`
  - `CP_WEBHOOK_*`
- [ ] Add startup/shutdown hooks for heartbeat/reaper lifecycle.

## Test Coverage Still Needed

## High Priority

- [ ] Cron runtime loop tests (schedules, one-shot behavior, retries/backoff, timeout).
- [ ] Heartbeat runtime tests (gating, claim/drain/release, suppression tokens, delivery outcomes).
- [ ] Gateway suppression tests for internal runs.
- [ ] End-to-end tests for cron main + heartbeat wake + delivery.

## Stability/Recovery

- [ ] Crash/restart recovery tests:
  - stuck run cleanup behavior
  - claimed event recovery/release
  - eventual single processing semantics

## Relevant Additions (Not Explicitly in Spec, Recommended)

- [ ] Misfire policy support (`catch-up`, `skip`, `coalesce`) for downtime recovery.
- [ ] Per-job and per-project concurrency/rate caps.
- [ ] Dead-letter queue for repeated failures + manual replay tooling.
- [ ] Cron job audit trail/version history (who changed what and when).
- [ ] Scoped auth/RBAC for cron/heartbeat endpoints.
- [ ] "Next N run times" preview endpoint for schedule validation.
- [ ] Metrics/alerts:
  - scheduler lag
  - job success/failure rates
  - heartbeat skip reasons
  - delivery failures
- [ ] Idempotency keys for webhook/announce side effects.
- [ ] Blackout windows/holiday calendars beyond simple active-hours.
- [ ] Secret indirection for webhook tokens (vault/env reference pattern).

## Suggested Next Session Start Order

1. Heartbeat service runtime + wake coalescing + preflight gating.
2. Claim/drain/release event flow + heartbeat run execution.
3. Delivery implementation (announce + webhook + safety policy).
4. Internal-run visibility plumbing (EventHub metadata + gateway suppression + snapshot filtering).
5. Timeout/backoff/stuck cleanup + retention/reaper.
6. Heartbeat/admin debug APIs + config/env knobs.
7. E2E + recovery test pass.

