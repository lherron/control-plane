# Implementation Plan

## Overview

This document tracks implementation priorities for the Praesidium Control Plane. The control plane manages AI agent sessions, work items, project rosters, and related infrastructure.

**Current Focus Areas:**
1. Test stability and coverage improvements - COMPLETED
2. Future work tracked in backlog below

**Last Updated:** 2026-01-20

---

## Completed Items

### Core Features
- [x] **Preference Store Persistence** - Migrated to SQLite-backed storage (migration 014)
  - Location: `packages/control-plane/src/db/repositories/preference-store.ts`

- [x] **Project Rosters MVP** - Implemented roster state management
  - Migration: `packages/control-plane/src/db/migrations/024-project-rosters.ts`
  - Repository: `packages/control-plane/src/db/repositories/project-roster-repository.ts`
  - Router: `packages/control-plane/src/admin-router/project-rosters.ts`

- [x] **Session Log Persistence** - Added disk replay for SSE streams
  - Location: `packages/control-plane/src/session-log-writer.ts`

- [x] **ASP CP Refactor** - Clean separation between Control Plane and ASP
  - Spec deleted: `specs/asp-cp-refactor.md` (implemented)

- [x] **Session Health Check Integration** - Integrated session backend health check with BlasterStatus
  - Implementation: `packages/control-plane/src/run-manager.ts:207` (`getBlasterStatus` now async)
  - Calls `sessionBackend.status()` to get actual health status
  - 5-second timeout with graceful error handling (defaults to unhealthy on timeout/error)
  - Tests: `packages/control-plane/src/tests/run-manager-health.test.ts`
  - Why: Enables Master to make informed routing decisions based on actual backend health

### Admin Console
- [x] **Phase 0-2** - Core admin UI functionality complete
  - Location: `packages/admin-ui/`

- [x] **Specs CRUD API (T-00678)** - CRUD operations for spec documents
  - Schema: `packages/shared/src/schemas/specs.ts`
  - Migration: `packages/control-plane/src/db/migrations/025-specs.ts`
  - Repository: `packages/control-plane/src/db/repositories/specs-repository.ts`
  - Router: `packages/control-plane/src/admin-router/specs.ts`
  - Tests: `packages/control-plane/src/tests/specs-repository.test.ts`
  - Integration: `tests/integration/specs-api.test.js`
  - API Docs: `docs/API-ROUTES.md` (Specs section)

---

## Priority 1: Test Stability Improvements

**Status:** COMPLETED (2026-01-20)
**Effort:** Medium

### 3.1 Flaky Test Fix

**Location:** `tests/integration/session-events-replay-on-connect.test.js`
**Status:** COMPLETED (2026-01-20)

#### Problem Solved

The test `watch mode with replayOnConnect: last_run_completed` had a delay-based approach that would silently skip if the run wasn't completed in time. The issue was:

1. Mock backend doesn't auto-complete runs
2. The original test used `await delay(2000)` then checked for `run_completed` event
3. If not found, it silently returned (passed without testing the actual functionality)

#### Solution Implemented

1. Refactored test to use `/admin/runs` API to create runs (provides runId and sessionId)
2. Added `waitForRunStatus()` helper to poll for run state changes
3. Used explicit Stop hook with `cp_run_id` for direct run reference
4. Proper run completion flow: create → wait for 'running' → send Stop → wait for 'completed'

#### Key Insight

The Stop hook requires `cp_run_id` for reliable direct run reference. Without it, session routing may fail to find the active run. This applies to all tests that need to complete runs with mock backend.

#### Why `cp_run_id` is Required

- Session routing in `HookEventBus` is complex and has safety guards
- Without `cp_run_id`, the hook relies on session lookup which can have timing issues
- `cp_run_id` bypasses session routing and provides direct run reference

### 3.2 Shutdown Timeout Standardization

**Location:** 22+ integration test files
**Status:** COMPLETED (2026-01-20)

#### Problem Solved

Hard-coded 2-second shutdown timeouts across integration tests could mask shutdown bugs if the control plane takes longer to shut down gracefully.

#### Solution Implemented

1. Created `tests/helpers/shutdown.js` with `gracefulShutdown(proc, timeoutMs = 5000)` helper
2. Updated all 22 integration test files to use the shared helper
3. Default timeout increased from 2s to 5s for more graceful shutdown
4. Timeout configurable via `CP_SHUTDOWN_TIMEOUT_MS` environment variable

#### Files Updated

All files in `tests/integration/*.test.js` using the shutdown pattern:
- specs-api.test.js, session-events-subscribe.test.js, session-events-replay-on-connect.test.js
- gateway-terminal.test.js, hooks-bin.test.js, session-events-sse.test.js
- wrkq-facade.test.js, terminal-launch.test.js, tasks-sync.test.js
- project-roster.test.js, gateway-core.test.js, session-observer.test.js
- run-wait.test.js, session-events-permission.test.js, session-events-resync.test.js
- asp-target.test.js, text-viewer.test.js, hooks-event-ledger.test.js
- work-items.test.js, batch-runs.test.js, session-events-fanout.test.js
- cli.test.js

### 3.3 Error Handling Test Coverage

**Location:** Test suite-wide
**Status:** COMPLETED (2026-01-20)

#### Research Findings

Initial assessment that "only 1 `assert.rejects` test" existed was incomplete. Comprehensive review found:

**Repository Tests (unit tests):**
- `specs-repository.test.ts`: `SpecSlugConflictError`, `SpecRevisionConflictError`, not-found scenarios
- `project-rosters-repository.test.ts`: `ProjectRosterRoleConflictError`
- `work-item-coordinator.test.ts`: `WorkItemLockConflictError`, `WorkItemTransitionError`, `WorkItemMutationError`
- `run-outputs-repository.test.ts`: Path traversal validation errors
- `session-outputs-repository.test.ts`: Path security validation

**Integration Tests (API layer):**
- `specs-api.test.js`: 400 (missing If-Match), 404 (non-existent spec), 409 (duplicate slug, stale revision)
- `work-items.test.js`: 404 (non-existent project/work-item), 403 (role violations), 409 (lock conflicts)
- `project-roster.test.js`: Added 404 tests for non-existent project/role

#### Changes Made

Added error handling tests to `tests/integration/project-roster.test.js`:
- 404 for GET roster with non-existent project
- 404 for POST /ask with non-existent project
- 404 for PUT role with non-existent project
- 404 for DELETE session with non-existent role

#### Key Finding

Error handling test coverage was already more comprehensive than documented. The main gap was project-roster integration tests which only tested happy paths.

---

## Future / Backlog Items

### Audit Logging System

**Status:** PLACEHOLDER UI EXISTS
**Priority:** Low
**Effort:** Large

- Admin UI component exists but feature is not implemented
- Requires backend infrastructure for log collection
- Design considerations:
  - What actions need auditing? (create/update/delete operations)
  - Retention policy
  - Query interface for admin UI

### Test Coverage Expansion

**Status:** TECHNICAL DEBT
**Priority:** Low
**Effort:** Large

Current coverage gaps identified (source files without corresponding tests):

**Control Plane Core:**
- `packages/control-plane/src/input-router.ts`
- `packages/control-plane/src/permission-manager.ts`
- `packages/control-plane/src/ledger.ts`
- `packages/control-plane/src/gateway-server.ts`
- `packages/control-plane/src/hook-event-handler.ts`

**Repositories:**
- `packages/control-plane/src/db/repositories/recordings-repository.ts`
- `packages/control-plane/src/db/repositories/skill-catalog-store.ts`
- `packages/control-plane/src/db/repositories/tool-catalog-store.ts`
- `packages/control-plane/src/db/repositories/hook-catalog-store.ts`

**Services:**
- `packages/control-plane/src/services/wrkq-write-queue.ts`
- `packages/control-plane/src/services/wrkq-cli.ts`
- `packages/control-plane/src/services/ghostty-client.ts`

**Backfill/Migration:**
- `packages/control-plane/src/backfill/` (multiple files)

### Deprecated Code Cleanup

**Status:** COMPLETED (2026-01-20)
**Priority:** Low
**Effort:** Small-Medium

All deprecated code has been removed:

- [x] **spaceId to projectId migration**
  - Removed `spaceId` from all Zod schemas (session-events.ts)
  - Removed `spaceId` from type definitions (events.ts, types.ts)
  - Removed runtime compatibility layer (event-hub.ts, gateway-server.ts)
  - Updated all integration tests to use `projectId`
  - Renamed `checkSpace()` to `checkProject()` in CatalogIntegrityChecker
  - Removed `spaceId` from manifest generation (project-code-materializer.ts)
  - Removed backward-compat mapping in debug-router.ts

- [x] **Legacy backend kinds**
  - Removed `LegacySessionBackendKind` type from shared/types.ts
  - Removed `mapLegacyBackendToAsp()` function
  - Simplified CLI backend handling (removed `isLegacyBackend()`)

- [x] **Deprecated repository method aliases**
  - Removed 5 deprecated methods from `IProjectRepository` interface
  - Removed method implementations from `ProjectRepositoryDb`
  - Removed `SpaceRepositoryDb` export alias from all export files

**Breaking Changes:**
- Gateway clients must use `projectId` (not `spaceId`) in all messages
- CLI no longer accepts legacy backend kind values
- Repository consumers must use `project*` methods (not `space*` aliases)

---

## Notes

### Pattern References

When implementing new features, refer to these existing implementations:

1. **project-rosters** - Simple entity with admin router (RECOMMENDED)
   - Migration: `packages/control-plane/src/db/migrations/024-project-rosters.ts`
   - Repository: `packages/control-plane/src/db/repositories/project-roster-repository.ts`
   - Router: `packages/control-plane/src/admin-router/project-rosters.ts`
   - Tests: `packages/control-plane/src/tests/project-rosters-repository.test.ts`
   - Integration: `tests/integration/project-roster.test.js`

2. **work-items** - Complex multi-table pattern
   - Good example for nested entities (work-item-events, work-item-roles)
   - Location: `packages/control-plane/src/db/migrations/016-work-items.ts`
   - Repositories: `packages/control-plane/src/db/repositories/work-item-*.ts`

3. **recordings** - File + DB hybrid storage
   - Good example for binary data handling
   - Location: `packages/control-plane/src/recordings/`

### File Location Reference

| Type | Location |
|------|----------|
| Zod Schemas | `packages/shared/src/schemas/` |
| Migrations | `packages/control-plane/src/db/migrations/` |
| Repositories | `packages/control-plane/src/db/repositories/` |
| Admin Routes | `packages/control-plane/src/admin-router/` |
| Repository Interfaces | `packages/control-plane/src/repository-interfaces.ts` |
| Integration Tests | `tests/integration/` |
| Unit Tests | `packages/control-plane/src/tests/` |
| API Documentation | `docs/API-ROUTES.md` |

### Spec Documents

No active spec documents requiring implementation. All specs have been implemented:
- `/specs/T-00678-specs-api-plan.md` - Specs CRUD API (IMPLEMENTED)

### Dependencies

No new npm dependencies are expected for planned work. Existing dependencies:
- `zod` - Schema validation
- `better-sqlite3` - Database access
- `express` - HTTP routing
