# Control-Plane Refactoring Implementation Plan

> **Last Updated:** 2026-01-14
> **Project:** cp-refactor-impl (praesidium collective)
> **Status:** Implementation Phase - Critical Bugs 2&3 Fixed

This document tracks the prioritized implementation of control-plane refactoring items based on the analysis in `specs/refactor-list.md` and `specs/runmanager-refactor.md`.

---

## Priority Tiers Overview

| Tier | Focus | Items |
|------|-------|-------|
| **Critical** | Security, correctness, blocking issues | 4 items |
| **High** | Foundation work that unblocks others | 6 items |
| **Medium** | Major refactoring efforts | 8 items |
| **Low** | Cleanup and hygiene | 4 items |

---

## Critical Priority (Do First)

### 1. [DONE] Purge Leaked Secrets and Update Gitignore
**Spec Reference:** Item 1
**Verification Status:** COMPLETE (per plan notation)

- **Description:** Remove `.env.local.bak*` files, update `.gitignore` to catch backup patterns, run secret scan
- **Files Affected:**
  - `.gitignore`
  - Delete: `.env.local.bak.*` files
  - Delete: `.rex/state-dev/*` (or add to gitignore)
- **Dependencies:** None
- **User Note:** Keys have been rotated, just need cleanup

### 2. [DONE] Fix RunManager Cancellation Bug (Correctness)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 1
**Verification Status:** FIXED - 2026-01-14

- **Description:** `cancelRun()` was broken - did not call `setStatus()`, did not remove from queues, did not emit `run_cancelled` event. Terminal states were not guarded - `completeRun()` could overwrite `cancelled`/`failed` status.
- **Files Affected:**
  - `packages/control-plane/src/run-manager.ts`
- **Implementation:**
  - `cancelRun()` now calls `setStatus()` for proper ledger/persistence
  - Removes from `queueBySession` if run was queued
  - Clears from `activeBySession` if run was active
  - Adds to `completedBySession` history with eviction
  - Emits `run_cancelled` event with proper session routing
  - Triggers `maybeStartNext()` to start next queued run
  - Calls `notifyRunCompleted()` for callbacks
  - Added terminal state guard at top of `completeRun()` to prevent double-completion

### 3. [DONE] Fix Hook Routing Cross-Session Bug
**Spec Reference:** Item 6 / runmanager-refactor.md PR 1
**Verification Status:** FIXED - 2026-01-14

- **Description:** In `onHookEvent()`, fallback to `getActiveRun(projectId)` could cause hooks from session A to update session B's run.
- **Files Affected:**
  - `packages/control-plane/src/run-manager.ts`
- **Implementation:**
  - Removed dangerous fallback to `getActiveRun(projectId)` when sessionId is not provided
  - If sessionId is provided, uses `getActiveRunForSession()` for deterministic routing
  - If neither sessionId nor cp_run_id is available, drops the hook and logs a warning
  - Added `run.hook.dropped-no-session` log event for debugging dropped hooks

### 4. [TODO] Fix WRKQ CLI Signal Handling Bug
**Spec Reference:** Item 9
**Verification Status:** VERIFIED BUG - Bug at line 179

- **Description:** `wrkq-cli` treats `code === null` (killed by signal) as success, causing intermittent parse failures downstream
- **Files Affected:**
  - `packages/control-plane/src/services/wrkq-cli.ts` (line 179)
- **Dependencies:** None
- **Verified Bug:** `if (code && code !== 0)` treats `code === null` (signal kill) as success
- **Fix:** Change to `if (code !== 0)` or handle signal parameter explicitly

---

## High Priority (Foundation Work)

### 5. [TODO] Centralize Authentication Middleware
**Spec Reference:** Item 3
**Verification Status:** VERIFIED - NOT STARTED - 78+ manual tokenOk checks across 7 routers

- **Description:** `tokenOk` function is duplicated in 7 control-plane modules with 78+ manual auth checks. Replace with Express middleware pattern.
- **Files Affected:**
  - `packages/control-plane/src/routers/admin-router.ts` (55 checks)
  - `packages/control-plane/src/routers/wrkq-router.ts` (already uses middleware pattern at line 1535-1540 - use as reference)
  - `packages/control-plane/src/routers/terminal-router.ts` (9 checks)
  - `packages/control-plane/src/routers/debug-router.ts` (6 checks)
  - `packages/control-plane/src/routers/session-router.ts`
  - `packages/control-plane/src/routers/catalog-router.ts`
  - `packages/control-plane/src/routers/recordings-router.ts`
  - `packages/control-plane/src/routers/preference-router.ts`
  - `packages/control-plane/src/routers/events-router.ts`
  - Create: `packages/control-plane/src/middleware/auth.ts`
- **Dependencies:** None
- **Details:**
  - Create `requireAuth(authToken)` middleware
  - Create shared helper for consistent error payloads
  - Apply once per router via `router.use(...)`
  - Remove all inline `tokenOk` checks
  - Reference: wrkq-router.ts line 1535-1540 already implements this pattern

### 6. [TODO] Unify Naming Convention (CP_* prefix)
**Spec Reference:** Item 2
**Verification Status:** VERIFIED - NOT FIXED - Multiple inconsistencies found

- **Description:** Standardize on CP_* environment variables and consistent CLI flags
- **Files Affected:**
  - `packages/gateway-terminal/src/index.tsx` - Change REX_TOKEN, REX_CP_WS_URL to CP_*
  - `.env.example` - Update documentation
  - `Justfile` - Fix --space vs --project inconsistency (lines 508, 519, 560)
  - README documentation - Also outdated with --space
  - All packages reading env vars
- **Dependencies:** None
- **User Note:** Use CP_ for everything
- **Details:**
  - Add deprecation warnings for legacy aliases
  - Update all documentation
  - Fix Justfile --space to --project

### 7. [TODO] Delete File-Based Storage Implementations
**Spec Reference:** Item 5
**Verification Status:** READY FOR DELETION - All 9 file-based implementations exist AND have SQLite replacements

- **Description:** SQLite is the standard. Remove all file-based storage implementations.
- **Files to Delete:**
  - `packages/control-plane/src/registry.ts` (ProjectRegistry) -> SQLite: ProjectRepositoryDb
  - `packages/control-plane/src/session-repository.ts` -> SQLite: SessionRepositoryDb
  - `packages/control-plane/src/run-history-repository.ts` -> SQLite: RunHistoryRepositoryDb
  - `packages/control-plane/src/recordings/repository.ts` -> SQLite: RecordingsRepositoryDb
  - `packages/control-plane/src/catalog/skill-catalog-store.ts` -> SQLite: SkillCatalogStoreDb
  - `packages/control-plane/src/catalog/hook-catalog-store.ts` -> SQLite: HookCatalogStoreDb
  - `packages/control-plane/src/catalog/tool-catalog-store.ts` -> SQLite: ToolCatalogStoreDb
  - `packages/control-plane/src/services/wrkq-actor-directory.ts` -> SQLite: WrkqActorDirectoryDb
  - `packages/control-plane/src/services/wrkq-index.ts` -> SQLite: WrkqIndexServiceDb
- **Updated Note:** `preference-store.ts` is actually in-memory only (has TODO for persistence) - NOT file-based
- **Integration:** Conditional selection in index.ts based on `cfg.stateStorage` setting
- **Files to Update:**
  - Any imports referencing deleted files
  - Config/factory code that selects storage backend
- **Dependencies:** None
- **User Note:** No migrations needed, just delete

### 8. [TODO] Remove Disabled Agent Spaces Code
**Spec Reference:** Codebase analysis
**Verification Status:** REASSESS - Code is NOT disabled, lower priority than stated

- **Description:** ~130 lines of agent spaces materialization code (lines 1315-1444) with "needs bundling fix" comment
- **Files Affected:**
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Item 2 (Fix cancellation bug first)
- **Updated Finding:**
  - Only ~3 lines are actually disabled (import at line 23)
  - The ~130 lines of code (1315-1444) are NOT disabled - they're active
  - Comment says "needs bundling fix" but code path is functional
  - **Recommendation:** May be lower priority than originally stated - reassess need
- **Details:**
  - Clarify whether code should be removed or kept
  - If keeping, document what bundling fix is needed
  - If removing, also remove the disabled import

### 9. [TODO] Fix Sync Blocking in Control Plane
**Spec Reference:** Item 9
**Verification Status:** VERIFIED - NOT FIXED - Multiple sync blocking locations found

- **Description:** `appendFileSync` in request logging middleware blocks EVERY request
- **Files Affected:**
  - `packages/control-plane/src/index.ts` (line 151: appendFileSync blocks every request)
  - `packages/control-plane/src/session-log-writer.ts` (lines 91, 119)
  - `packages/control-plane/src/recordings/manager.ts` (lines 51, 110, 142)
  - `packages/shared/src/logging.ts` FileSink (line 337)
- **Dependencies:** None
- **Details:**
  - Replace with async/streaming logging sink
  - Leverage existing logging infrastructure
  - Address all sync file operations on hot paths

### 10. [TODO] Fix Sync Blocking in Discord Gateway
**Spec Reference:** Item 9
**Verification Status:** VERIFIED - NOT FIXED - execSync used for Consul lookups

- **Description:** `execSync` for Consul lookups blocks Discord gateway
- **Files Affected:**
  - `packages/gateway-discord/src/index.ts` (line 99)
- **Dependencies:** None
- **Verified Locations:** Called multiple times during initialization (lines 187, 193, 252-255)
- **Details:**
  - Replace with async Consul client
  - Add caching for config reads

---

## Medium Priority (Major Refactoring)

### 11. [TODO] Introduce RunStore (RunManager PR 2)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 2
**Verification Status:** Plan accurate per specs/runmanager-refactor.md

- **Description:** Extract storage responsibility from RunManager
- **Files Affected:**
  - Create: `packages/control-plane/src/run-store.ts`
  - `packages/control-plane/src/run-manager.ts` (verified: 1793 LOC)
- **Dependencies:** Items 2, 3 (Fix lifecycle holes first)
- **Details:**
  - Move maps: `byRunId`, `activeBySession`, `queueBySession`, `completedBySession`
  - Move `persistRun()`, `buildRunDetail()`
  - Add invariant assertions
  - Expose narrow methods: `get()`, `getActive()`, `enqueue()`, `dequeue()`, etc.

### 12. [TODO] Add RunStateMachine (RunManager PR 3)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 3

- **Description:** Create explicit state machine with transition table and guards
- **Files Affected:**
  - Create: `packages/control-plane/src/run-state-machine.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Item 11 (RunStore)
- **Details:**
  - Define states: queued, launched, injecting, running, awaiting_permission, completed, failed, cancelled
  - Define allowed transitions
  - Make terminal states absorbing
  - Route all `setStatus()` calls through machine

### 13. [TODO] Extract RunStarter (RunManager PR 4)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 4

- **Description:** Move `startRun()` body to dedicated module
- **Files Affected:**
  - Create: `packages/control-plane/src/run-starter.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Item 12 (RunStateMachine)
- **Details:**
  - Gateway connectivity checks
  - Project existence validation
  - Session ensureStarted
  - Prompt composition
  - sendUserPrompt
  - Target: `startRun()` becomes 30-60 LOC

### 14. [TODO] Extract AgentSpacesPreparer + PromptComposer (RunManager PR 5)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 5

- **Description:** Separate agent spaces materialization and prompt assembly
- **Files Affected:**
  - Create: `packages/control-plane/src/agent-spaces-preparer.ts`
  - Create: `packages/control-plane/src/prompt-composer.ts`
  - `packages/control-plane/src/run-starter.ts`
- **Dependencies:** Item 13 (RunStarter)

### 15. [TODO] Extract Hook Handler + Tool Formatter (RunManager PR 6)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 6

- **Description:** Separate hook handling and tool output formatting
- **Files Affected:**
  - Create: `packages/control-plane/src/tool-output-formatter.ts`
  - Create: `packages/control-plane/src/hook-event-handler.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Item 12 (RunStateMachine)
- **Details:**
  - Fix Write/Edit formatting lying on failure (only pretty format when !isError)
  - `onHookEvent()` becomes thin adapter

### 16. [TODO] Extract RunCompleter (RunManager PR 7)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 7

- **Description:** Centralize run completion logic
- **Files Affected:**
  - Create: `packages/control-plane/src/run-completer.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Items 15 (Hook Handler)
- **Details:**
  - Compute output (transcript path vs last_response)
  - Fetch sdkSessionId
  - Emit correct event sequence exactly once
  - Ensure consistent event closure (turn_end, agent_end)

### 17. [TODO] Break Up wrkq-router.ts (~3920 LOC)
**Spec Reference:** Item 4
**Verification Status:** VERIFIED - Exactly 3920 LOC, 35 route handlers - no splitting done

- **Description:** Split megafile into feature modules
- **Files Affected:**
  - `packages/control-plane/src/routers/wrkq-router.ts`
  - Create: Multiple feature-specific router files
- **Dependencies:** Item 5 (Auth middleware - can use as pattern)
- **Verified Stats:**
  - 3920 LOC total
  - 35 route handlers
  - 64 helper functions (~1281 LOC)
  - Clear splitting points identified
- **Details:**
  - Route definitions should be thin adapters
  - Domain logic in services/use-cases
  - Shared parsing/validation in one place
  - Add lint rule to block growth

### 18. [TODO] Break Up admin-router.ts (~1824 LOC)
**Spec Reference:** Item 4
**Verification Status:** VERIFIED - 1824 LOC, 56 route handlers - no splitting done

- **Description:** Split admin router into feature modules
- **Files Affected:**
  - `packages/control-plane/src/routers/admin-router.ts`
  - Create: Feature-specific admin router files
- **Dependencies:** Item 5 (Auth middleware)
- **Verified Stats:**
  - 1824 LOC
  - 56 route handlers
  - Uses inline tokenOk pattern throughout

---

## Low Priority (Cleanup and Hygiene)

### 19. [TODO] Migrate to Bun Package Manager
**Spec Reference:** Item 10
**Verification Status:** NOT STARTED - package-lock.json + pnpm-lock.yaml exist, no bun.lockb

- **Description:** Consolidate on bun, remove conflicting lockfiles
- **Files Affected:**
  - Delete: `package-lock.json`
  - Delete: `pnpm-lock.yaml`
  - Create: `bun.lockb`
  - Update: All `package.json` scripts
  - Update: CI/CD configurations
- **Dependencies:** None (but do after major refactoring)
- **User Note:** Still publish to npmjs, assume users have bun installed

### 20. [TODO] Fix Admin UI God Components
**Spec Reference:** Item 8
**Verification Status:** VERIFIED - Both components confirmed as oversized

- **Description:** Split ProjectDetail.tsx and SessionDetail.tsx
- **Files Affected:**
  - `packages/admin-ui/src/components/ProjectDetail.tsx`
  - `packages/admin-ui/src/components/SessionDetail.tsx`
  - Create: Multiple component files per feature/tab
- **Dependencies:** None
- **Verified Stats:**
  - ProjectDetail.tsx: 2089 LOC, 28 useState hooks
  - SessionDetail.tsx: 1636 LOC, 30 useState hooks
- **Details:**
  - Split each tab into own component + hook layer
  - Add React Query or similar for data fetching
  - Add server-side aggregation endpoints (Dashboard makes 7-11 API calls)

### 21. [TODO] Fix Runtime Validation (Zod Issues)
**Spec Reference:** Item 7

- **Description:** Stop using raw `req.body` after Zod validation, fix `.passthrough()` usage
- **Files Affected:**
  - `packages/control-plane/src/routers/admin-router.ts`
  - `packages/admin-ui/src/utils/fetchWithAuth.ts`
- **Dependencies:** Item 18 (Admin router breakup)
- **Details:**
  - Use discriminated unions for sessionBackend, permission policy
  - Use `parseResult.data` consistently
  - Add client-side runtime validation

### 22. [TODO] Remove Project-Level Run Fallback (RunManager PR 8)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 8

- **Description:** Deprecate `getActiveRun(projectId)` for mutations
- **Files Affected:**
  - `packages/control-plane/src/run-manager.ts`
  - Any callers using project-level run lookup
- **Dependencies:** Items 11-16 (Full RunManager refactor)
- **Details:**
  - Require either `runId` or `sessionId` to mutate a run
  - Keep `getActiveRun(projectId)` only for legacy UI/status calls

---

## Dependency Graph

```
Critical (No Dependencies)
  |
  +-- [2] Fix Cancellation Bug (VERIFIED BUG)
  +-- [3] Fix Hook Routing Bug (VERIFIED BUG)
  +-- [4] Fix WRKQ Signal Bug (VERIFIED BUG)
  |
High (Foundation)
  |
  +-- [5] Auth Middleware (VERIFIED - NOT STARTED)
  +-- [6] Naming Convention (VERIFIED - NOT FIXED)
  +-- [7] Delete File Storage (READY FOR DELETION - all 9 have SQLite replacements)
  +-- [8] Remove Dead Agent Spaces Code --> depends on [2] (REASSESS PRIORITY)
  +-- [9] Fix Sync Logger (VERIFIED - NOT FIXED - 4 locations)
  +-- [10] Fix Sync Discord (VERIFIED - NOT FIXED)
  |
Medium (RunManager Refactor Chain)
  |
  [2,3] --> [11] RunStore
              |
              v
           [12] RunStateMachine
              |
              v
           [13] RunStarter
              |
              v
           [14] AgentSpacesPreparer + PromptComposer

  [12] --> [15] Hook Handler + Tool Formatter
              |
              v
           [16] RunCompleter
  |
Medium (Router Breakup)
  |
  [5] --> [17] Break up wrkq-router (VERIFIED - 3920 LOC, no splitting done)
  [5] --> [18] Break up admin-router (VERIFIED - 1824 LOC, no splitting done)
  |
Low (Final Cleanup)
  |
  [11-16] --> [22] Remove Project-Level Fallback
  [18] --> [21] Fix Zod Validation
```

---

## Known Test Issues

### Critical Test Infrastructure Problems

1. **Timing-sensitive test:** `tests/integration/session-events-replay-on-connect.test.js:276-280`
   - Has runtime skip pattern due to mock backend timing issue
   - Uses early-return skip pattern that may mask failures
   - Should be stabilized as part of test infrastructure improvements

2. **Hardcoded delays:** 96 instances of `delay()` calls in test files
   - Indicates potential test flakiness
   - Tests may pass/fail inconsistently based on machine speed
   - Should be replaced with proper async waiting patterns

3. **Deprecated method signatures:** 7 deprecated method signatures found in repository interfaces
   - May cause confusion or maintenance issues
   - Should be removed or updated during relevant refactoring

---

## Package Version Conflicts to Resolve

During bun migration (Item 19), resolve these conflicts:

| Package | Conflict |
|---------|----------|
| React | admin-ui: 19, gateway-terminal: 18 |
| @anthropic-ai/claude-agent-sdk | 0.1.72 vs 0.1.21 |
| @mariozechner/pi-* | 0.31.1 vs 0.36.0 |

---

## Testing Requirements

After RunManager refactor, add these test categories:

1. **State machine tests (pure, fast):**
   - queued -> injecting -> running -> completed
   - running -> awaiting_permission -> running
   - cancel from all non-terminal states
   - terminal states absorbing

2. **Scheduler tests:**
   - enqueue 3 runs -> only 1 active
   - cancel active -> next starts
   - cancel queued -> never starts

3. **Hook handler tests:**
   - PreToolUse creates/updates toolHistory
   - PostToolUse updates by toolUseId
   - Write/Edit formatting respects is_error

4. **Integration tests with fake session backend:**
   - startRun success emits expected event order
   - startRun failure emits run_failed and clears active slot

---

## packages/shared Summary

The shared package provides comprehensive infrastructure that will be leveraged during refactoring:

- **Structured logging** with redaction (LogLevel, LogComponent, LogEvent, LogTrace)
- **Core types** (Run, Session, Project, Gateway, Events, Permissions)
- **Zod schemas** for validation (ws, hooks, session-events, admin, wrkq)
- **Media storage** utilities
- **Prompt context** structures
- **Transcript parsing** utilities
- **Shim types** for sidecar content loading

---

## Success Criteria

- [ ] All Critical items complete (Items 2, 3, 4 - verified bugs)
- [ ] `run-manager.ts` reduced from ~1793 LOC to <400 LOC
- [ ] All status changes go through single transition function
- [ ] Cancel is correct and idempotent
- [ ] Hooks cannot update wrong session/run
- [ ] No sync blocking on hot paths (Items 9, 10)
- [ ] Single package manager (bun) - Item 19
- [ ] Single naming convention (CP_*) - Item 6
- [ ] No file-based storage implementations - Item 7
- [ ] Auth middleware centralized (78+ manual checks eliminated) - Item 5
- [ ] Router files under 500 LOC each - Items 17, 18
- [ ] Test infrastructure stabilized (reduce 96 hardcoded delays)
