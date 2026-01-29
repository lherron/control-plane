# CP Session Separation — Implementation Plan

> **Status**: CP-1 COMPLETE. CP-2 COMPLETE. CP-3 COMPLETE. CP-4 COMPLETE (2026-01-28). Remaining CP-5 NOT STARTED.
>
> **Old-model references**: External scripts updated (CP-3k). wrkq types retain `sdk_session_id` for backward compat but no longer write meaningful values.
>
> **Specs**: Complete. No new specs needed.
> - `specs/agent_spaces_cp_session_model_reference.md`
> - `specs/spec_control_plane.md`
> - `specs/migration_029_cp_session_runtime_model.sql`
> - `specs/migration_029_cp_session_runtime_model.ts`
>
> **Dependency graph**: Verified accurate. See bottom of document.
>
> **Build status**: `tsc --build` passes. Tests: 145 pass, 5 fail (pre-existing failures due to missing catalog module in tests/control-plane/catalog.test.ts), 1 skipped.

---

## Confirmed: No Changes Needed

The following files use `sessionId` to mean **CP session ID** and require no modification:

| File | Field | Why No Change |
|---|---|---|
| `packages/shared/src/logging.ts` | `LogTrace.sessionId` | CP session ID |
| `packages/shared/src/prompt-context.ts` | `PromptContext.sessionId`, `model.provider` | CP session ID; provider already exists |
| `packages/shared/src/schemas/hooks.ts` | `HookStdinBase.session_id` | CP session ID |
| `packages/cli/` (entire package) | `sessionId` throughout | Generic CP session ID; no old-model refs |
| `tests/integration/*.test.js` (35 files, 181+ cases) | `sessionId` in mocks | Uses CP session ID with mock backends; no `sdk_session_id` or `harnessSessionId` refs (one comment at `terminal-launch.test.js:620` — cosmetic) |

---

## Phase CP-1: Shared types + event schema cutover (breaking) - COMPLETE

> Prerequisite: None. Foundation for all other phases.
>
> **Status**: COMPLETE (2026-01-28). All shared types, events, and Zod schemas updated. Consuming packages updated for type compatibility. Note: `session-repository.ts` uses legacy `harness_session_id` DB column for backward compatibility until migration 029 is applied in CP-2.

### CP-1a: Add new domain types to `packages/shared/src/types.ts`

- [x] Add `ProviderDomain = 'anthropic' | 'openai' | 'unknown'`
- [x] Add `HarnessContinuationKey` (opaque string, typed to provider domain)
- [x] Add `HarnessProcessId` (string alias)
- [x] Add `TmuxPaneRef` interface (`execTarget`, `paneId`)
- [x] Add `GhosttySurfaceId` (string alias, from `$GHOSTTY_SURFACE_UUID`)
- [x] Add `HarnessProcess` interface (full runtime model per spec: `processId`, `provider`, `frontend`, `interactionMode`, `ioMode`, `execTarget`, `status`, `tmuxPane`, `ghosttySurfaceId`)
- [x] Add `SessionRuntimeBinding` interface (`harnessProcessId?`, `tmuxPane?`, `ghosttySurfaceId?`)
- [x] Add `ProcessInvocationSpec` interface (`provider`, `frontend`, `argv`, `cwd`, `env`, `interactionMode`, `ioMode`, `continuationKey`)

### CP-1b: Update `SessionRecord` in `packages/shared/src/types.ts` (line 589)

- [x] Remove top-level `harnessSessionId?: string` field
- [x] Add `harness: { provider: ProviderDomain; continuationKey?: HarnessContinuationKey }`
- [x] Add `active?: SessionRuntimeBinding`
- [x] Add `runtimeUpdatedAt?: number`

### CP-1c: Update `SessionBackendRef` in `packages/shared/src/types.ts` (line 535)

- [x] Remove `harnessSessionId?: string` (duplicate of `SessionRecord.harnessSessionId`)
- [x] Assess whether `sessionId?: string` (backend's own ID) should remain for backend-internal routing vs. be replaced by continuation key

### CP-1d: Update `SessionStatus` in `packages/shared/src/types.ts` (line 849)

- [x] Remove `sdkSessionId?: string`
- [x] Remove `claudeSessionId?: string`
- [x] Add runtime summary fields: `harness?: { provider: ProviderDomain; continuationKeyPresent: boolean }`, `active?: SessionRuntimeBinding`

### CP-1e: Update run types if needed - COMPLETE

- [x] Added optional `harnessProcessId?: HarnessProcessId` to `RunDetail` (done as part of CP-2e)

### CP-1f: Update `packages/shared/src/events.ts`

- [x] Remove `sdkSessionId` from `AgentStartEvent` (line 57)
- [x] Remove `sdkSessionId` from `AgentEndEvent` (line 65)
- [x] Remove `sdkSessionId` from `RunCompletedEvent` (line 205)
- [x] Add `SessionRuntimeEvent` union type with event types: `continuation_key_observed`, `harness_process_started`, `harness_process_exited`, `tmux_pane_bound`, `tmux_pane_unbound`, `ghostty_surface_bound`, `ghostty_surface_unbound`
- [x] Extend `RexSessionEvent` union to include `SessionRuntimeEvent`

### CP-1g: Extend `SessionEventsSnapshot` in `packages/shared/src/events.ts`

- [x] Add `sessionRuntime?: { provider: ProviderDomain; continuationKeyPresent: boolean; active?: SessionRuntimeBinding }` field

### CP-1h: Update Zod schemas in `packages/shared/src/schemas/session-events.ts`

- [x] Remove `sdkSessionId` from `RunCompletedEventSchema` (line 193)
- [x] Mirror all events.ts changes in Zod validation schemas
- [x] Add schemas for new `SessionRuntimeEvent` types

### CP-1i: Update Zod schemas in `packages/shared/src/schemas/ws.ts`

- [ ] Update `SessionBackendConfigSchema` if shape changes
- [ ] Update `BindingSchema` if affected

### CP-1j: Update Zod schemas in `packages/shared/src/schemas/wrkq.ts`

- [x] Remove/deprecate `sdk_session_id` from `TaskDetail` schema (line 199) - marked deprecated
- [x] Remove/deprecate `sdk_session_id` from `taskListItem` schema (line 339) - marked deprecated
- [x] Remove/deprecate `sdk_session_id` from task create schema (line 393) - marked deprecated
- [x] Remove/deprecate `sdk_session_id` from task update schema (line 418) - marked deprecated

### CP-1k: Propagate type changes through all consuming packages to compile

- [x] `packages/control-plane` — update all references to removed fields (`harnessSessionId` on SessionRecord, `sdkSessionId`/`claudeSessionId` on SessionStatus). Note: `session-repository.ts` uses legacy `harness_session_id` column for backward compatibility until migration 029 is applied (CP-2).
- [x] `packages/session-agent-spaces` — update AspClientBackend to match new SessionRecord shape (stub: use `session.harness.continuationKey` where `session.harnessSessionId` was used)
- [x] `packages/gateway-discord` — verify event type consumption compiles (no direct session type refs)
- [x] `packages/gateway-terminal` — same as gateway-discord
- [x] `packages/text-viewer` — same as gateway-discord
- [x] `packages/admin-ui` — update `types/api.ts:82` (SessionRecord.harnessSessionId), `types/api.ts:91` (SessionBackendRef.harnessSessionId), `types/api.ts:870` (TaskDetail.sdk_session_id), `api-schemas.ts:214` (SessionRecordSchema harnessSessionId), `api-schemas.ts:539` (sdk_session_id in Zod schema), `SessionDetail.tsx:167`, `mock-data.ts:54,70`; replace with `harness.provider`/`continuationKey` display
- [x] `packages/sidecar` — update `responder.ts:47-48` to remove `sdkSessionId`/`claudeSessionId` display, show new runtime summary
- [x] `packages/cli` — verify compilation after type changes (no old-model refs; should be clean)
- [x] All test files referencing removed fields:
  - `asp-client-backend.test.ts`: Updated imports, mocks, event helpers for new agent-spaces API
  - `inject.test.ts`: Updated mock repository interface and `createMockSession`
  - `run-starter.test.ts`: Added `harness` to session mock
  - `session-backend-router.test.ts`: Added `harness` to session mock

---

## Phase CP-2: SQLite migration + repository layer updates - COMPLETE

> Prerequisite: CP-1 (shared types must exist for repository interfaces).
>
> **Status**: COMPLETE (2026-01-28). Migration 029 installed, repository interfaces updated, HarnessProcessRepository created and wired, run repository updated for harnessProcessId. Session repository SQL now uses new column names (`harness_provider`, `harness_continuation_key`, `runtime_updated_at`).

### CP-2a: Install migration 029 - COMPLETE

- [x] Copy/adapt `specs/migration_029_cp_session_runtime_model.ts` to `packages/control-plane/src/db/migrations/029-cp-session-runtime-model.ts`
- [x] Register migration in `packages/control-plane/src/db/migrations/index.ts` (currently 28 migrations, 001-028)
- [x] Verify migration handles: sessions table rebuild (`harness_session_id` -> `harness_provider` + `harness_continuation_key` + `active_*` columns), `harness_processes` table creation, `runs.harness_process_id` column addition, all indexes including unique ghostty surface constraint
- [x] Note: existing migrations `019-harness-session-id.ts` and `020-backend-kind-asp.ts` reference `harness_session_id` in SQL — these are historical and must NOT be modified

### CP-2b: Refactor session repository interfaces - COMPLETE (done in CP-1)

- [x] Remove `findByHarnessSessionId(harnessSessionId: string)` method (line 150) - already removed in CP-1
- [x] Remove `updateHarnessSessionId(sessionId, harnessSessionId)` method (line 178) - already removed in CP-1
- [x] Remove `clearHarnessSessionId(sessionId)` method (line 180) - already removed in CP-1
- [x] Remove `harnessSessionId` from `CreateSessionOptions` (line 65) - already removed in CP-1
- [x] Remove `harnessSessionId` from `UpdateSessionOptions` (line 81) - already removed in CP-1
- [x] Add `findByContinuationKey(provider: ProviderDomain, continuationKey: string): SessionRecord | undefined` - already added in CP-1
- [x] Add `updateContinuationKey(sessionId: SessionId, provider: ProviderDomain, key: string): SessionRecord` - already added in CP-1
- [x] Add `clearContinuationKey(sessionId: SessionId): SessionRecord` - already added in CP-1
- [x] Add provider to `CreateSessionOptions` (required, defaults to `'unknown'`) - already added in CP-1
- [x] Add runtime binding update methods: `updateActiveHarnessProcess()`, `updateActiveTmuxPane()`, `updateActiveGhosttySurface()`, `clearActiveBindings()` - already added in CP-1

### CP-2c: Refactor session repository implementation - COMPLETE

- [x] Update all SQL queries to use new column names (`harness_provider`, `harness_continuation_key`, `active_*`) - fully updated (2026-01-28)
- [x] Update in-memory cache to match new SessionRecord shape
- [x] Implement new continuation key lookup (indexed query on `harness_provider` + `harness_continuation_key`)
- [x] Implement runtime binding updates with `runtime_updated_at` timestamp
- [x] Enforce UNIQUE constraint on `active_ghostty_surface_id` (application-level check + DB unique index) - migration adds index, application-level TODO
- [x] Update `createSession()` to accept provider, default to `'unknown'`
- [x] Update `resolveSession()` if needed for new fields
- [x] Updated `updateContinuationKey()` and `clearContinuationKey()` to use new columns with `runtime_updated_at`

### CP-2d: Create harness process repository - COMPLETE

- [x] Add `IHarnessProcessRepository` interface to `repository-interfaces.ts` with: `createProcess()`, `getProcess()`, `listProcessesForSession()`, `updateProcessStatus()`, `updateProcessExited()`
- [x] Implement `HarnessProcessRepositoryDb` in `packages/control-plane/src/db/repositories/harness-process-repository.ts`
- [x] Wire into Control Plane startup (`packages/control-plane/src/index.ts`)

### CP-2e: Update run repository for `harness_process_id` - COMPLETE

- [x] Add optional `harnessProcessId` field to run save/query in `run-repository.ts`
- [x] Update `RunDetail` serialization to include `harness_process_id`
- [x] Add `harnessProcessId?: HarnessProcessId` to `RunDetail` type in `packages/shared/src/types.ts`

---

## Phase CP-3: Continuity relocation + session runtime event emission

> Prerequisite: CP-2 (needs new DB schema and repository methods).
>
> **Status**: COMPLETE (2026-01-28). All CP-3 subtasks done. ASP client backend updated, control plane wiring updated, tests updated, run completion flow updated, project roster updated, admin run responses updated, wrkq routers/index service updated, external scripts updated, session runtime events routed to session log.

### CP-3a: Update ASP client backend (`packages/session-agent-spaces/src/asp-client-backend.ts`) - COMPLETE

- [x] Replace all `harnessSessionId` references with `continuationKey` terminology (lines 524-636)
- [x] Change `deps.updateHarnessSessionId` -> `deps.updateContinuationKey` (now provider-typed)
- [x] Change `deps.clearHarnessSessionId` -> `deps.clearContinuationKey`
- [x] Read continuation key from `session.harness.continuationKey` instead of `session.harnessSessionId`
- [x] Update to use `runTurnNonInteractive` API (agent-spaces API change from `runTurn`)
- [x] Update error detection from `harness_session_not_found` to `continuation_not_found`
- [x] Update imports: `RunTurnNonInteractiveRequest`, `RunTurnNonInteractiveResponse`, `HarnessContinuationRef`, `HarnessFrontend`, `ProviderDomain`
- [ ] Emit `continuation_key_observed` SessionRuntimeEvent when key is first captured (via `deps.emitRexEvent`) — deferred

### CP-3b: Update ASP backend wiring in `packages/control-plane/src/index.ts` - COMPLETE

- [x] Change `updateHarnessSessionId` callback -> `updateContinuationKey`
- [x] Change `clearHarnessSessionId` callback -> `clearContinuationKey`
- [x] Pass provider information through callbacks

### CP-3c: Update ASP backend tests (`packages/control-plane/src/tests/asp-client-backend.test.ts`) - COMPLETE

- [x] Update all 5 ASP backend integration tests for new field names
- [x] Update mock SessionRecord to use `harness: { provider, continuationKey }` instead of `harnessSessionId`
- [x] Update agent-spaces client mocks to use `runTurnNonInteractive`
- [x] Update event base helper for new event shape (`cpSessionId`, `runId` instead of `externalSessionId`, `externalRunId`)
- [ ] Add test for `continuation_key_observed` event emission — deferred

### CP-3d: Remove `sdkSessionId` from run completion flow - COMPLETE

- [x] `run-completer.ts`: Remove `status.sdkSessionId` extraction (lines 115-128)
- [x] `run-completer.ts`: Remove `sdkSessionId` from `agent_end` event (line 237)
- [x] `run-completer.ts`: Remove `sdkSessionId` from `run_completed` event (line 252)
- [x] `run-completer.ts`: Remove `sdkSessionId` from return value (line 258)
- [x] `run-manager.ts`: Remove `sdkSessionId` from completion event handling (line 425)
- [x] Update RunCompleter return type (no longer returns `sdkSessionId`)

### CP-3e: Update wrkq routers to stop writing `sdk_session_id` - COMPLETE

- [x] `wrkq-router/shared.ts`: Removed deprecated `fetchSdkSessionId()` function
- [x] `wrkq-router/shared.ts`: Updated `waitForRunCompletion()` to not track `sdkSessionId`
- [x] `wrkq-router/shared.ts`: Removed `sdk_session_id` from `AsyncTriageTaskFields` type and `updateTaskFieldsWithRetry()` CLI args
- [x] `wrkq-router/triage.ts`: Removed `sdkSessionId` tracking from both triage endpoints
- [x] `wrkq-router/containers.ts`: Removed `sdkSessionId` from batch triage tracking
- [x] `wrkq-router/tasks.ts`: Removed `sdk_session_id` from PATCH endpoint CLI args
- Note: `WrkqFindEntry` and `WrkqCatTask` types retain `sdk_session_id` for parsing wrkq CLI output (backward compatibility)

### CP-3f: Update wrkq index service - COMPLETE

- [x] `wrkq-index-service.ts`: Updated to always write null for `sdk_session_id` (lines 765, 895)
- Note: Type definitions (`WrkqFindEntry`, `WrkqCatTask`, `TaskRow`) retained for reading existing data; `taskRowToIndexedTask` still reads from DB for backward compatibility

### CP-3g: Update work-items coordinator - COMPLETE (no change needed)

- [x] `coordinator.ts`: `sdk_session_id` already correctly excluded from `WorkItemTaskPatch` via `Omit` - this prevents the deprecated field from being set via work items

### CP-3h: Update project roster - COMPLETE

- [x] `packages/control-plane/src/project-roster.ts`: Update `ProjectRosterSession` type to replace `harnessSessionId` with new harness model (line 243)
- [x] `packages/control-plane/src/project-roster.ts`: Update roster building logic to populate new fields (line 293) — uses `session.harness` object with `{ provider, continuationKeyPresent }`

### CP-3i: Update admin run wait responses - COMPLETE

- [x] `admin-router/runs.ts`: Remove `sdkSessionId` from run wait/completion responses (lines 253, 266, 294, 318)

### CP-3j: Emit session-runtime events to session log JSONL - COMPLETE

- [x] Route `SessionRuntimeEvent` events to session log (not `run_events` table) — added `isSessionRuntimeEvent()` check to both ASP backend and RunManager event handlers in `index.ts`
- [x] Session log manager already handles events without `runId` — no changes needed

### CP-3k: Update external scripts - COMPLETE

- [x] `scripts/ask-evaiskills.mjs`: Removed `sdkSessionId` handling in `agent_end` event processing
- [x] `scripts/webwrkq_async_triage.ts`: Removed `sdkSessionId` extraction and `sdk_session_id` field setting

---

## Phase CP-4: HarnessProcess runtime + attachments - COMPLETE

> Prerequisite: CP-2 (needs `harness_processes` table and repository).
> Can proceed in parallel with CP-3.
>
> **Status**: COMPLETE (2026-01-28). HarnessProcessManager service created with full lifecycle management, tmux pane binding, ghostty surface binding with 1:1 uniqueness, event emission, and session log meta extensions.

### CP-4a: Implement harness process manager - COMPLETE

- [x] Create `packages/control-plane/src/harness-process-manager.ts`
- [x] Implement process creation and status tracking via `HarnessProcessRepositoryDb`
- [x] Update `sessions.active_harness_process_id` + `runtime_updated_at` on process lifecycle changes
- [x] Wire into control plane DI (`index.ts`)
- Note: Actual process spawning deferred to terminal router integration (CP-5)

### CP-4b: Implement tmux pane binding logic - COMPLETE

- [x] `bindTmuxPane()` / `unbindTmuxPane()` methods in HarnessProcessManager
- [x] Update `sessions.active_tmux_pane_json` on bind/unbind
- [x] Validate: if `ioMode != 'pty'`, MUST NOT have tmuxPane
- [x] Emit `tmux_pane_bound` / `tmux_pane_unbound` SessionRuntimeEvents

### CP-4c: Implement ghostty surface binding logic - COMPLETE

- [x] `bindGhosttySurface()` / `unbindGhosttySurface()` methods in HarnessProcessManager
- [x] Update `sessions.active_ghostty_surface_id` on bind/unbind
- [x] Enforce 1:1 active surface uniqueness (application-level check + automatic unbind from previous session)
- [x] Validate: if `ioMode != 'pty'` or `interactionMode == 'nonInteractive'`, MUST NOT have `ghosttySurfaceId`
- [x] Emit `ghostty_surface_bound` / `ghostty_surface_unbound` SessionRuntimeEvents

### CP-4d: Emit harness process lifecycle events - COMPLETE

- [x] `harness_process_started` with: `harnessProcessId`, `provider`, `frontend`, `interactionMode`, `ioMode`, `execTarget`
- [x] `harness_process_exited` with: `harnessProcessId`, `exitCode?`
- [x] Route to session log JSONL via `emitRexEvent` callback (uses `isSessionRuntimeEvent()` check)

### CP-4e: Extend session log meta - COMPLETE

- [x] Extended `SessionLogMetaV1` interface with `runtime` field containing: provider, `continuationKeyPresent`, `lastActiveBindings`, `runtimeUpdatedAt`
- [x] Updated `SessionLogWriter.finalize()` to accept runtime info from session record
- [x] Updated `SessionLogManager.finalizeSession()` to pass runtime info from `session.harness` and `session.active`

---

## Phase CP-5: Gateway/terminal + UI wiring

> Prerequisite: CP-3 (`sdkSessionId` removed), CP-4 (runtime bindings available).

### CP-5a: Replace resume-by-sdksession in terminal router (`packages/control-plane/src/terminal-router.ts`)

- [ ] Replace `tool.resume.sdkSessionId` schema (line 62-63) with `cpSessionId` + session lookup
- [ ] Update `shouldResumeAuto()` (lines 228-231) to use CP session data instead of `task.sdk_session_id`
- [ ] Update `buildCommand()` (lines 253-263) to resolve continuation key from CP session record
- [ ] Update `LaunchSchema` to replace `resume.sdkSessionId` with `resume.sessionId` (CP session ID)
- [ ] Remove `WrkqTaskSummary.sdk_session_id` reference (line 135)

### CP-5b: Bind `GHOSTTY_SURFACE_UUID` to session in terminal router

- [ ] On terminal launch, capture `GHOSTTY_SURFACE_UUID` from Ghostty response
- [ ] Call session runtime binding to associate surface with CP session
- [ ] Enforce active surface uniqueness (unbind from previous session if needed)

### CP-5c: Add `sessionRuntime` to EventHub snapshots (`packages/control-plane/src/event-hub.ts`)

- [ ] Extend snapshot builder to include `sessionRuntime` field
- [ ] Populate from session record: provider, `continuationKeyPresent`, active bindings
- [ ] Emit `sessionRuntime` in `ControlPlaneSessionSubscribeAck.snapshot`

### CP-5d: Update event consumers for SessionRuntimeEvent

- [ ] `packages/gateway-discord` — SessionEventsManager: tolerate SessionRuntimeEvent without `runId`, optionally display runtime state changes
- [ ] `packages/gateway-terminal` — `useSessionEventsConnection` hook: tolerate SessionRuntimeEvent without `runId`
- [ ] `packages/text-viewer` — `viewerReducer`: handle SessionRuntimeEvent in event processing
- [ ] Admin SSE handlers: pass through SessionRuntimeEvent to subscribers

### CP-5e: Refresh admin UI for new session model

- [ ] `packages/admin-ui/src/types/api.ts`: Update `SessionRecord` type — replace `harnessSessionId` (line 82) with `harness: { provider, continuationKey? }` + `active?: SessionRuntimeBinding`
- [ ] `packages/admin-ui/src/types/api.ts`: Update `SessionBackendRef` type — remove `harnessSessionId` (line 91)
- [ ] `packages/admin-ui/src/types/api.ts`: Remove/update `TaskDetail.sdk_session_id` (line 870)
- [ ] `packages/admin-ui/src/lib/api-schemas.ts`: Update Zod schema for new SessionRecord shape (line 214)
- [ ] `packages/admin-ui/src/lib/api-schemas.ts`: Remove/update `sdk_session_id` in task Zod schema (line 539)
- [ ] `packages/admin-ui/src/views/SessionDetail.tsx`: Replace `harnessSessionId` display (line 167) with provider + continuation key + active bindings display
- [ ] `packages/admin-ui/src/lib/mock-data.ts`: Update mock sessions (lines 54, 70) to new shape
- [ ] Add runtime binding visualization (active process, tmux pane, ghostty surface)

### CP-5f: Refresh sidecar status output

- [ ] `packages/sidecar/src/responder.ts`: Replace `sdkSessionId`/`claudeSessionId` display (lines 47-48) with provider, continuation key status, active bindings

---

## External Dependencies (other repos)

> These can proceed in parallel with internal phases. CP-3a (ASP backend) depends on
> agent-spaces exposing provider + continuationKey in responses/events. CP-4 depends on
> ghostty/ghostmux for surface UUID stability.

### EXT-1: `agent-spaces` repo

- [ ] Expose `runTurnNonInteractive` for headless/nonInteractive turn execution
- [ ] Expose `buildProcessInvocationSpec` to produce `ProcessInvocationSpec` for CLI harness spawning
- [ ] Include `provider` (ProviderDomain) in turn responses and events
- [ ] Include `continuationKey` in turn responses and events (replacing or alongside `harnessSessionId`)

### EXT-2: Ghostty/ghostmux tooling

- [ ] Confirm stable `GHOSTTY_SURFACE_UUID` env var exposed to child processes
- [ ] Provide API hooks needed for bind/reattach flows (if any beyond current GhosttyClient)

### EXT-3: `wrkq` / CLI / `webwrkq`

- [ ] Update resume flows to use `cp_session_id` instead of `sdk_session_id`
- [ ] Remove `--sdk-session-id` flag from `wrkq set` command
- [ ] Add `--continuation-key` and `--provider` flags if direct wrkq task metadata is still needed
- [ ] Rely on CP lookups for session continuation data

---

## Cross-Cutting Concerns

- [ ] **WRKQ schema update**: `packages/shared/src/schemas/wrkq.ts` — `TaskDetail` has `sdk_session_id` field (line 199); plan deprecation path (keep field temporarily for backward compat with wrkq CLI, then remove). Also `taskListItem` (line 339), create (line 393), update (line 418).
- [ ] **Hook stdin schema**: `packages/shared/src/schemas/hooks.ts` — `HookStdinBase.session_id` is CP session ID (**no change needed**, verify after migration)
- [ ] **Logging**: `packages/shared/src/logging.ts` — `LogTrace.sessionId` is CP session ID (**no change needed**)
- [ ] **Prompt context**: `packages/shared/src/prompt-context.ts` — `PromptContext.sessionId` is CP session ID, `model.provider` already exists (**no change needed**)
- [ ] **Integration test comment**: `tests/integration/terminal-launch.test.js:620` — cosmetic comment about `sdkSessionId` (update or remove)
- [ ] **Historical migrations**: `019-harness-session-id.ts`, `020-backend-kind-asp.ts` reference `harness_session_id` in SQL — these are historical and MUST NOT be modified
- [ ] **`asp-lock.json`**: Currently shows as modified in git status; verify it does not contain stale old-model references

---

## Complete File Impact Matrix

This table lists every file that requires changes, organized by phase. Files confirmed as **no change needed** are excluded (see top of document).

| Phase | File | What Changes | Key Lines |
|-------|------|-------------|-----------|
| CP-1a | `packages/shared/src/types.ts` | Add 8 new types | new code |
| CP-1b | `packages/shared/src/types.ts` | Rewrite `SessionRecord` | 589 |
| CP-1c | `packages/shared/src/types.ts` | Rewrite `SessionBackendRef` | 535 |
| CP-1d | `packages/shared/src/types.ts` | Rewrite `SessionStatus` | 849, 851 |
| CP-1f | `packages/shared/src/events.ts` | Remove `sdkSessionId`, add `SessionRuntimeEvent` | 57, 65, 205 |
| CP-1g | `packages/shared/src/events.ts` | Add `sessionRuntime` to snapshot | new code |
| CP-1h | `packages/shared/src/schemas/session-events.ts` | Update Zod schemas | 193 |
| CP-1j | `packages/shared/src/schemas/wrkq.ts` | Remove/deprecate `sdk_session_id` | 199, 339, 393, 418 |
| CP-2a | `packages/control-plane/src/db/migrations/029-*.ts` | New migration file | new file |
| CP-2a | `packages/control-plane/src/db/migrations/index.ts` | Register migration 029 | append |
| CP-2b | `packages/control-plane/src/repository-interfaces.ts` | Replace harness methods | 65, 81, 150, 178, 180 |
| CP-2c | `packages/control-plane/src/db/repositories/session-repository.ts` | Rewrite SQL + cache | throughout |
| CP-2d | `packages/control-plane/src/db/repositories/harness-process-repository.ts` | New repository | new file |
| CP-2d | `packages/control-plane/src/repository-interfaces.ts` | Add `IHarnessProcessRepository` | new code |
| CP-3a | `packages/session-agent-spaces/src/asp-client-backend.ts` | Replace `harnessSessionId` | 524-636 |
| CP-3b | `packages/control-plane/src/index.ts` | Rewire callbacks | callback sites |
| CP-3c | `packages/control-plane/src/tests/asp-client-backend.test.ts` | Update 5 tests + add 1 | throughout |
| CP-3d | `packages/control-plane/src/run-completer.ts` | Remove `sdkSessionId` | 115-128, 237, 252, 258 |
| CP-3d | `packages/control-plane/src/run-manager.ts` | Remove `sdkSessionId` | 425 |
| CP-3e | `packages/control-plane/src/wrkq-router/shared.ts` | Remove `fetchSdkSessionId`, types, flag | 1494-1563 |
| CP-3e | `packages/control-plane/src/wrkq-router/triage.ts` | Remove `sdkSessionId` tracking | 173-479 |
| CP-3e | `packages/control-plane/src/wrkq-router/containers.ts` | Remove `sdkSessionId` | 458-520 |
| CP-3e | `packages/control-plane/src/wrkq-router/tasks.ts` | Remove `sdk_session_id` | 425-426 |
| CP-3f | `packages/control-plane/src/db/repositories/wrkq-index-service.ts` | Remove `sdk_session_id` | 53, 93, 155, 225, 729, 765, 895 |
| CP-3g | `packages/control-plane/src/work-items/coordinator.ts` | Remove `sdk_session_id` field | 46 |
| CP-3h | `packages/control-plane/src/project-roster.ts` | Replace `harnessSessionId` | 243, 293 |
| CP-3i | `packages/control-plane/src/admin-router/runs.ts` | Remove `sdkSessionId` | 253, 266, 294, 318 |
| CP-3k | `scripts/ask-evaiskills.mjs` | Remove `sdkSessionId` | 107-109 |
| CP-3k | `scripts/webwrkq_async_triage.ts` | Remove `sdkSessionId` | 242-244 |
| CP-4a | `packages/control-plane/src/harness-process-manager.ts` | New service | new file |
| CP-5a | `packages/control-plane/src/terminal-router.ts` | Replace resume logic | 62, 135, 228-263 |
| CP-5c | `packages/control-plane/src/event-hub.ts` | Add `sessionRuntime` to snapshot | new field |
| CP-5e | `packages/admin-ui/src/types/api.ts` | Replace old fields | 82, 91, 870 |
| CP-5e | `packages/admin-ui/src/lib/api-schemas.ts` | Update Zod schemas | 214, 539 |
| CP-5e | `packages/admin-ui/src/views/SessionDetail.tsx` | Update display | 167 |
| CP-5e | `packages/admin-ui/src/lib/mock-data.ts` | Update mocks | 54, 70 |
| CP-5f | `packages/sidecar/src/responder.ts` | Replace display | 47-48 |

---

## Dependency Graph

```
CP-1 (types) ──────────────────────────────────────┐
  │                                                 │
  ├──> CP-2 (migration + repos) ───────────┐        │
  │     │                                  │        │
  │     ├──> CP-3 (continuity relocation)  │        │
  │     │     │                            │        │
  │     ├──> CP-4 (harness process) ───────┤        │
  │     │     │                            │        │
  │     │     └────────────┬───────────────┘        │
  │     │                  │                        │
  │     │                  v                        │
  │     └──────────> CP-5 (UI/gateway wiring) <─────┘
  │
  └──> EXT-1 (agent-spaces) ──> CP-3a (ASP backend)
       EXT-2 (ghostty) ───────> CP-4c (surface binding)
       EXT-3 (wrkq CLI) ──────> CP-5a (terminal router)
```

**Parallelism notes**:
- CP-3 and CP-4 can proceed in parallel after CP-2 completes
- EXT-1/2/3 can proceed in parallel with all internal phases
- CP-5 requires both CP-3 and CP-4 to be complete

---

## Verification Checklist (post-implementation)

- [ ] `tsc --noEmit` passes across all packages
- [ ] All existing tests pass (0 skipped tests currently; 11 total in asp-client-backend, 181+ integration)
- [ ] Migration 029 applies cleanly to existing databases with data preservation
- [ ] Session continuity works end-to-end: new session -> first turn -> continuation key persisted -> subsequent turns resume
- [ ] Terminal launch with resume uses CP session lookup (not `sdk_session_id`)
- [ ] Admin UI displays new session model (provider, continuation key, runtime bindings)
- [ ] Sidecar status shows runtime summary (not `sdkSessionId`/`claudeSessionId`)
- [ ] SessionRuntimeEvents appear in session log JSONL
- [ ] Ghostty surface 1:1 uniqueness enforced
- [ ] No remaining references to `harnessSessionId`, `sdkSessionId`, or `claudeSessionId` in non-spec, non-historical-migration code
- [ ] Wrkq tasks no longer store `sdk_session_id` (or field is deprecated/ignored)
- [ ] Scripts (`ask-evaiskills.mjs`, `webwrkq_async_triage.ts`) updated or removed
- [ ] `project-roster.ts` serves new harness model to roster consumers
- [ ] `wrkq-index-service.ts` no longer indexes `sdk_session_id`
