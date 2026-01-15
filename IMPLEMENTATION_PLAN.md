# Control-Plane Refactoring Implementation Plan

> **Last Updated:** 2026-01-15
> **Project:** cp-refactor-impl (praesidium collective)
> **Status:** Implementation Phase - Critical items 1-4 complete; SQLite-only storage complete

This document tracks the prioritized implementation of control-plane refactoring items based on the analysis in `specs/refactor-list.md` and `specs/runmanager-refactor.md`.

---

## Priority Tiers Overview

| Tier | Focus | Items |
|------|-------|-------|
| **Critical** | Security, correctness, blocking issues | 4 items |
| **High** | Foundation work that unblocks others | 6 items |
| **Medium** | Major refactoring efforts | 9 items |
| **Low** | Cleanup and hygiene | 4 items |

---

## Critical Priority (Do First)

### 1. [DONE] Purge Leaked Secrets and Update Gitignore
**Spec Reference:** Item 1
**Verification Status:** DONE - backup files removed, state cleaned, secret scan automated

- **Description:** Remove `.env.local.bak*` files, update `.gitignore` to catch backup patterns, remove repo-local state, add secret scan automation
- **Files Affected:**
  - `.gitignore`
  - Delete: `.env.local.bak.*` files (removed)
  - Delete: `.rex/state-dev/*` (removed)
  - `scripts/secret-scan.sh`
  - `.github/workflows/secret-scan.yml`
  - `README.md`
- **Dependencies:** None
- **User Note:** Keys have been rotated, just need cleanup
- **Repo Note:** Pre-commit scanning is handled by gitleaks in the main repo; no local `.githooks/pre-commit` here.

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

### 4. [DONE] Fix WRKQ CLI Signal Handling Bug
**Spec Reference:** Item 9
**Verification Status:** FIXED - signal termination handled in close handler

- **Description:** `wrkq-cli` treats `code === null` (killed by signal) as success, causing intermittent parse failures downstream
- **Files Affected:**
  - `packages/control-plane/src/services/wrkq-cli.ts`
- **Dependencies:** None
- **Fix:** `spawnProcess` rejects when `code !== 0` or when `signal` is set
- **Follow-on (Spec Item 9):** Add a concurrency-limited queue + caching layer for WRKQ *read* operations (WrkqWriteQueue only covers writes today)

---

## High Priority (Foundation Work)

### 5. [DONE] Centralize Authentication Middleware
**Spec Reference:** Item 3
**Verification Status:** DONE - 2026-01-14

- **Description:** Centralized auth checks into middleware and removed inline `tokenOk` usage.
- **Files Affected:**
  - `packages/control-plane/src/middleware/auth.ts`
  - `packages/control-plane/src/admin-router.ts`
  - `packages/control-plane/src/wrkq-router.ts`
  - `packages/control-plane/src/terminal-router.ts`
  - `packages/control-plane/src/debug-router.ts`
  - `packages/control-plane/src/hooks-router.ts`
  - `packages/control-plane/src/media-router.ts`
  - `packages/control-plane/src/session-events-sse.ts`
- **Notes:**
  - Router-level `requireAuth` now handles header and query token cases
  - Consistent unauthorized payload via shared helper

### 6. [DONE] Unify Naming Convention (CP_* prefix)
**Spec Reference:** Item 2
**Verification Status:** DONE - 2026-01-14

- **Description:** Standardize on CP_* environment variables and consistent CLI flags
- **Files Affected:**
  - `packages/gateway-terminal/src/index.tsx` + `packages/gateway-terminal/README.md` - Change REX_TOKEN, REX_CP_WS_URL to CP_*
  - `packages/text-viewer/src/index.ts` - Remove/rename `--space` flag (keep deprecated alias if needed)
  - `packages/shared/src/types.ts` + `packages/shared/src/events.ts` + `packages/shared/src/schemas/*` - Prefer `projectId` (keep `spaceId` as deprecated alias if needed)
  - `packages/control-plane/src/space-code-store.ts` + `space-code-materializer.ts` - Remove space aliases or mark deprecated
  - `.env.example` - Update docs to CP_*
  - `Justfile` - Fix --space vs --project inconsistency + rename `REX_ADMIN_PORT` → `CP_ADMIN_PORT`
  - README + gateway-terminal docs - Update examples and flags
  - Env fallbacks: remove/flag `REX_*`, `ASP_*`, and `WRKQ_DB_PATH` aliases as deprecated
- **Dependencies:** None
- **User Note:** Use CP_ for everything
- **Details:**
  - Add deprecation warnings for legacy aliases
  - Update all documentation
  - Fix Justfile --space to --project

### 7. [DONE] Delete File-Based Storage Implementations
**Spec Reference:** Item 5
**Verification Status:** DONE - 2026-01-14

- **Description:** SQLite is now the only runtime storage; removed legacy file-backed implementations and migration tooling.
- **Deleted Files:**
  - `packages/control-plane/src/registry.ts`
  - `packages/control-plane/src/session-repository.ts`
  - `packages/control-plane/src/run-history-repository.ts`
  - `packages/control-plane/src/recordings/repository.ts`
  - `packages/control-plane/src/catalog/skill-catalog-store.ts`
  - `packages/control-plane/src/catalog/hook-catalog-store.ts`
  - `packages/control-plane/src/catalog/tool-catalog-store.ts`
  - `packages/control-plane/src/services/wrkq-actor-directory.ts`
  - `packages/control-plane/src/services/wrkq-index.ts`
  - `packages/control-plane/src/db/import.ts`
  - `packages/control-plane/src/db/verify.ts`
- **Key Updates:**
  - `packages/control-plane/src/index.ts` now initializes SQLite only
  - `packages/control-plane/src/config.ts` removed `CP_STATE_STORAGE` and related types
  - `packages/control-plane/src/db/db-cli.ts` reduced to `status` command only
  - `packages/control-plane/src/db/repositories/media-repository.ts` removed MediaRepositoryFile adapter
  - `packages/control-plane/package.json` exports updated to `./db`
  - CLI backfill now uses SQLite repositories with project existence check
  - Legacy migration/verification tests removed or rewritten
  - README + `docs/reference/SQLITE_MIGRATION.md` updated for SQLite-only
- **Validation:** `bun run test --workspace=@lherron/control-plane` (after `bun install --force` if better-sqlite3 fails)

### 8. [DONE] Agent Spaces Integration Cleanup (Fold into RunManager PR 5)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 5
**Verification Status:** DONE - 2026-01-15

- **Description:** Agent-spaces materialization in `run-manager.ts` is active, but the import/type is stubbed with a “needs bundling fix” comment. This should be cleaned up as part of AgentSpacesPreparer extraction.
- **Files Affected:**
  - `packages/control-plane/src/run-manager.ts`
  - `packages/control-plane/src/agent-spaces-integration.ts`
  - `packages/control-plane/src/index.ts`
- **Dependencies:** Item 14 (AgentSpacesPreparer + PromptComposer)
- **Details:**
  - Replace stub type with real import (agent-spaces integration enabled)
  - Enable AgentSpacesService initialization in control-plane bootstrap

### 9. [DONE] Fix Sync Blocking in Control Plane
**Spec Reference:** Item 9
**Verification Status:** DONE - 2026-01-14

- **Description:** `appendFileSync` and other sync I/O blocks hot paths (access logging, ledger, recordings, session logs)
- **Files Affected:**
  - `packages/control-plane/src/index.ts` (line 151: appendFileSync blocks every request)
  - `packages/control-plane/src/ledger.ts` (appendFileSync on every ledger write)
  - `packages/control-plane/src/session-log-writer.ts` (lines 91, 119)
  - `packages/control-plane/src/recordings/manager.ts` (lines 51, 110, 142)
  - `packages/shared/src/logging.ts` FileSink (line 337)
- **Dependencies:** None
- **Details:**
  - Replace with async/streaming logging sinks (shared logger + buffered file writer)
  - Avoid per-request `appendFileSync` in access log; use buffered async appends
  - Address sync file ops on hot paths (ledger dump, session logs, recordings)
  - Decide on `better-sqlite3` sync DB usage: keep (documented risk) or migrate to async DB API (bigger change)

### 10. [DONE] Fix Sync Blocking in Discord Gateway
**Spec Reference:** Item 9
**Verification Status:** DONE - 2026-01-15

- **Description:** `execSync` for Consul lookups blocks Discord gateway
- **Files Affected:**
  - `packages/gateway-discord/src/index.ts` (line 99)
- **Dependencies:** None
- **Verified Locations:** Called multiple times during initialization (lines 187, 193, 252-255)
- **Details:**
  - Replace sync Consul CLI reads with async Consul client (HTTP, async CLI fallback)
  - Add caching for config reads (TTL-based)

---

## Medium Priority (Major Refactoring)

### 11. [DONE] Introduce RunStore (RunManager PR 2)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 2
**Verification Status:** DONE - 2026-01-15

- **Description:** Extract storage responsibility from RunManager
- **Files Affected:**
  - Create: `packages/control-plane/src/run-store.ts`
  - Create: `packages/control-plane/src/run-text.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Items 2, 3 (Fix lifecycle holes first)
- **Details:**
  - Move maps: `byRunId`, `activeBySession`, `queueBySession`, `completedBySession`
  - Move `persistRun()` + `buildRunDetail()` into RunStore
  - Add invariant warnings for queue/active/terminal state consistency
  - Expose narrow methods for lookup/queue/active/completed operations
  - Introduce shared `truncateText` helper in `run-text.ts` to keep RunStore and RunManager consistent

### 12. [DONE] Add RunStateMachine (RunManager PR 3)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 3
**Verification Status:** DONE - 2026-01-15

- **Description:** Create explicit state machine with transition table and guards
- **Files Affected:**
  - Create: `packages/control-plane/src/run-state-machine.ts`
  - `packages/control-plane/src/run-manager.ts`
  - Create: `packages/control-plane/src/tests/run-state-machine.test.ts`
- **Dependencies:** Item 11 (RunStore)
- **Details:**
  - Define states: queued, launched, injecting, running, awaiting_permission, completed, failed, cancelled
  - Define allowed transitions and explicit invalid-transition handling
  - Make terminal states absorbing
  - Route all `setStatus()` calls through machine with invalid-transition logging
  - Add focused state-machine tests to lock lifecycle invariants

### 13. [DONE] Extract RunStarter (RunManager PR 4)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 4
**Verification Status:** DONE - 2026-01-15

- **Description:** Move `startRun()` body to dedicated module
- **Files Affected:**
  - Create: `packages/control-plane/src/run-starter.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Item 12 (RunStateMachine)
- **Details:**
  - Gateway connectivity checks
  - Project existence validation
  - Session ensureStarted (ledger logging preserved)
  - Prompt composition
  - sendUserPrompt
  - RunManager now handles status transitions + event emission around starter

### 14. [DONE] Extract AgentSpacesPreparer + PromptComposer (RunManager PR 5)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 5
**Verification Status:** DONE - 2026-01-15

- **Description:** Separate agent spaces materialization and prompt assembly
- **Files Affected:**
  - Create: `packages/control-plane/src/agent-spaces-preparer.ts`
  - Create: `packages/control-plane/src/prompt-composer.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** None (extracted directly inside RunManager ahead of RunStarter split)
 - **Details:**
  - `RunManager.startRun()` now delegates agent-space materialization/injections to AgentSpacesPreparer
  - Prompt patching + injection merging moved into PromptComposer
  - AgentSpacesPreparer now runs when either `agentSpaces` or `aspTarget` is configured

### 15. [DONE] Extract Hook Handler + Tool Formatter (RunManager PR 6)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 6
**Verification Status:** DONE - 2026-01-15

- **Description:** Separate hook handling and tool output formatting
- **Files Affected:**
  - Create: `packages/control-plane/src/tool-output-formatter.ts`
  - Create: `packages/control-plane/src/hook-event-handler.ts`
  - `packages/control-plane/src/run-manager.ts`
- **Dependencies:** Item 12 (RunStateMachine)
- **Details:**
  - Fix Write/Edit formatting lying on failure (only pretty format when !isError)
  - `onHookEvent()` is now a thin adapter and delegates to HookEventHandler

### 16. [DONE] Extract RunCompleter (RunManager PR 7)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 7
**Verification Status:** DONE - 2026-01-15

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

### 17. [DONE] Break Up wrkq-router.ts (~3920 LOC)
**Spec Reference:** Item 4
**Verification Status:** VERIFIED - Split into feature modules + shared helpers

- **Description:** Split megafile into feature modules
- **Files Affected:**
  - `packages/control-plane/src/wrkq-router.ts`
  - `packages/control-plane/src/wrkq-router/shared.ts`
  - `packages/control-plane/src/wrkq-router/*.ts` (projects, containers, tasks, triage, comments, relations, actors, sync, metrics, cross-project)
  - `scripts/check-file-size.mjs`
  - `package.json` (lint hook)
- **Notes:**
  - Route definitions now live in feature modules; shared parsing/validation/helpers live in `shared.ts`
  - Added file-size guard to keep `wrkq-router.ts` thin

### 18. [DONE] Break Up admin-router.ts (~1824 LOC)
**Spec Reference:** Item 4
**Verification Status:** VERIFIED - Split into feature modules + shared helpers

- **Description:** Split admin router into feature modules
- **Files Affected:**
  - `packages/control-plane/src/admin-router.ts`
  - `packages/control-plane/src/admin-router/shared.ts`
  - `packages/control-plane/src/admin-router/*.ts` (projects, project-code, materializer, bindings, sessions, gateways, runs, status, recordings, session-outputs, media)
  - `scripts/check-file-size.mjs`
- **Notes:**
  - Route definitions now live in feature modules; shared parsing/validation/helpers live in `shared.ts`
  - Added file-size guard for admin router entrypoint

### 19. [DONE] Break Up gateway-discord/src/index.ts (~1312 LOC)
**Spec Reference:** Item 4
**Verification Status:** VERIFIED - split into focused modules

- **Description:** Split Discord gateway into focused modules (config, Consul lookup, Discord client wiring, rendering, event handling)
- **Files Affected:**
  - `packages/gateway-discord/src/index.ts`
  - `packages/gateway-discord/src/app.ts`
  - `packages/gateway-discord/src/attachments.ts`
  - `packages/gateway-discord/src/bindings.ts`
  - `packages/gateway-discord/src/config.ts`
  - `packages/gateway-discord/src/consul.ts`
  - `packages/gateway-discord/src/discord-errors.ts`
  - `packages/gateway-discord/src/discord-render.ts`
  - `scripts/check-file-size.mjs`
- **Notes:**
  - Entry point now delegates to `app.ts`
  - Consul/config handling, bindings, attachments, error handling, and render helper moved to separate modules
  - Added file-size guard for `gateway-discord/src/index.ts`

---

## Low Priority (Cleanup and Hygiene)

### 20. [DONE] Migrate to Bun Package Manager
**Spec Reference:** Item 10
**Verification Status:** VERIFIED - bun.lock generated, npm/pnpm lockfiles removed

- **Description:** Consolidate on bun, remove conflicting lockfiles
- **Files Affected:**
  - Delete: `package-lock.json`
  - Delete: `pnpm-lock.yaml`
  - Create: `bun.lock`
  - Update: `package.json` (scripts + packageManager)
  - Update: `packages/control-plane/package.json` (agent-spaces path fix for bun install)
  - Update: `Justfile`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and docs/smoke scripts to use bun commands
  - Update: `scripts/check-file-size.mjs` (no change needed beyond existing rules)
- **User Note:** Still publish to npmjs, assume users have bun installed

### 21. [DONE] Fix Admin UI God Components
**Spec Reference:** Item 8
**Verification Status:** DONE - 2026-01-15

- **Description:** Split ProjectDetail.tsx and SessionDetail.tsx into tab/panel modules and move data fetching to React Query.
- **Files Affected:**
  - `packages/admin-ui/src/views/ProjectDetail.tsx`
  - `packages/admin-ui/src/views/SessionDetail.tsx`
  - `packages/admin-ui/src/views/project-detail/*`
  - `packages/admin-ui/src/views/session-detail/*`
  - `packages/admin-ui/src/hooks/useApiQuery.ts`
  - `packages/admin-ui/src/main.tsx`
  - `packages/admin-ui/package.json`
  - `scripts/check-file-size.mjs`
- **Notes:**
  - Added `@tanstack/react-query` + QueryClientProvider; new `useApiQuery` hook with auth handling
  - Tab content extracted into dedicated components (sessions, bindings, code, settings, events, runs, control panels)
  - Added file-size guard for ProjectDetail + SessionDetail (400 lines max)

### 22. [DONE] Fix Runtime Validation (Zod Issues)
**Spec Reference:** Item 7
**Verification Status:** DONE - 2026-01-15

- **Description:** Stop using raw `req.body` after Zod validation, fix `.passthrough()` usage
- **Files Affected:**
  - `packages/control-plane/src/admin-router.ts`
  - `packages/admin-ui/src/lib/api-client.ts`
  - `packages/admin-ui/src/lib/api-schemas.ts`
  - `packages/admin-ui/package.json`
- **Dependencies:** None (can be done before or after router breakup)
- **Details:**
  - Use discriminated unions for sessionBackend, permission policy
  - Use `parseResult.data` consistently
  - Add client-side runtime validation (api schemas + fetch wrapper)
  - Align `/admin/status` payload with admin UI expectations (serverTime/uptime/stateDir/version)
  - Fix admin-ui binding create payload to match `{ binding: ... }` server schema

### 23. [DONE] Remove Project-Level Run Fallback (RunManager PR 8)
**Spec Reference:** Item 6 / runmanager-refactor.md PR 8
**Verification Status:** DONE - 2026-01-15

- **Description:** Deprecate `getActiveRun(projectId)` for mutations
- **Files Affected:**
  - `packages/control-plane/src/run-manager.ts`
  - `packages/control-plane/src/permission-manager.ts`
  - `packages/control-plane/src/hook-event-bus.ts`
- **Dependencies:** Items 11-16 (Full RunManager refactor)
- **Details:**
  - Require either `runId` or `sessionId` to mutate a run
  - Remove project-level fallback in permission decisions and hook routing
  - Keep `getActiveRun(projectId)` only for legacy UI/status calls

---

## Dependency Graph

```
Critical (No Dependencies)
  |
  +-- [1] Purge Leaked Secrets (DONE)
  +-- [2] Fix Cancellation Bug (DONE)
  +-- [3] Fix Hook Routing Bug (DONE)
  +-- [4] Fix WRKQ Signal Bug (DONE)
  |
High (Foundation)
  |
  +-- [5] Auth Middleware (DONE)
  +-- [6] Naming Convention (DONE)
  +-- [7] Delete File Storage (DONE)
  +-- [8] Agent Spaces Integration Cleanup (DONE)
  +-- [9] Fix Sync Logger (DONE)
  +-- [10] Fix Sync Discord (DONE)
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
              |
              v
           [8] Agent Spaces Integration Cleanup

  [12] --> [15] Hook Handler + Tool Formatter
              |
              v
           [16] RunCompleter
  |
Medium (Router Breakup)
  |
  [5] --> [17] Break up wrkq-router (DONE)
  [5] --> [18] Break up admin-router (DONE)
  [19] Break up gateway-discord (DONE)
  |
Low (Final Cleanup)
  |
  [11-16] --> [23] Remove Project-Level Fallback
  [22] Fix Zod Validation (DONE)
```

---

## Known Test Issues

### Critical Test Infrastructure Problems

1. **Timing-sensitive test:** `tests/integration/session-events-replay-on-connect.test.js:276-280`
   - Has runtime skip pattern due to mock backend timing issue
   - Uses early-return skip pattern that may mask failures
   - Still present as of 2026-01-15; should be stabilized as part of test infrastructure improvements

2. **Hardcoded delays:** Many instances of `delay()` calls in test files (still present)
   - Indicates potential test flakiness
   - Tests may pass/fail inconsistently based on machine speed
   - Should be replaced with proper async waiting patterns

3. **Deprecated method signatures:** 7 deprecated method signatures found in repository interfaces
   - May cause confusion or maintenance issues
   - Should be removed or updated during relevant refactoring

---

## Package Version Conflicts to Resolve

During bun migration (Item 20), resolve these conflicts:

| Package | Conflict |
|---------|----------|
| React | admin-ui: 19.2.0, gateway-terminal: 18.3.1 |
| @anthropic-ai/claude-agent-sdk | session-agent-sdk: 0.1.72, sidecar: 0.1.21 |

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

- [x] All Critical items complete (Items 1, 2, 3, 4)
- [ ] `run-manager.ts` reduced from ~1793 LOC to <400 LOC (currently ~1049 LOC)
- [x] All status changes go through single transition function
- [x] Cancel is correct and idempotent
- [x] Hooks cannot update wrong session/run
- [ ] No sync blocking on hot paths (Items 9, 10) — remaining sync I/O exists in media file writes and session log recovery
- [x] Single package manager (bun) - Item 20
- [x] Single naming convention (CP_*) - Item 6
- [x] No file-based storage implementations - Item 7
- [x] Auth middleware centralized (78+ manual checks eliminated) - Item 5
- [x] Router/gateway files under 500 LOC each - Items 17, 18, 19
- [ ] Test infrastructure stabilized (reduce hardcoded delays)
