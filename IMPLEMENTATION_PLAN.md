# Implementation Plan

## Overview

This document tracks implementation priorities for the Praesidium Control Plane. The control plane manages AI agent sessions, work items, project rosters, and related infrastructure.

**Current Focus Areas:**
1. Session health check integration - Operational reliability
2. Test stability and coverage improvements - Code quality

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

## Priority 1: Session Health Check Integration

**Status:** TODO
**Location:** `packages/control-plane/src/run-manager.ts:247`
**Effort:** Small (~50 lines)

### Current Issue

The session backend health check is hardcoded to `true`:
```typescript
healthy: true, // TODO: integrate with session backend health check
```

This prevents the system from detecting unhealthy session backends, potentially routing work to unavailable backends.

### Implementation Steps

- [ ] **Step 1: Identify health check endpoint**
  - Determine the session backend health check API
  - Document expected response format
  - Check if backend-specific (mock vs. real)

- [ ] **Step 2: Implement health check call**
  - File: `packages/control-plane/src/run-manager.ts`
  - Add HTTP client call to session backend `/health` endpoint
  - Handle timeouts appropriately (recommend 5s timeout)

- [ ] **Step 3: Add error handling**
  - Handle network failures gracefully (default to unhealthy on error)
  - Add retry logic if appropriate
  - Log health check failures at warn level

- [ ] **Step 4: Add tests**
  - File: `packages/control-plane/src/tests/run-manager-health.test.ts` (NEW)
  - Mock health check endpoint
  - Test healthy/unhealthy scenarios
  - Test timeout handling
  - Test network failure handling

---

## Priority 3: Test Stability Improvements

**Status:** TODO
**Effort:** Medium

### 3.1 Flaky Test Fix

**Location:** `tests/integration/session-events-replay-on-connect.test.js`

#### Current Issue

Test has potential timing issues with delay-based synchronization:
```javascript
// Wait for run to complete (mock backend completes quickly)
await delay(2000);
```

The early return pattern in test `watch mode with replayOnConnect: last_run_completed` could cause flakiness if the mock backend timing varies.

#### Implementation Steps

- [ ] **Step 1: Analyze timing issue**
  - Review test to understand race condition points
  - Document the exact failure scenario

- [ ] **Step 2: Implement event-based synchronization**
  - Replace `await delay(2000)` with event-based waiting
  - Wait for specific events (e.g., `run_completed`) instead of fixed delays
  - Add timeout fallback to prevent hanging tests

- [ ] **Step 3: Verify fix**
  - Run test multiple times locally (10+ runs)
  - Consider adding to CI with multiple runs

### 3.2 Shutdown Timeout Standardization

**Location:** 22+ integration test files
**Pattern:** `Promise.race([once(cpProc, 'exit'), delay(2_000)])`

#### Current Issue

Hard-coded 2-second shutdown timeouts across integration tests. If the control plane takes longer to shut down gracefully, tests may force-kill it, potentially masking shutdown bugs.

#### Implementation Steps

- [ ] **Step 1: Create shared test utility**
  - File: `tests/helpers/shutdown.js` (NEW or modify existing)
  - Create `gracefulShutdown(proc, timeoutMs = 5000)` helper
  - Add proper logging for shutdown failures

- [ ] **Step 2: Update integration tests**
  - Files: All files in `tests/integration/*.test.js` using the pattern
  - Replace inline shutdown logic with shared helper
  - Consider making timeout configurable via env var

### 3.3 Error Handling Test Coverage

**Location:** Test suite-wide
**Current State:** Only 1 `assert.rejects` test found (`tests/integration/space-code-store.test.js:97`)

#### Implementation Steps

- [ ] **Step 1: Identify critical error paths**
  - Review repository interfaces for methods that can throw
  - Review admin routes for error responses (400, 404, 409, 500)
  - Prioritize paths with business logic implications

- [ ] **Step 2: Add error handling tests to key modules**
  - Repository tests: test constraint violations, not-found scenarios
  - Integration tests: test API error responses
  - Focus on specs API (as part of Priority 1), work-items, project-rosters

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

**Status:** TECHNICAL DEBT
**Priority:** Low
**Effort:** Small-Medium

Items to clean up when convenient:

- [ ] **spaceId to projectId migration**
  - Multiple files still reference legacy `spaceId` naming
  - Should be renamed to `projectId` for consistency
  - Visible in: `tests/integration/session-events-replay-on-connect.test.js` (createSpace function)

- [ ] **Legacy backend kinds**
  - Remove deprecated backend kind references
  - Update any remaining code paths

- [ ] **Deprecated repository method aliases**
  - Remove old method names
  - Ensure all callers use new naming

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

Active spec documents requiring implementation:
- `/specs/T-00678-specs-api-plan.md` - Specs CRUD API (Priority 1)

### Dependencies

No new npm dependencies are expected for planned work. Existing dependencies:
- `zod` - Schema validation
- `better-sqlite3` - Database access
- `express` - HTTP routing
