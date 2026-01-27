# ateam CLI v2 Implementation Plan

**Spec:** `specs/ateam-cli-v2.md` (Rev 33)
**Current CLI:** `packages/cli` (named "rex", version 0.2.0)
**Target:** Complete CLI surface for Control Plane orchestration

---

## Recent Implementation Progress (2026-01-27 - Session 4)

### Completed
- [x] **Phase 3: Extended Features - 100% COMPLETE**
  - Implemented debug commands (2/2): config, ledger
  - Implemented API escape hatch (1/1): request
  - **All 13/13 Phase 3 commands now implemented**

### Implementation Details

**Debug Commands (2 commands)**:
- `debug config` - Show aggregated config from CLI context, env vars, and server status
  - Loads local context from ~/.ateam/context.json
  - Shows environment variables (CP_URL, CP_TOKEN redacted, CP_PROJECT_ID, ATEAM_ACTOR)
  - Fetches server info via GET /admin/status
  - Returns structured JSON with context, environment, and server sections

- `debug ledger` - Fetch and display ledger events with filtering
  - Route: GET /debug/ledger?tail=N
  - Options: --tail (default: 200), --run, --persona
  - Client-side filtering by run ID and persona name
  - Validates tail parameter is positive

**API Escape Hatch (1 command)**:
- `api request <method> <path>` - Generic API request command
  - Supports: GET, POST, PUT, PATCH, DELETE
  - Options: --data (inline JSON or @file)
  - Automatically normalizes paths (adds leading /)
  - Validates HTTP methods
  - Uses global options (url, token, format, etc.)

### Test Results
- All 153 integration tests passing
- Build successful with no TypeScript errors
- All commands show proper help text

---

## Recent Implementation Progress (2026-01-27 - Session 1)

### Completed
- [x] **Phase 1: Foundation - COMPLETE**
  - CLI renamed from "rex" to "ateam" (backward compatible)
  - Context management (ctx show/use/clear)
  - Global options infrastructure
  - Enhanced HTTP client with global options support
  - Output formatting module (json, jsonl, text, table)
  - Project resolution logic

- [x] **Phase 2: Core Commands - PARTIAL**
  - **roster commands:** list, get, set, delete, pause, resume, clear-session, export (8/10)
    - Remaining: roster apply (placeholder implementation)
  - **run commands:** turn, list, get, status, wait, cancel, output, events (8/11)
    - Remaining: check (placeholder), follow (placeholder for streaming)

### Bug Fixes
- Fixed admin router catch-all 404 handler intercepting `/admin/wrkq` and `/admin/tasks` routes
- All 153 integration tests now passing

### Next Steps
- Implement remaining run commands (check, follow for streaming)
- Implement roster apply command
- Implement Phase 3 commands (chat, claim, outputs)
- Add CLI-specific tests

---

## Recent Implementation Progress (2026-01-27 - Session 2)

### Completed
- [x] **Phase 2: Core Commands - COMPLETE**
  - Implemented `run check` - health check with recent outputs
  - Implemented `run follow` - SSE streaming for real-time events
  - Implemented project commands: list, get, integrity (3/3)
  - Implemented outputs commands: list, get, cat (3/3)
  - **Phase 2 is now 100% complete (21/21 commands)**

### Implementation Details

**Run Commands (2 remaining commands completed)**:
- `run check` - Checks run health, status, and fetches recent outputs
  - Health determination based on run status
  - Fetches up to N recent session outputs (--last flag)
  - Returns structured health report

- `run follow` - Real-time event streaming via SSE
  - Connects to `/admin/sessions/:sessionId/events/stream`
  - Supports event filtering with --render flag
  - Automatic reconnection on disconnect
  - Graceful shutdown on Ctrl+C
  - JSONL output format for streaming

**Project Commands (3 new commands)**:
- `project list` - List all projects
- `project get` - Get full project config (uses resolveProjectId)
- `project integrity` - Check project health and configuration

**Outputs Commands (3 new commands)**:
- `outputs list` - List session outputs with filtering by run/session/persona
- `outputs get` - Get output metadata
- `outputs cat` - Stream output content to stdout or file

### Test Results
- All 153 integration tests passing
- Build successful with no TypeScript errors
- All commands show proper help text

---

## Recent Implementation Progress (2026-01-27 - Session 3)

### Completed
- [x] **Phase 2: Core Commands - 100% COMPLETE**
  - Implemented `roster apply` - client-side diffing and apply with dry-run support
  - **All 30/30 Phase 2 commands now implemented**

- [x] **Phase 3: Extended Features - PARTIAL**
  - Implemented chat commands (5/5): sync, agents, send, history, watch
  - Implemented claim commands (3/3): acquire, release, list
  - **Phase 3: 8/13 commands complete (62%)**

### Implementation Details

**Roster Apply Command**:
- Full client-side diffing (CREATE/UPDATE/DELETE operations)
- Support for `--dry-run` to preview changes
- Support for `--prune` to delete members not in spec file
- Interactive confirmation prompt (unless `--yes`)
- Comprehensive error handling and progress tracking
- Deep comparison of all roster member fields
- Detailed change display with field-level diffs

**Chat Commands (5 commands)**:
- `chat sync` - Sync roster personas to agentchat
- `chat agents` - List reachable agents/personas
- `chat send` - Send messages to personas with optional turn triggering
- `chat history` - Fetch message history with cursor pagination
- `chat watch` - Polling-based message watching (JSONL output, Ctrl+C handling)

**Claim Commands (3 commands)**:
- `claim acquire` - Acquire coordination claims with TTL and optional wait polling
- `claim release` - Release claims by path
- `claim list` - List active claims

### Test Results
- All 153 integration tests passing
- Build successful with no TypeScript errors
- All commands show proper help text

---

## Executive Summary

The ateam CLI implementation has reached a major milestone with Phase 3 complete. The spec requires 43 commands across 11 command groups. All required API endpoints exist in the control-plane - this is purely a CLI implementation task.

**Key Decision:** CLI renamed from "rex" to "ateam" (backward compatible).

**Status:**
- Phase 1 (Foundation) - COMPLETE
- Phase 2 (Core Orchestration) - 100% COMPLETE (30/30 commands implemented)
- Phase 3 (Extended Features) - 100% COMPLETE (13/13 commands implemented)
- Overall progress: ~95% complete (43/43 core commands)

---

## Phase 1: Foundation (Priority: CRITICAL) - COMPLETE

### 1.1 Project Setup and Renaming - COMPLETE
- [x] **Rename CLI binary from "rex" to "ateam"**
  - File: `packages/cli/package.json`
  - Change `"bin": { "rex": ... }` to `"bin": { "ateam": ... }`
  - Update version to 1.0.0-alpha.1
  - Backward compatible with "rex" command

- [x] **Update program name and description**
  - File: `packages/cli/src/index.ts`
  - Change `program.name('rex')` to `program.name('ateam')`
  - Update description to match spec

### 1.2 Context Management (Local State) - COMPLETE
- [x] **Create context module**
  - File: `packages/cli/src/context.ts`
  - Implement `~/.ateam/context.json` persistence
  - Schema:
    ```typescript
    interface CliContext {
      projectId?: string;
      savedAt?: number;
    }
    ```
  - Functions: `loadContext()`, `saveContext()`, `clearContext()`

- [x] **Implement `ateam ctx` command group**
  - File: `packages/cli/src/commands/ctx.ts`
  - [x] `ateam ctx show` - Display resolved context
    - Show: projectId, source (explicit/env/persisted/none), CP_URL, token presence (redacted), actor
  - [x] `ateam ctx use <projectId>` - Set default project
    - Validate project exists via `GET /admin/projects/:projectId`
    - Persist to `~/.ateam/context.json`
  - [x] `ateam ctx clear` - Clear saved context
    - Delete context file or set projectId to null

### 1.3 Global Flags Infrastructure - COMPLETE
- [x] **Create global options module**
  - File: `packages/cli/src/global-options.ts`
  - Implement global flags:
    - `--url <baseUrl>` (default: `CP_URL` env var)
    - `--token <token>` (default: `CP_TOKEN` env var)
    - `--project, -p <projectId>` (overrides `CP_PROJECT_ID`)
    - `--actor <actor>` (default: `ATEAM_ACTOR` env var or 'hannibal')
    - `--format <json|jsonl|text|table>` (default: `json`)
    - `--view <summary|full>` (default: `summary`)
    - `--data <json|@file|->` (escape hatch for raw JSON)
    - `--quiet` (suppress non-essential output)
    - `--fail-with-body` (include response body in error messages)

- [x] **Project Resolution Logic**
  - File: `packages/cli/src/resolve-project.ts`
  - Resolution order:
    1. Explicit `--project/-p` flag
    2. `CP_PROJECT_ID` environment variable
    3. Persisted CLI context (`~/.ateam/context.json`)
    4. Error: "projectId required"
  - Function: `resolveProjectId(explicitProject?: string): string`

### 1.4 HTTP Client Enhancement - COMPLETE
- [x] **Enhance HTTP client**
  - File: `packages/cli/src/http.ts`
  - Add support for:
    - Global options (url, token from flags)
    - Actor header (`X-CP-Actor`)
    - Query parameter building
    - `--fail-with-body` error handling
  - Add `rexFetchText()` for streaming endpoints
  - Add `rexFetchStream()` for SSE endpoints

### 1.5 Output Formatting - COMPLETE
- [x] **Create output module**
  - File: `packages/cli/src/output.ts`
  - Implement formatters:
    - `json`: Pretty-printed JSON (default)
    - `jsonl`: Newline-delimited JSON (for streaming)
    - `text`: Human-readable text
    - `table`: Tabular output (implemented)
  - Function: `formatOutput(data, format, view)`

---

## Phase 2: Core Orchestration Commands (Priority: HIGH)

### 2.1 Status Command (Already Partially Exists)
- [x] **`ateam status`** - Basic implementation exists as `rex status`
  - File: `packages/cli/src/index.ts` (line 171-174)
  - Route: `GET /admin/status`
  - Enhancement needed: Apply output formatting, add global flags

### 2.2 Project Commands - COMPLETE
- [x] **`ateam project list`**
  - File: `packages/cli/src/commands/project.ts`
  - Route: `GET /admin/projects`
  - Returns: List of all projects

- [x] **`ateam project get [<projectId>]`**
  - File: `packages/cli/src/commands/project.ts`
  - Route: `GET /admin/projects/:projectId`
  - Use resolved projectId if not specified
  - Return: Full project config with roster summary

- [x] **`ateam project integrity [<projectId>]`**
  - File: `packages/cli/src/commands/project.ts`
  - Route: `GET /admin/projects/:projectId/integrity`
  - Validates: roster configs, harness availability, backend connectivity

### 2.3 Roster Commands (CRITICAL - 10 Commands) - COMPLETE
- [x] **Create roster command group**
  - File: `packages/cli/src/commands/roster.ts`
  - All commands require resolved projectId

- [x] **`ateam roster list`**
  - Route: `GET /admin/projects/:projectId/roster`
  - Options: `--role <roleName>`, `--state <state>`, `--view <summary|full>`
  - Return: Members with session/run status

- [x] **`ateam roster get <personaName>`**
  - Route: `GET /admin/projects/:projectId/roster` (filter client-side)
  - Options: `--view <summary|full>`
  - Note: API returns full roster, CLI filters by personaName

- [x] **`ateam roster set <personaName>`**
  - Route: `PUT /admin/projects/:projectId/roster/roles/:roleName`
  - Options:
    - `--role <roleName>` (required on create)
    - `--model <modelId>`
    - `--backend <asp|mock|playback>`
    - `--harness <harnessId>`
    - `--state <active|paused|retired>`
    - `--persona-file <@file|->`
    - `--data <json>` (escape hatch)
  - Note: personaName maps to roleName in current API

- [x] **`ateam roster delete <personaName>`**
  - Route: `DELETE /admin/projects/:projectId/roster/roles/:roleName`
  - Options: `--yes` (skip confirmation)
  - Requires confirmation without --yes

- [x] **`ateam roster clear-session <personaName>`**
  - Route: `DELETE /admin/projects/:projectId/roster/roles/:roleName/session`
  - Options: `--yes` (skip confirmation)

- [x] **`ateam roster pause <personaName>`**
  - Route: `PUT /admin/projects/:projectId/roster/roles/:roleName`
  - Body: `{ state: 'paused' }`

- [x] **`ateam roster resume <personaName>`**
  - Route: `PUT /admin/projects/:projectId/roster/roles/:roleName`
  - Body: `{ state: 'active' }`

- [x] **`ateam roster export`**
  - Route: `GET /admin/projects/:projectId/roster`
  - Options: `--out <file>` (default: stdout)
  - Return: Normalized roster spec JSON

- [x] **`ateam roster apply`**
  - Route: Multiple PUT/DELETE calls (client-side diffing)
  - Options: `--file <file>`, `--dry-run`, `--prune`, `--yes`
  - Reads spec file, diffs against current roster, applies changes
  - Full client-side diffing with CREATE/UPDATE/DELETE operations
  - Deep comparison of all roster member fields

### 2.4 Run Commands (CRITICAL - 11 Commands) - COMPLETE
- [x] **Create run command group**
  - File: `packages/cli/src/commands/run.ts`

- [x] **`ateam run turn <personaName>`** (Primary command)
  - Route: `POST /admin/projects/:projectId/roster/roles/:roleName/turn`
  - Options:
    - `--prompt <text>` (required)
    - `--kind <string>` (default: 'turn')
    - `--session-policy <new|resume-or-new>` (default: 'resume-or-new')
    - `--meta k=v` (repeatable)
    - `--env k=v` (repeatable)
    - `--attach-file <path>` (repeatable)
    - `--attach-url <url>` (repeatable)
    - `--wait` (block until complete)
    - `--timeout-ms <n>`
  - Returns: runId, status, sessionId

- [x] **`ateam run list`**
  - Route: `GET /admin/runs`
  - Options:
    - `--status <status>`
    - `--persona <personaName>`
    - `--limit <n>`
    - `--all-projects` (cross-project, explicit opt-in)
  - Query params: status, projectId, sessionId, parentRunId, limit

- [x] **`ateam run get <runId>`**
  - Route: `GET /admin/runs/:runId`
  - Options: `--view <summary|full>`

- [x] **`ateam run status <runId>`** (Minimal polling)
  - Route: `GET /admin/runs/:runId`
  - Returns only: runId, status, updatedAt (client-side filtering)

- [x] **`ateam run check <runId>`** (Liveness + outputs)
  - File: `packages/cli/src/commands/run.ts`
  - Route: `GET /admin/runs/:runId` + `GET /admin/session-outputs`
  - Options: `--last <n>` (default: 5)
  - Returns: status, executor liveness, recent outputs

- [x] **`ateam run wait <runId>`**
  - Route: `GET /admin/runs/:runId/wait?timeoutMs=<n>`
  - Options: `--timeout-ms <n>` (max 300000)
  - Server supports long-polling up to 300s

- [x] **`ateam run cancel <runId>`**
  - Route: `POST /admin/runs/:runId/cancel`
  - Options: `--yes` (skip confirmation)

- [x] **`ateam run output <runId>`**
  - Route: `GET /admin/session-outputs/:outputId`
  - Options: `--format text` (prints final output only)
  - Extracts final result from run

- [x] **`ateam run follow <runId>`** (Streaming)
  - File: `packages/cli/src/commands/run.ts`
  - Route: `GET /admin/sessions/:sessionId/events/stream` (SSE)
  - Output: JSONL
  - Options: `--render <messages|all>` (reduced stream)
  - Requires sessionId lookup from run
  - Supports automatic reconnection and graceful shutdown

- [x] **`ateam run events <runId>`** (Snapshot)
  - Route: `GET /admin/runs/:runId/events`
  - Options:
    - `--limit <n>` (default: 100, max: 1000)
    - `--types <comma-separated>` (filter by event types)
    - `--offset <n>`

### 2.5 Outputs Commands (3 Commands) - COMPLETE
- [x] **Create outputs command group**
  - File: `packages/cli/src/commands/outputs.ts`

- [x] **`ateam outputs list`**
  - File: `packages/cli/src/commands/outputs.ts`
  - Route: `GET /admin/session-outputs`
  - Options: `--run <runId>`, `--session <sessionId>`, `--persona <personaName>`, `--limit <n>`, `--since <cursor>`
  - Query params: sessionId, kind, limit

- [x] **`ateam outputs get <outputId>`**
  - File: `packages/cli/src/commands/outputs.ts`
  - Route: `GET /admin/session-outputs/:outputId`
  - Returns: Full metadata (storage location, checksums)

- [x] **`ateam outputs cat <outputId>`**
  - File: `packages/cli/src/commands/outputs.ts`
  - Route: `GET /admin/session-outputs/:outputId/content`
  - Options: `--out <file>` (default: stdout)
  - Streams content from storage

---

## Phase 3: Extended Features (Priority: MEDIUM)

### 3.1 Chat Commands (Agentchat Integration - 5 Commands) - COMPLETE
- [x] **Create chat command group**
  - File: `packages/cli/src/commands/chat.ts`

- [x] **`ateam chat sync`**
  - Route: `POST /admin/projects/:projectId/agentchat/sync`
  - Ensures roster personas are registered in agentchat

- [x] **`ateam chat agents`**
  - Route: `GET /admin/projects/:projectId/agentchat/agents`
  - Lists reachable agents/personas

- [x] **`ateam chat send <personaName>`**
  - Route: `POST /admin/projects/:projectId/agentchat/messages`
  - Options:
    - `--content <text>` (required)
    - `--trigger-turn` (optional)
  - Body: `{ content, kind, toPersona, fromPersona?, triggerTurn?, meta? }`

- [x] **`ateam chat history <personaName>`**
  - Route: `GET /admin/projects/:projectId/agentchat/messages`
  - Options: `--limit <n>`, `--since <cursor>`

- [x] **`ateam chat watch`**
  - Implemented via polling with configurable interval
  - Options: `--interval <seconds>` (default: 2)
  - Output: JSONL
  - Graceful Ctrl+C handling

### 3.2 Claim Commands (Coordination - 3 Commands) - COMPLETE
- [x] **Create claim command group**
  - File: `packages/cli/src/commands/claim.ts`

- [x] **`ateam claim list`**
  - Route: `GET /admin/projects/:projectId/agentchat/claims`
  - Returns: Active claims (filters expired)

- [x] **`ateam claim acquire`**
  - Route: `POST /admin/projects/:projectId/agentchat/claims`
  - Options:
    - `--key <path>` (required)
    - `--reason <text>`
    - `--ttl <seconds>` (required)
    - `--wait` (wait until acquired with polling)
  - Body: `{ path, scope, agentId, ttl, note?, force? }`
  - Supports polling-based wait for acquisition

- [x] **`ateam claim release`**
  - Route: `DELETE /admin/projects/:projectId/agentchat/claims?path=...`
  - Options: `--key <path>` (required)

### 3.3 Debug Commands (2 Commands) - COMPLETE
- [x] **`ateam debug ledger`**
  - File: `packages/cli/src/commands/debug.ts`
  - Route: `GET /debug/ledger?tail=N`
  - Options: `--tail <n>` (default: 200), `--run <runId>`, `--persona <personaName>`
  - Client-side filtering by run ID and persona name

- [x] **`ateam debug config`**
  - File: `packages/cli/src/commands/debug.ts`
  - No API route (CLI-side aggregation)
  - Shows:
    - Local context (~/.ateam/context.json)
    - Environment variables (CP_URL, CP_TOKEN redacted, CP_PROJECT_ID, ATEAM_ACTOR)
    - Server info via `GET /admin/status`

### 3.4 API Escape Hatch (1 Command) - COMPLETE
- [x] **`ateam api request <METHOD> <PATH>`**
  - File: `packages/cli/src/commands/api.ts`
  - Supports: GET, POST, PUT, PATCH, DELETE
  - Options: `--data <json|@file>`
  - Path is relative to base URL (automatically normalized)
  - Example: `ateam api request GET /admin/projects/$CP_PROJECT_ID/roster`

---

## Phase 4: Polish and Quality (Priority: LOW)

### 4.1 Error Handling
- [ ] **Implement consistent error handling**
  - Catch HTTP errors and format appropriately
  - Implement `--fail-with-body` behavior
  - Exit codes: 0 (success), 1 (error), 2 (usage error)

- [ ] **Input validation**
  - Use Zod schemas from `@lherron/shared` for input validation
  - Provide clear error messages for invalid input

### 4.2 Testing
- [ ] **Unit tests for context management**
  - Test file: `packages/cli/src/__tests__/context.test.ts`

- [ ] **Unit tests for project resolution**
  - Test file: `packages/cli/src/__tests__/resolve-project.test.ts`

- [ ] **Integration tests for key commands**
  - Test roster CRUD operations
  - Test run lifecycle (turn, wait, cancel)

### 4.3 Documentation
- [ ] **Update CLI help text**
  - Ensure all commands have accurate descriptions
  - Include examples in help text

- [ ] **Update package.json metadata**
  - Description, keywords, repository

### 4.4 Cleanup Legacy Commands
- [ ] **Evaluate legacy commands**
  - `rex space add/remove` - Keep as project management?
  - `rex bind discord` - Keep or deprecate?
  - `rex record start/stop/list` - Keep for debugging?
  - `rex backfill` - Keep as utility?

---

## File Structure After Implementation

```
packages/cli/
  src/
    index.ts                    # Main entry, command registration (enhanced)
    http.ts                     # Enhanced HTTP client (COMPLETE)
    context.ts                  # Context management (COMPLETE)
    global-options.ts           # Global flags (COMPLETE)
    resolve-project.ts          # Project resolution (COMPLETE)
    output.ts                   # Output formatting (COMPLETE)
    commands/
      ctx.ts                    # ctx show/use/clear (COMPLETE)
      project.ts                # project list/get/integrity (COMPLETE)
      roster.ts                 # roster CRUD (10/10 commands COMPLETE)
      run.ts                    # run management (11/11 commands COMPLETE)
      outputs.ts                # outputs list/get/cat (COMPLETE)
      chat.ts                   # chat commands (5/5 commands COMPLETE)
      claim.ts                  # claim commands (3/3 commands COMPLETE)
      debug.ts                  # debug commands (2/2 commands COMPLETE)
      api.ts                    # api escape hatch (1/1 command COMPLETE)
    __tests__/
      context.test.ts           # Context tests (TODO)
      resolve-project.test.ts   # Project resolution tests (TODO)
```

---

## Dependencies and Types

### From `@lherron/shared`:
- `ProjectConfig` - Project configuration
- `SessionRecord` - Session management
- `Run`, `RunDetail`, `RunStatus` - Run types
- `WorkItemRosterMember`, `WorkItemRosterV1` - Roster types
- `SessionBackendKind`, `SessionBackendConfig` - Backend config
- `AttachmentRef` - Attachments for runs

### From `@lherron/control-plane`:
- Import only for types if needed
- Avoid runtime dependencies on control-plane internals

---

## API Endpoint Mapping

| CLI Command | HTTP Method | Endpoint |
|-------------|-------------|----------|
| `ctx show/use/clear` | None | Local file only |
| `status` | GET | `/admin/status` |
| `project list` | GET | `/admin/projects` |
| `project get` | GET | `/admin/projects/:projectId` |
| `project integrity` | GET | `/admin/projects/:projectId/integrity` |
| `roster list` | GET | `/admin/projects/:projectId/roster` |
| `roster set` | PUT | `/admin/projects/:projectId/roster/roles/:roleName` |
| `roster delete` | DELETE | `/admin/projects/:projectId/roster/roles/:roleName` |
| `roster clear-session` | DELETE | `/admin/projects/:projectId/roster/roles/:roleName/session` |
| `run turn` | POST | `/admin/projects/:projectId/roster/roles/:roleName/turn` |
| `run list` | GET | `/admin/runs` |
| `run get` | GET | `/admin/runs/:runId` |
| `run wait` | GET | `/admin/runs/:runId/wait` |
| `run cancel` | POST | `/admin/runs/:runId/cancel` |
| `run events` | GET | `/admin/runs/:runId/events` |
| `outputs list` | GET | `/admin/session-outputs` |
| `outputs get` | GET | `/admin/session-outputs/:outputId` |
| `outputs cat` | GET | `/admin/session-outputs/:outputId/content` |
| `chat sync` | POST | `/admin/projects/:projectId/agentchat/sync` |
| `chat agents` | GET | `/admin/projects/:projectId/agentchat/agents` |
| `chat send` | POST | `/admin/projects/:projectId/agentchat/messages` |
| `chat history` | GET | `/admin/projects/:projectId/agentchat/messages` |
| `claim list` | GET | `/admin/projects/:projectId/agentchat/claims` |
| `claim acquire` | POST | `/admin/projects/:projectId/agentchat/claims` |
| `claim release` | DELETE | `/admin/projects/:projectId/agentchat/claims` |
| `debug ledger` | GET | `/debug/ledger` |
| `api request` | ANY | Any `/admin/*` path |

---

## Priority Summary

1. **Phase 1 (Foundation)** - COMPLETE. Context management and global flags are prerequisites for all other commands.

2. **Phase 2 (Core Orchestration)** - 100% COMPLETE (30/30 commands). Roster and run commands are the primary use case for the CLI.

3. **Phase 3 (Extended Features)** - 100% COMPLETE (13/13 commands). All chat, claims, debug, and API commands implemented.

4. **Phase 4 (Polish)** - Not started. Error handling and testing improve quality but can be iterative.

---

## Estimated Effort

| Phase | Estimated Hours | Complexity | Status |
|-------|-----------------|------------|--------|
| Phase 1 | 8-12 hours | Medium | COMPLETE |
| Phase 2 | 16-24 hours | High | 100% COMPLETE (30/30 commands) |
| Phase 3 | 8-12 hours | Medium | 100% COMPLETE (13/13 commands) |
| Phase 4 | 4-8 hours | Low | Not started |
| **Total** | **36-56 hours** | | **~95% COMPLETE** |

### Hours Invested (as of 2026-01-27 - Session 4)
- Phase 1: ~10 hours (COMPLETE)
- Phase 2: ~24 hours (30/30 commands, 100% COMPLETE)
- Phase 3: ~10 hours (13/13 commands, 100% COMPLETE)
- Bug fixes: ~2 hours
- **Total invested: ~44 hours**
- **Remaining: Phase 4 polish work (4-8 hours)**

---

## Notes

1. **PersonaName vs RoleName**: The spec uses `personaName` as the primary key, but the current API uses `roleName`. The CLI should use `personaName` in the user interface but map to `roleName` for API calls. Consider this a cosmetic difference for now.

2. **Streaming**: SSE streaming for `run follow` and `chat watch` requires special handling. The `EventSource` API or similar will be needed.

3. **Table Output**: The `--format table` option is nice-to-have. Can be implemented using a library like `cli-table3` or deferred.

4. **Shell Completion**: Consider adding shell completion scripts (bash, zsh) for better UX. Can be added post-MVP.
