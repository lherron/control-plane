# CRON Status (2026-02-20)

## TL;DR
- Core cron + heartbeat implementation from `CRON_SPEC.md` and `CRON_SPEC_REMAINING.md` is in place.
- Most validation is green (lint/typecheck/unit + runbook execution), including manual viewer-suppression evidence.
- One deploy gate is still open: full integration counts from `tests/integration/*.test.js` in a non-skipped environment.

## What Is Implemented
- Cron jobs: create/list/get/update/delete, force-run, schedule parsing (`every` + `at`), per-job state tracking.
- Heartbeat config + execution APIs, run-once trigger, wake interactions.
- Delivery modes: `announce` and `webhook` with webhook safety checks.
- System-event debug endpoints:
  - `GET /admin/projects/:projectId/sessions/:sessionId/system-events`
  - `DELETE /admin/projects/:projectId/sessions/:sessionId/system-events`
- Internal run visibility pipeline:
  - Internal metadata propagation.
  - Replay filtering in EventHub.
  - Suppression in gateway-discord, gateway-terminal, and text-viewer.
- Isolated session retention/reaper behavior and scheduler runtime handling.
- New/updated tests for cron/heartbeat runtime and metadata behavior.

## Validation Completed
- `bun run lint` -> pass.
- `bun run typecheck` -> pass.
- `bun test packages/control-plane/dist/tests/*.test.js` -> `227 pass / 0 fail`.
- `bun test packages/gateway-discord/src/tests/session-events-manager.test.ts` -> `1 pass / 0 fail`.
- Runbook execution (`docs/reference/CRON_HEARTBEAT_E2E_RUNBOOK.md`):
  - Tests 1-4: executed and validated.
  - Test 5 (manual viewer suppression): executed with runtime evidence.

### Manual Test 5 Evidence
- Viewer log: `/tmp/text-viewer-e2e-manual3.log`
- Isolated cron job: `4bbe6cd7-547c-47da-ae87-a80e999681e2`
- Internal runId: `9c621783-9e42-4bc0-b5a6-b11a12a2b66e`
- Result:
  - Job state `lastStatus=ok`
  - Internal runId not present in viewer log (`ISO_RUN_ID_PRESENT_IN_VIEWER_LOG=no`)

## Known Caveats / Environment Notes
- Localhost webhook delivery (`127.0.0.1`) is blocked by design unless `CP_WEBHOOK_ALLOW_PRIVATE_IP=true`.
- Root `bun run test` may skip integration in this environment when `bun:sqlite` load check fails.
- Direct local integration attempt in this session failed with environment/tooling issues:
  - `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`
  - `ERR_MODULE_NOT_FOUND` for some workspace package imports
  - CP health timeouts in several integration files
  - Observed summary from local direct run: `pass 7 / fail 35 / cancelled 62 / skipped 8`

## Coordination Status (Smokey)
- Completed coordination and runbook sync happened earlier; smokey reported cron/heartbeat checks as green.
- Remaining request to smokey: provide explicit full integration pass/fail/skip counts for `tests/integration/*.test.js` in their environment.
- Latest coordination IDs:
  - Requests sent: `226`, `228`, `229`, `239`, `240`, `241`, `242`
  - Escalation via helix: `243` -> relay sent `244`, confirmed `245`
- As of this handoff, no response yet to the full-integration-count request.

## Current Runtime State (at handoff)
- `just status` showed:
  - CP: **not responding**
  - Admin UI: up at `http://localhost:18430`
- `agentchat pending --all --json` summary:
  - `total=1647`, `failed=1647`
  - all from stale `control-plane-session` transport entries (`Unknown transport: control-plane-session`)

## Next Session Checklist
1. Start CP and verify health:
   - `just start-cp`
   - `curl -s http://127.0.0.1:18420/health | jq .`
2. Re-request smokey integration counts (or run integration in a known-good environment).
3. Decide deploy readiness:
   - If full integration gate is green, proceed.
   - If still blocked by environment issues, either fix env first or explicitly accept risk.
4. Optional hygiene:
   - Clean stale agentchat registrations/deliveries using `agentchat prune`/channel cleanup workflow.
