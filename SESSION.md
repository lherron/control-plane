# Session Status: Control Plane Simplification Refactor

**Date:** 2026-02-12
**Branch:** main (uncommitted)
**Scope:** 79 files changed, +546 -6309 lines

## What Was Done

Major simplification of the control-plane architecture, executed as a 12-phase plan across 3 meta-phases (INTRODUCE → MIGRATE → REMOVE). Work was split between two agents: wise-fox (phases 1-5) and jade-raven (phases 6-12, via ghostchat).

### All 12 Phases Complete

| Phase | Description | Status |
|-------|-------------|--------|
| 1 | Types & Schemas — add new fields alongside old | Done |
| 2 | Database Migration (030-simplify-project-config) | Done |
| 3 | Repository — dual-read/write | Done |
| 4 | Eliminate Sidecar Message Path | Done |
| 5 | ASP Backend — aspTarget from SessionBackendConfig | Done |
| 6 | Update Admin API | Done (jade-raven) |
| 7 | Remove Code Infrastructure | Done (jade-raven) |
| 8 | Admin UI | Done (jade-raven) |
| 9 | Delete Sidecar Package | Done (jade-raven) |
| 10 | Finalize Types — remove deprecated fields, aspTarget required | Done (jade-raven) |
| 11 | Repository — stop dual-read, null legacy columns (migration 031) | Done (jade-raven) |
| 12 | Final Cleanup | Done (jade-raven) |

### Key Architectural Changes

1. **Sidecar removed entirely** — `packages/sidecar/` deleted, `InputRouter`, `MasterRouter` deleted, all inputs go directly to `runs.enqueue()`
2. **aspTarget moved into SessionBackendConfig** — `project.aspTarget` removed, now `project.sessionBackend.aspTarget` (required on ASP variant)
3. **Persona simplified** — `personas` (master/blaster PersonaConfig) replaced with singular `persona?: Persona`
4. **Code infrastructure removed** — `project-code-store.ts`, `project-code-materializer.ts`, admin materializer/project-code routes deleted
5. **wrkqDbPath uses global config only** — no longer per-project
6. **Versioned model names normalized** — all `opus-4-5`, `claude-opus-4-5`, `sonnet-4-5` replaced with base names (`opus`, `sonnet`, `haiku`)

### Bugs Found and Fixed During Smoke Testing

1. **`admin-router/shared.ts:289`** — Resume validation only accepted `'completed'` status. Fixed to accept any terminal status (`completed`, `cancelled`, `failed`).
2. **`admin-router/runs.ts:352`** — Cancel endpoint called `setStatus()` directly instead of `cancelRun()`. Fixed to call `cancelRun()` for proper cleanup (clearActive, addCompleted, emit events).

### New Files

- `packages/control-plane/src/db/migrations/030-simplify-project-config.ts` — Migrate persona, backfill aspTarget into sessionBackend
- `packages/control-plane/src/db/migrations/031-drop-legacy-project-columns.ts` — Null legacy columns
- `runbooks/discord-gateway-smoke-test-runbook.md` — New runbook created by smokey
- `specs/control-plane-simplification-plan.md` — Full plan document

### Deleted Files (major)

- `packages/sidecar/` — Entire package (15 files)
- `packages/control-plane/src/input-router.ts` (364 lines)
- `packages/control-plane/src/master-router.ts` (103 lines)
- `packages/control-plane/src/project-code-store.ts` (459 lines)
- `packages/control-plane/src/project-code-materializer.ts` (756 lines)
- `packages/admin-ui/src/views/project-detail/ProjectCodeTab.tsx` (468 lines)
- `tests/integration/input-router.test.js`, `tests/integration/sidecar.test.js`
- `packages/control-plane/src/tests/run-manager-health.test.ts`

## Validation Status

### Build
- `bun run typecheck` — Clean (0 errors)
- `bun run test` (unit) — 139/139 pass, 0 fail
- Integration tests: wrkq-facade tests have pre-existing timeout issues (not caused by refactor)

### Smoke Tests (all via smokey/firm-pine in ghostmux pane CB2E6A4F)

| Runbook | Result |
|---------|--------|
| Session | 14/14 PASS (includes bug fixes for cancel/resume) |
| Work Item | 19/19 PASS |
| Roster | 25/25 PASS |
| Project Roster | 14/14 PASS |
| Agentchat | 16/19 PASS, 3 skipped (turn trigger feature gap, pre-existing) |
| Coordinator Implement | 7/8 PASS, 1 partial (coord handled directly, acceptable) |
| Discord Gateway | 16/16 PASS |

**Total: 111/119 tests (93%), all functional tests pass**

## What Remains

### Uncommitted
All changes are uncommitted on `main`. Ready to commit — typecheck and unit tests pass, smoke tests validated end-to-end.

### Known Issues (pre-existing, not caused by refactor)
- Agentchat turn trigger for project roster agents may need enhancement (3 tests skipped)
- wrkq-facade integration tests timeout on health checks (infrastructure issue)
- Queue-while-running via batch API is intentionally rejected (serialization guard)

### Plan File
Full plan at: `~/.claude/plans/distributed-discovering-diffie.md`
Also saved as: `specs/control-plane-simplification-plan.md`

## Infrastructure Notes

- Dev stack should be running: `stackctl status dev`
- CP builds from source via `bun run build` before starting
- Smokey ASP agent was used for testing: `asp run smokey` in ghostmux pane CB2E6A4F
- Gateway-discord requires stack restart to pick up code changes (runs compiled `dist/index.js`)
- Control-plane project sessionBackend is configured: `{"kind":"asp","harness":"agent-sdk","model":"opus","aspTarget":"smokey"}`
