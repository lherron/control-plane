# Implementation Plan: ASP-CP Refactor

This plan implements the clean separation between Control-Plane (CP) and Agent-Spaces (ASP) per `specs/asp-cp-refactor.md`.

## Status Legend
- [x] Complete
- [~] Partially complete
- [ ] Not started
- Priority: P1 (blocking), P2 (core), P3 (supporting), P4 (cleanup)

---

## Phase 1: ASP Dependency (CLAIMED COMPLETE - VERIFY WITH AGENT-SPACES TEAM)

**Status:** Claimed complete by agent-spaces repo. Verify implementation before proceeding with Phase 4.

- [x] **P1: ASP delivers public client interface** - `agent-spaces` repo
  - [x] Publish `createAgentSpacesClient()` at `packages/agent-spaces/src/client.ts`
  - [x] Implement `runTurn()` with `AgentEvent` stream, `harnessSessionId` return
  - [x] Implement `resolve()` for SpaceSpec validation
  - [x] Implement `describe()` for names-only inventory (hooks/skills/tools)
  - [x] Implement `getHarnessCapabilities()` returning harness IDs and models
  - [x] Support `SpaceSpec` with `targetName + targetDir` or `spaces[]`
  - [x] Accept `aspHome`, `env`, `cwd`, `attachments` on `runTurn`
  - [x] Emit `AgentEvent` with `seq`, `ts`, `harnessSessionId`
  - [x] Auto-approve permissions (no interactive callback)
  - [x] Map error codes: `resolve_failed`, `harness_session_not_found`, `model_not_supported`

**Verification needed:** CP team should verify that `createAgentSpacesClient` is exported and functional before starting Phase 4.

---

## Phase 2: CP Data Model Alignment (IN PROGRESS)

### 2.1 Replace SessionBackendKind with Harness+Model (COMPLETE)

- [x] **P1: Update `SessionBackendKind` type** - `packages/shared/src/types.ts`
  - Changed from `'agent-sdk' | 'agent-sdk-session' | 'mock' | 'playback' | 'pi'` to `'asp' | 'mock' | 'playback'`
  - Added helper types: `AspHarnessId`, `LegacySessionBackendKind`, and `mapLegacyBackendToAsp` function
  - Updated ~30 files that referenced the old types

- [x] **P1: Update `SessionBackendConfig` discriminated union** - `packages/shared/src/types.ts`
  - Simplified from 5 discriminated variants to 3:
    - `{ kind: 'asp'; harness: string; model?: string }`
    - `{ kind: 'mock' }`
    - `{ kind: 'playback'; ... }`
  - Removed harness-specific model enums
  - Removed `systemPrompt` field (ASP handles it internally)

- [x] **P1: Database migration for backend_kind** - Created migration `020-backend-kind-asp.ts`
  - Updated backend_kind constraint to allow 'asp' | 'mock' | 'playback'
  - Migrates legacy values ('agent-sdk', 'agent-sdk-session', 'pi') to 'asp'

- [x] **P2: Updated integration tests** - `packages/control-plane/src/tests/integration/materialized-dev-loop.test.ts`
  - Updated to use new config format with `{ kind: 'asp', harness: 'agent-sdk' }`

- [x] **P2: Add `harnessSessionId` to `SessionRecord`** - `packages/shared/src/types.ts`
  - Added `harnessSessionId?: string` field (ASP's opaque session continuity key)

- [x] **P2: Add `harnessSessionId` to `SessionBackendRef`** - `packages/shared/src/types.ts`
  - Added `harnessSessionId?: string` field

- [x] **P1: Add `harnessSessionId` column to database** - Created migration `019-harness-session-id.ts`
  - Added `harness_session_id TEXT` column to sessions table

### 2.2 Simplify aspTarget Config (COMPLETE)

- [x] **P2: Change `aspTarget` structure in `ProjectConfig`** - `packages/shared/src/types.ts:489-494`
  - Changed from `{ projectPath: string; target: string }` to `{ targetName: string }`
  - `targetDir` is now derived from `project.rootDir` at usage sites
  - Created migration `021-asp-target-simplify.ts` to convert existing database records
  - Updated schemas in `admin-router/shared.ts` and `admin-ui/api-schemas.ts`
  - Updated `agent-config-resolver.ts` and `agent-spaces-integration.ts`
  - Updated all related tests

- [x] **P3: Update `RoleAgentConfig.aspTarget`** - `packages/shared/src/types.ts:748-755`
  - Current: `aspTarget?: string` (already simplified - just targetName)
  - Status: Already correct per spec

### 2.3 Simplify Agent Spaces Config

- [x] **P3: Remove cache/refresh flags from `AgentSpacesConfig`** - `packages/control-plane/src/config.ts`
  - Removed `materializeTtlMs`, `fetchRegistry`, `refresh`, and registry/lock settings
  - Kept `aspHome` only (per spec, caching is ASP-internal)

---

## Phase 3: Remove CP-Side Materialization (IN PROGRESS)

### 3.1 Delete AgentSpacesService

- [x] **P1: Delete `AgentSpacesService` class** - `packages/control-plane/src/agent-spaces-integration.ts` (481 lines)
  - This class does CP-side materialization via `spaces-config`/`spaces-execution`
  - All materialization must move to ASP's `runTurn` / `resolve` / `describe`

### 3.2 Delete AgentSpacesPreparer

- [x] **P1: Delete `AgentSpacesPreparer` class** - `packages/control-plane/src/agent-spaces-preparer.ts` (246 lines)
  - This prepares skills/plugins before runs; ASP now handles this internally
  - Remove from `RunStarter` dependency

- [x] **P1: Delete `AgentSpacesPreparer` tests** - `packages/control-plane/src/tests/agent-spaces-preparer.test.ts`

### 3.3 Update RunStarter

- [x] **P1: Remove `AgentSpacesPreparer` from `RunStarter`** - `packages/control-plane/src/run-starter.ts:11,34,63-70`
  - Delete `agentSpacesPreparer` dependency
  - Delete `agentSpaceSkills` parameter to `promptComposer.compose()`
  - The new ASP client handles skill injection internally

### 3.4 Update PromptComposer

- [x] **P2: Remove agent space skill injection from `PromptComposer`** - `packages/control-plane/src/prompt-composer.ts:32-36,56-57,63-69`
  - Remove `agentSpaceSkills?: AgentSpaceSkill[]` parameter
  - Remove skill markdown concatenation to prompt
  - **Update (2026-01-17):** Removed runtime injection support entirely with InjectionRegistry deletion

- [x] **P3: Evaluate `InjectionRegistry` fate** - `packages/control-plane/src/injection-registry.ts` (180 lines)
  - **Decision (2026-01-17):** Deleted InjectionRegistry and injection endpoints; CP no longer supports runtime skill/hook/tool injection.

### 3.5 Remove spaces-config/spaces-execution Imports

- [x] **P1: Remove `spaces-config` import** - `packages/control-plane/src/agent-spaces-integration.ts:18-27`
- [x] **P1: Remove `spaces-execution` import** - `packages/control-plane/src/agent-spaces-integration.ts:28`
- [~] **P2: Audit and remove from other CP files** - Check all files in grep results
  - Removed legacy agent-sdk/pi implementations and adapters from `packages/session-agent-spaces/src/...`
  - Removed sidecar master session SDK (`packages/sidecar/src/master/master-session-sdk.ts`)
  - Remaining imports in deprecated packages (not in build): `packages/session-agent-sdk/src/*`, `packages/session-pi/src/*`

Remaining `spaces-config` / `spaces-execution` imports to clean:
- `packages/session-agent-sdk/src/*`
- `packages/session-pi/src/*`

---

## Phase 4: Rebuild session-agent-spaces as ASP Adapter (IN PROGRESS)

### 4.1 Create New ASP Client Wrapper

- [x] **P1: Add `createAgentSpacesClient` usage** - `packages/session-agent-spaces/src/asp-client-backend.ts`
  - Added `agent-spaces` dependency to root `package.json` and `packages/session-agent-spaces/package.json`
  - Import `createAgentSpacesClient` from `agent-spaces` package
  - Created `AspClientBackend` class that wraps the ASP client

- [x] **P1: Wire up AspClientBackend to control-plane startup** - `packages/control-plane/src/index.ts`
  - Removed `CP_USE_ASP_CLIENT` feature flag; AspClientBackend is now default for `asp` sessions
  - Simplified control-plane config to keep only `aspHome`
  - Created `createAspClientBackend()` factory with all dependencies wired
  - Logs which backend is being used at startup

- [x] **P1: Implement ASP-backed session backend** - New file `asp-client-backend.ts`
  - Created `AspClientBackend` class implementing `SessionBackend` interface
  - Uses `client.runTurn()` with all required parameters:
    - `externalSessionId` = CP's `sessionId` (or projectId as fallback)
    - `externalRunId` = CP's `runId`
    - `spec` = built from project's `aspTarget` or `agentSpaces`
    - `harness` = from session/project config (default: 'agent-sdk')
    - `model` = from session/project config
    - `harnessSessionId` = from `SessionRecord.harnessSessionId` (if resuming)
    - `cwd` = `project.rootDir`
    - `aspHome` = from config
    - `attachments` = converted from AttachmentRef to absolute paths
    - `callbacks.onEvent` = forwards to CP event system via `emitRexEvent`

### 4.2 Build SpaceSpec from Config

- [x] **P2: Implement SpaceSpec builder** - `packages/session-agent-spaces/src/asp-client-backend.ts:162-182`
  - Implemented `buildSpaceSpec()` function
  - If `project.aspTarget`: `{ target: { targetName, targetDir: project.rootDir } }`
  - Else if `project.agentSpaces`: `{ spaces: [...] }`
  - Else: returns `null` (no space configuration)

### 4.3 Persist harnessSessionId

- [x] **P1: Store `harnessSessionId` after first successful turn**
  - Implemented in `sendUserPrompt()` via `updateHarnessSessionId` callback
  - Captures `harnessSessionId` from ASP events and runTurn response
  - Caller provides `updateHarnessSessionId` dependency for persistence

- [x] **P1: Include `harnessSessionId` on subsequent turns**
  - Reads `harnessSessionId` from `SessionRecord` before calling `runTurn`
  - Passes as `harnessSessionId` parameter to resume same harness session

### 4.4 Cache and Validate Harness Capabilities (COMPLETE)

- [x] **P2: Call `getHarnessCapabilities()` at startup**
  - Added `getCapabilities()` method to `AspClientBackend` that lazily fetches and caches capabilities
  - Thread-safe caching prevents concurrent initialization issues
  - Added `validateHarnessModel()` method to check harness+model combinations before `runTurn`

- [x] **P2: Handle `model_not_supported` error**
  - Validates harness+model before calling `runTurn`
  - Emits `run_failed` event with `model_not_supported` error code
  - Error message includes available harnesses and models for the selected harness

### 4.5 Retire Old Backend Routing

- [x] **P2: Remove internal harness routing in `AgentSpacesBackend`** - `packages/session-agent-spaces/src/agent-spaces-backend.ts`
  - Deleted legacy agent-sdk/pi backends and `AgentSpacesBackend` from `packages/session-agent-spaces/src`
  - `AspClientBackend` is the only exported session backend now

- [ ] **P3: Evaluate keeping playback/mock backends** - `packages/session-agent-spaces/src/...`
  - **Decision (2026-01-17):** Keep playback/mock backends to support session replay and testing.

---

## Phase 5: Event Bridge (AgentEvent to RexSessionEvent) (IN PROGRESS)

### 5.1 Create Event Adapter

- [x] **P1: Implement `AgentEvent -> RexSessionEvent` adapter for ASP client**
  - **NEW:** `mapAspEventToRexEvent()` in `packages/session-agent-spaces/src/asp-client-backend.ts:34-145`
  - Maps ASP client's AgentEvent types to Rex's RexSessionEvent types:
    - `state` (running) -> `notice` (info)
    - `state` (error) -> `notice` (error)
    - `message` (user/assistant) -> `message_start` + `message_end`
    - `message_delta` -> `message_update` (textDelta)
    - `tool_call` -> `tool_execution_start`
    - `tool_result` -> `tool_execution_end`
    - `log` -> `notice`
    - `complete` (success) -> `run_completed`
    - `complete` (failure) -> `run_failed`

- [~] **P1: Existing Pi event adapter** (legacy-only)
  - Removed from `packages/session-agent-spaces/src/pi/event-adapter.ts` (deleted)
  - Remaining in deprecated `packages/session-pi/src/event-adapter.ts`
  - Event types mapped for Pi's schema:
    - `agent_start` -> `agent_start`
    - `agent_end` -> `agent_end`
    - `turn_start` -> `turn_start`
    - `turn_end` -> `turn_end`
    - `message_start` -> `message_start`
    - `message_update` -> `message_update`
    - `message_end` -> `message_end`
    - `tool_execution_start` -> `tool_execution_start`
    - `tool_execution_update` -> `tool_execution_update`
    - `tool_execution_end` -> `tool_execution_end`
    - `auto_compaction_*` -> `notice`
    - `auto_retry_*` -> `notice`

### 5.2 Update Run Completion

- [x] **P1: Complete runs from `complete` event** - `packages/session-agent-spaces/src/asp-client-backend.ts`
  - ASP client's `complete` event is now mapped to `run_completed` or `run_failed` in `mapAspEventToRexEvent()`
  - On `result.success: true`: emits `run_completed` with `finalOutput`
  - On `result.success: false`: emits `run_failed` with error code and message
  - Events are forwarded to EventHub via `emitRexEvent`

### 5.3 Evaluate Hook Event Infrastructure

- [x] **P3: Assess `HookEventBus` / `HookEventHandler` necessity**
  - `packages/control-plane/src/hook-event-handler.ts` (231 lines)
  - ASP now emits tool events directly via `AgentEvent`
  - **Decision (2026-01-17):** Hooks are restricted to terminal (`cp_run_id`/`cp_terminal_id`) and playback runs.
  - Hook ingress now drops non-terminal/non-playback hooks.

---

## Phase 6: Session Serialization and Continuity (PARTIALLY COMPLETE)

### 6.1 Enforce Turn Serialization

- [x] **P2: Verify run queue blocks parallel turns per session**
  - Run queue EXISTS in `RunManager` with per-session serialization
  - CP must not dispatch parallel `runTurn` calls for same `harnessSessionId`

- [x] **P2: Remove any bypass paths**
  - Hook runs, terminal flows, etc. must respect serialization
  - Audit all run entry points
  - **Finding (2026-01-17):** Terminal-launched runs activated via `cp_run_id` could overwrite an existing active run.
  - **Fix (2026-01-17):** Preempt active run on terminal activation and mark it failed to enforce serialization.
  - **Audit (2026-01-17):** Reviewed run entry points (enqueue, hook runs, terminal activation). No other parallel paths found.

### 6.2 Handle harness_session_not_found (COMPLETE)

- [x] **P2: Implement error handling for stale sessions**
  - Implemented in `AspClientBackend.executeWithRetry()`
  - On `harness_session_not_found` error:
    - Clears `harnessSessionId` via `clearHarnessSessionId()` callback
    - Emits `notice` event with warning message
    - Retries `runTurn` without `harnessSessionId` to create new session
  - Added `clearHarnessSessionId()` method to `ISessionRepository` interface
  - Implemented `clearHarnessSessionId()` in `SessionRepositoryDb`
  - Wired up callback in control-plane `index.ts`

---

## Phase 7: Attachments and Env Passthrough (NOT STARTED)

### 7.1 Attachment Pipeline

- [x] **P3: Implement attachment download/storage**
  - Added `resolveAttachmentRefs()` to download gateway URLs into `stateDir/media/attachments/<runId>`
  - RunStarter now resolves attachments before calling the session backend
  - ASP path receives absolute file paths via existing AttachmentRef->path conversion

- [x] **P3: Update `AttachmentRef` handling**
  - Resolve `url` attachments into local files and pass absolute paths to ASP

### 7.2 Env Passthrough

- [x] **P3: Pass env unchanged to ASP**
  - Added `env` passthrough from `GatewaySessionInput` → `NormalizedInput` → `RunStarter` → session backend
  - `AspClientBackend` forwards `env` to `runTurn` without interpretation

---

## Phase 8: Admin UI and API Updates (IN PROGRESS)

### 8.1 Harness Capabilities Endpoint

- [x] **P2: Add `/admin/harness-capabilities` endpoint**
  - Implemented in `packages/control-plane/src/admin-router/asp.ts`
  - Proxies `getHarnessCapabilities()` from ASP client
  - Returns available harnesses and models

### 8.2 Resolve and Describe Endpoints

- [x] **P3: Add `/admin/asp/resolve` endpoint**
  - Implemented in `packages/control-plane/src/admin-router/asp.ts`
  - Proxies `resolve()` for SpaceSpec validation

- [x] **P3: Add `/admin/asp/describe` endpoint**
  - Implemented in `packages/control-plane/src/admin-router/asp.ts`
  - Proxies `describe()` for inventory inspection

### 8.3 Update Session Views

- [x] **P2: Display `harnessSessionId` in session detail** - Admin UI
  - Added to `packages/admin-ui/src/views/SessionDetail.tsx`
  - Shows harness session ID alongside backend info

- [x] **P3: Update harness/model selection UI** - Admin UI, Project Settings
  - Updated `packages/admin-ui/src/views/project-detail/ProjectSettingsTab.tsx` and `packages/admin-ui/src/views/Projects.tsx`
  - Backend selector now uses `asp`/`mock`/`playback`; harness + model inputs for ASP
  - Validates against `/admin/harness-capabilities` and surfaces unsupported values

### 8.4 Update CLI

- [x] **P3: Update `--backend` flag** - CLI package
  - Accepts `mock`/`playback` or a harness ID string (e.g., `agent-sdk`, `pi-sdk`)
  - Keeps `--backend asp --harness <id>` path for explicit ASP usage
  - Retains legacy backend values (`agent-sdk`, `agent-sdk-session`, `pi`) mapping to ASP

- [x] **P3: Update `--model` flag** - CLI package
  - Clarified as free-form model identifier (e.g., `api/opus-4-5`)

---

## Phase 9: Permissions (Disabled) (IN PROGRESS)

- [x] **P3: Remove CP permission hooks from ASP path** - `packages/session-agent-spaces/src/pi/hooks/cp-permission-hook.ts`
  - Removed legacy Pi permission hook along with Pi backend deletion

- [ ] **P3: Update UI to not await permission for ASP runs**
  - Skip permission states in run state machine for ASP-routed turns

---

## Phase 10: Tests and Cleanup (IN PROGRESS)

### 10.1 New Tests

- [x] **P2: Add `AgentEvent` bridge tests** - `packages/control-plane/src/tests/asp-client-backend.test.ts`
  - 25 tests for `mapAspEventToRexEvent()` covering all event types:
    - state events (running, error, complete)
    - message events (user, assistant)
    - message_delta events
    - tool_call and tool_result events
    - log events (debug, info, warn, error)
    - complete events (success, failure, unknown_error)
  - 6 tests for `buildSpaceSpec()`:
    - aspTarget configuration
    - agentSpaces configuration
    - precedence (aspTarget over agentSpaces)
    - null cases (no config, empty arrays)
  - Exported `mapAspEventToRexEvent` and `buildSpaceSpec` from `asp-client-backend.ts` for testing
  - Re-exported `AspAgentEvent` and `SpaceSpec` types from `session-agent-spaces/index.ts`

- [x] **P2: Add `harnessSessionId` persistence tests**
  - Test save on first turn
  - Test restore on subsequent turns

- [x] **P2: Add `model_not_supported` error tests**

- [x] **P2: Add `harness_session_not_found` error tests**

### 10.2 Remove Old Tests

- [~] **P3: Skip/remove legacy tests pending deletion**
  - [x] Skipped `tests/integration/agent-spaces-pi-sdk.test.js` - tests `AgentSpacesService` which is marked for deletion in Phase 3
- [ ] **P3: Remove `agent-spaces-preparer` tests**
- [x] **P3: Remove legacy Pi adapter tests if replaced**
  - Removed `packages/control-plane/src/tests/pi-event-adapter.test.ts`
  - Removed `packages/control-plane/src/tests/agent-spaces-backend.test.ts`

### 10.3 Dependency Cleanup

- [x] **P2: Remove `spaces-config` from CP package.json**
- [~] **P2: Remove `spaces-execution` from CP package.json**
  - Removed root dependency; override retained for deprecated packages using local `spaces-execution`
- [~] **P3: Remove unused session backend implementations**
  - Deleted legacy agent-sdk/pi backends from `packages/session-agent-spaces/src`
  - Deprecated packages still exist (`packages/session-agent-sdk`, `packages/session-pi`)
- [ ] **P4: Clean up unused imports and dead code**

---

## Outstanding TODOs (from codebase)

- [ ] `run-manager.ts:251` - "integrate with session backend health check"
- [ ] `agent-session.ts:84` (2 packages) - Support `rex_state_dir` mode

---

## Implementation Order (Recommended)

**Week 1-2: Foundation (Phases 1-2)**
1. Verify ASP client is functional (Phase 1)
2. Add `harnessSessionId` to types and database (Phase 2.1)
3. Create database migration for `harness_session_id` column

**Week 3-4: Core Integration (Phase 4)**
1. Import and instantiate `createAgentSpacesClient`
2. Implement SpaceSpec builder
3. Implement `harnessSessionId` persistence
4. Wire up `runTurn` to existing run infrastructure

**Week 5: Event Bridge (Phase 5)**
1. Review and update event adapter for ASP client schema
2. Ensure `complete` event handling is robust

**Week 6: Cleanup (Phase 3)**
1. Delete `AgentSpacesService` and `AgentSpacesPreparer`
2. Remove `spaces-config`/`spaces-execution` imports
3. Update `RunStarter` and `PromptComposer`

**Week 7+: Polish (Phases 6-10)**
1. Error handling (`harness_session_not_found`, `model_not_supported`)
2. Admin endpoints and UI updates
3. CLI updates
4. Tests and final cleanup

---

## Key Dependencies

```
Phase 1 (ASP) ─────────────────────────┐
                                       │
Phase 2 (Data Model) ──────────────────┼──► Phase 4 (ASP Adapter)
                                       │
Phase 5 (Events) ──────────────────────┘
                                       │
                                       ▼
                              Phase 3 (Remove Old Code)
                                       │
                                       ▼
                              Phases 6-10 (Polish)
```

Phase 4 depends on both Phase 1 (ASP client exists) and Phase 2 (data model supports `harnessSessionId`).
Phase 3 (cleanup) happens after Phase 4 is working.

---

## Bugs Fixed During Implementation

- **pi-session.ts sendPrompt API update** - Fixed TypeError in `packages/session-agent-spaces/src/pi/pi-session.ts:481` where `sendPrompt()` was being called with a string as second argument, but the spaces-execution API now expects a `PromptOptions` object. Changed `await this.runtime.sendPrompt(text, this.currentRunId)` to `await this.runtime.sendPrompt(text, { runId: this.currentRunId })`.
- **sessions.role_name column missing** - Added migration `022-session-role-name` to backfill `role_name` and indexes for sessions in environments where migration 018 only added `work_item_id`.

---

## Implementation Notes

### AspClientBackend (Added 2026-01-16)

Created new `AspClientBackend` class in `packages/session-agent-spaces/src/asp-client-backend.ts`:

- **Purpose**: Provides a SessionBackend implementation that uses the public `createAgentSpacesClient()` API from the agent-spaces package
- **Key features**:
  - Wraps the ASP client's `runTurn()` method with Rex's `SessionBackend` interface
  - Builds `SpaceSpec` from project's `aspTarget` or `agentSpaces` configuration
  - Maps ASP's `AgentEvent` types to Rex's `RexSessionEvent` types
  - Handles `harnessSessionId` persistence for session continuity
  - Supports attachment handling (converts `AttachmentRef` to absolute paths)
- **Dependencies**:
  - `getProject`: Get project configuration
  - `getSession`: Get session record (for harnessSessionId)
  - `emitRexEvent`: Emit Rex session events to EventHub
  - `updateHarnessSessionId`: Persist harnessSessionId after first turn
  - `config`: ASP home directory and default harness/model settings

### AspClientBackend Wiring (Added 2026-01-16)

Wired up `AspClientBackend` to control-plane startup in `packages/control-plane/src/index.ts`:

- **Default**: AspClientBackend now handles all `asp` sessions by default (feature flag removed)
- **Config**: Control-plane config keeps only `agentSpaces.aspHome` for ASP client setup
- **Factory**: Created `createAspClientBackend()` factory function with proper dependencies:
  - `getProject`: From registry
  - `getSession`: From sessionRepo
  - `emitRexEvent`: From EventHub
  - `updateHarnessSessionId`: From sessionRepo.updateHarnessSessionId()
  - `config.aspHome`: From cfg.agentSpaces.aspHome
  - `config.defaultHarness`: From environment (CP_SESSION_HARNESS or legacy mapping)
  - `config.defaultModel`: From agentSdkDefaults.defaultModel

**Usage**: AspClientBackend is always used for `asp` sessions; legacy AgentSpacesBackend is no longer wired in.

**Next steps**:
1. Add integration tests for the new backend
2. ~~Validate harness capabilities at startup~~ (DONE)

### Harness Capabilities Validation (Added 2026-01-16)

Enhanced `AspClientBackend` with harness+model validation:

- **Capabilities Caching**:
  - Added `getCapabilities()` method that lazily fetches capabilities from `client.getHarnessCapabilities()`
  - Thread-safe: concurrent calls wait for same initialization promise
  - Capabilities cached for lifetime of backend instance

- **Validation**:
  - Added `validateHarnessModel(harness, model)` method
  - Validates harness exists in capabilities
  - Validates model is supported by harness (if model specified)
  - Returns error message with available options if invalid

- **model_not_supported Error Handling**:
  - Validation runs before `runTurn` in `sendUserPrompt()`
  - On validation failure, emits `run_failed` event with `model_not_supported` code
  - Throws Error with detailed message for caller

### harness_session_not_found Recovery (Added 2026-01-16)

Implemented automatic recovery from stale harness sessions:

- **Error Detection**:
  - Added `isHarnessSessionNotFoundError()` to detect the error from various formats
  - Checks error code, nested error, and message content

- **Recovery Flow**:
  - Added `executeWithRetry()` method wrapping `runTurn`
  - On `harness_session_not_found`:
    1. Calls `clearHarnessSessionId()` to clear stale session ID
    2. Emits `notice` event warning user of session recovery
    3. Retries `runTurn` without `harnessSessionId` (creates new session)

- **Infrastructure**:
  - Added `clearHarnessSessionId` callback to `AspClientBackendDeps`
  - Added `clearHarnessSessionId()` method to `ISessionRepository` interface
  - Implemented in `SessionRepositoryDb` using `updateSession({ harnessSessionId: null })`
  - Wired up callback in `packages/control-plane/src/index.ts`

**Remaining Next Steps**:
1. ~~Add integration tests for the new backend~~ (DONE - added unit tests)
2. Once stable, make AspClientBackend the default

### AspClientBackend Unit Tests (Added 2026-01-16)

Added comprehensive unit tests for AspClientBackend helper functions:

- **File**: `packages/control-plane/src/tests/asp-client-backend.test.ts`
- **Exports**: Made `mapAspEventToRexEvent` and `buildSpaceSpec` public for testing
- **Type Re-exports**: Added `AspAgentEvent` and `SpaceSpec` type exports from `session-agent-spaces/index.ts`
- **Tests**: 25 tests for event mapping, 6 tests for SpaceSpec building
- **Skipped Legacy Test**: `tests/integration/agent-spaces-pi-sdk.test.js` - tests legacy `AgentSpacesService` which is marked for deletion

## Current Issues

- **Tests failing in sandbox**: `better-sqlite3` ABI mismatch (`ERR_DLOPEN_FAILED`). `just install-force` failed due to blocked network access; rerun `bun install --force` outside sandbox to rebuild native modules, then re-run tests.
- **Admin UI unit tests failing**: `bun run --filter @rex/admin-ui test:unit` failed to load `vitest.config.ts` with `esbuild` service stopped. May require reinstalling node_modules or rerunning outside the sandbox.
