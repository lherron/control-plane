# Control Plane Simplification: Remove Sidecar / Simplify ProjectConfig

## Context

The control plane currently has a "sidecar" architecture where incoming Discord messages are triaged by a lightweight "Master" agent (haiku) that decides whether to respond directly or "escalate" to the full "Blaster" agent. This creates unnecessary complexity:

- Two personas (Master/Blaster) with separate rendering
- A triage step that adds latency and failure modes
- `SidecarConfig`, `MasterConfig`, `MasterDecision`, `BlasterStatus` types
- An entire `packages/sidecar` package
- `InputRouter` class solely for sidecar branching
- `MasterRouter` class for per-project Master sessions

The new architecture: **the agent always responds directly**. What was the "sidecar" becomes the main loop. The agent can spawn sub-agents as needed. Additionally, several ProjectConfig fields are being removed or relocated.

**Reviewed with jade-raven.** Consensus: use a 3-meta-phase approach (INTRODUCE → MIGRATE → REMOVE) to avoid data loss during transition.

## Changes Summary

| Field | Action |
|-------|--------|
| `agentSpaces` | Remove (aspTarget replaces it) |
| `sidecar` | Remove (merged into main loop) |
| `personas` | Replace with singular `persona?: Persona` |
| `code` | Remove (superseded by agent-spaces) |
| `wrkqDbPath` | Deprecate then remove (already in global config) |
| `aspTarget` | Move into `SessionBackendConfig.asp` as `aspTarget: string` |

---

# META-PHASE A: INTRODUCE (add new fields, dual-read)

## Phase 1: Types and Schemas — add new fields alongside old

### 1A. Update `SessionBackendConfig` — add optional `aspTarget` to ASP variant

**`packages/shared/src/types.ts`**
- ASP variant gains `aspTarget?: string` (**optional** during transition, required later)

**`packages/shared/src/schemas/ws.ts`**
- Update `SessionBackendConfigSchema` ASP variant: add `aspTarget: z.string().optional()`

### 1B. Add `persona` to `ProjectConfig` (keep `personas` temporarily)

**`packages/shared/src/types.ts`**
- Add `persona?: Persona` (singular, new canonical field)
- Mark `personas?: PersonaConfig` as `@deprecated`
- Mark `sidecar?: SidecarConfig` as `@deprecated`
- Mark `agentSpaces?: string[]` as `@deprecated`
- Mark `aspTarget?` as `@deprecated`
- Mark `code` as `@deprecated`, make optional: `code?: { skills, hooks, tools }`
- Mark `wrkqDbPath` as `@deprecated` (moves to global config in REMOVE phase)

### 1C. Update project schemas — add new, keep old

**`packages/shared/src/schemas/project.ts`**
- Keep all existing schemas for now (dual-read needs them)
- No removals yet

## Phase 2: Database Migration

**New file: `packages/control-plane/src/db/migrations/030-simplify-project-config.ts`**

```sql
-- Step 1: Add singular persona column
ALTER TABLE projects ADD COLUMN persona_json TEXT;

-- Step 2: Migrate persona data (master preferred, fallback to blaster)
UPDATE projects
SET persona_json = json_extract(personas_json, '$.master')
WHERE personas_json IS NOT NULL
  AND json_extract(personas_json, '$.master') IS NOT NULL;

UPDATE projects
SET persona_json = json_extract(personas_json, '$.blaster')
WHERE persona_json IS NULL
  AND personas_json IS NOT NULL
  AND json_extract(personas_json, '$.blaster') IS NOT NULL;

-- Step 3: Backfill session_backend_json for rows that have aspTarget but NO backend
-- Only targets NULL backends — never overwrites existing mock/playback backends.
-- Harness default should match CP_SESSION_HARNESS env var fallback (currently 'agent-sdk').
UPDATE projects
SET session_backend_json = json_object(
  'kind', 'asp',
  'harness', 'agent-sdk',
  'aspTarget', json_extract(asp_target_json, '$.targetName')
)
WHERE asp_target_json IS NOT NULL
  AND session_backend_json IS NULL;

-- Step 4: Migrate aspTarget into existing ASP backends
UPDATE projects
SET session_backend_json = json_set(
  session_backend_json,
  '$.aspTarget',
  json_extract(asp_target_json, '$.targetName')
)
WHERE asp_target_json IS NOT NULL
  AND session_backend_json IS NOT NULL
  AND json_extract(session_backend_json, '$.kind') = 'asp'
  AND json_extract(session_backend_json, '$.aspTarget') IS NULL;
```

**`packages/control-plane/src/db/migrations/index.ts`** — register migration030

**Note:** Legacy columns (`sidecar_json`, `agent_spaces_json`, `asp_target_json`, `personas_json`, `wrkq_db_path`) are NOT nulled yet — that happens in META-PHASE C.

## Phase 3: Repository — dual-read/write

### 3A. Update `ProjectRow` and `projectRowToConfig`

**`packages/control-plane/src/db/repositories/project-repository.ts`**

- Add `persona_json` to `ProjectRow`
- `projectRowToConfig()`:
  - Read `persona_json` → `config.persona` (new field, preferred)
  - Fall back to `personas_json → $.master` if `persona_json` is null (backward compat)
  - Continue reading all old columns during transition
- `upsertProject()` / `updateProject()`:
  - Write `persona_json` (new) AND `personas_json` (old, for rollback safety)
  - Write `aspTarget` into `session_backend_json` when ASP kind

---

# META-PHASE B: MIGRATE (switch all consumers to new fields)

## Phase 4: Eliminate Sidecar Message Path

### 4A. Simplify `InputRouter` or inline into `index.ts`

**`packages/control-plane/src/input-router.ts`** — rewrite or delete

Current flow:
```
routeInput() → check sidecar enabled → routeThroughMaster() → decide → escalate/respond
```

New flow: all inputs go to `runs.enqueue()`. Slash commands (`/status`, `/help`, `/restart`, `/clear`) handled inline in `index.ts` or in a minimal `CommandHandler`.

Remove: `MasterDecisionService`, `routeThroughMaster()`, `routeBatchThroughMaster()`, `enqueueEscalation()`, `holdInput()`, `HeldMessage`, `heldByProject` map, `onRunCompleted()`, `defaultSidecarPersona()`

### 4B. Delete `MasterRouter`

**`packages/control-plane/src/master-router.ts`** — delete file

### 4C. Update `index.ts` wiring

**`packages/control-plane/src/index.ts`**

Remove:
- `import { BasicSidecarResponder } from '@lherron/sidecar'`
- `import { MasterRouter } from './master-router.js'`
- `commandResponder`, `masterRouter`, `inputRouter` instantiation (lines 722-766)
- `runs.setOnRunCompleted()` callback (line 767)
- `action.source === 'sidecar'` check (line 909)

Simplify `onSessionInput` (line 898): replace `inputRouter.routeInput()` with `runs.enqueue(normalizedInput)`. Keep slash command handling inline.

### 4D. Clean up `RunManager`

**`packages/control-plane/src/run-manager.ts`**

- Remove `getBlasterStatus()` method
- Remove `setOnRunCompleted()` / `onRunCompleted` callback (if only used by sidecar)

### 4E. Update `GatewayServer`

**`packages/control-plane/src/gateway-server.ts`** (line 142)

- Remove `sidecar: true` from `ControlPlaneHello.features`

### 4F. Update gateway-discord — remove sidecar path

**`packages/gateway-discord/src/app.ts`**

- Remove `sidecarWaits` map and all coordination logic (lines 123-154)
- Remove `cp.sidecar.response` handler (line 575)
- Remove `source: 'sidecar'` from action sends (line 882)
- Keep `pendingMessages`/`runDeferred` matching for placeholder→run association
- Add/schedule pending cleanup at entry creation (currently cleanup depends on `cp.sidecar.response` which is being removed)

### 4G. Update shared event schemas

**`packages/shared/src/events.ts`** (line 597)
- Remove `'sidecar'` from `source?: 'agent' | 'sidecar'` — just `source?: 'agent'` or remove field

**`packages/shared/src/schemas/session-events.ts`** (line 548)
- Remove `'sidecar'` from `source: z.enum(['agent', 'sidecar'])`

## Phase 5: ASP Backend — aspTarget from SessionBackendConfig

**`packages/session-agent-spaces/src/asp-client-backend.ts`** (line 203)

- `buildSpaceSpec()`: read `aspTarget` from session's `SessionBackendConfig` (ASP variant) instead of `project.aspTarget?.targetName`
- Remove fallback to `project.agentSpaces`

**`packages/control-plane/src/work-items/agent-config-resolver.ts`** (line 25)

- `resolveAgentConfig()`: read project-level aspTarget from `project.sessionBackend.aspTarget` (when `kind === 'asp'`)
- Role override `agentConfig.aspTarget` continues to work the same way

**`packages/control-plane/src/terminal-router.ts`** (line 946)

- Session creation: `aspTargetName` resolved from `SessionBackendConfig.aspTarget`
- Remove references to `project.aspTarget`

**`packages/control-plane/src/run-starter.ts`**

- `aspTargetName` comes from session backend config, not project top-level

**`packages/control-plane/src/admin-router/shared.ts`** (lines 290-306)

- `resolveRunSession()`: read `aspTargetName` from project's session backend config when not provided in request, instead of requiring it explicitly

## Phase 6: Update Admin API

### 6A. Update admin API schemas

**`packages/control-plane/src/admin-router/shared.ts`**

- `CreateSpaceSchema` / `UpdateSpaceSchema`: remove `agentSpaces`, `aspTarget`, `sidecar`, `personas`, `wrkqDbPath`
- Add `persona` (optional, using `PersonaSchema` from ws.ts)
- Remove: local `SidecarConfigSchema`, `PersonaConfigSchema`, `AspTargetSchema`, `MasterConfigSchema`, `LegacyPermissionPolicySchema` definitions
- Remove `projectCodeStore`, `projectMaterializer`, `integrityChecker` from `AdminRouterDeps`

### 6B. Update project CRUD routes

**`packages/control-plane/src/admin-router/projects.ts`**

- Remove destructuring of removed fields from create/update handlers
- Add `persona` handling
- Remove `AspTargetValidationError` class and aspTarget validation
- Remove `wrkqDbPath` from project endpoints (GET /projects/wrkq reads from global config)

### 6C. wrkq-utils — use global config only

**`packages/control-plane/src/services/wrkq-utils.ts`**

- `getProjectWrkqDbPath()` / `getWrkqProjects()`: stop reading `project.wrkqDbPath`, use only global `CP_WRKQ_DB_PATH`

## Phase 7: Remove Code Infrastructure

**Delete files:**
- `packages/control-plane/src/project-code-store.ts`
- `packages/control-plane/src/project-code-materializer.ts`
- `packages/control-plane/src/space-code-store.ts` (deprecated alias)
- `packages/control-plane/src/space-code-materializer.ts` (deprecated alias)
- `packages/control-plane/src/admin-router/materializer.ts`
- `packages/control-plane/src/admin-router/project-code.ts`

**Simplify:**
- `packages/control-plane/src/catalog-integrity.ts` — remove code checks (`project.code.skills/hooks/tools`)
- `packages/control-plane/src/index.ts` — remove `ProjectCodeStore`, `ProjectCodeMaterializer`, `CatalogIntegrityChecker` instantiation

## Phase 8: Admin UI

**`packages/admin-ui/src/types/api.ts`** — remove `agentSpaces`, `aspTarget`, `code`, `sidecar`, `personas`; add `persona`

**`packages/admin-ui/src/lib/api-schemas.ts`** — mirror type changes in Zod schemas

**`packages/admin-ui/src/views/ObjectGraph.tsx`** (line 316) — remove `agentSpaces` rendering

**`packages/admin-ui/src/views/ProjectDetail.tsx`** (line 24) — remove ProjectCodeTab import/usage

**`packages/admin-ui/src/views/project-detail/ProjectCodeTab.tsx`** — delete file

**`packages/cli/src/index.ts`** (line 131) — remove legacy project config flags (e.g., `--agent-spaces`)

---

# META-PHASE C: REMOVE (delete old fields, package, tests)

## Phase 9: Delete Sidecar Package

- Delete `packages/sidecar/` directory
- Remove `@lherron/sidecar` from `packages/control-plane/package.json` (line 33)
- Remove from workspace config (root `package.json` or `bunfig.toml`)
- Delete: `tests/integration/sidecar.test.js`
- Update: `tests/integration/input-router.test.js` (remove sidecar-specific test cases)

## Phase 10: Finalize Types — remove deprecated fields and make aspTarget required

### 10A. Remove deprecated fields from `ProjectConfig`

**`packages/shared/src/types.ts`**
- Remove: `personas`, `sidecar`, `agentSpaces`, `aspTarget`, `code`, `wrkqDbPath`
- Remove: `SidecarConfig`, `MasterConfig`, `MasterAction`, `MasterDecision`, `BlasterStatus`, `PersonaConfig`
- Remove: `SidecarResponse`, `TriageResult` types
- Remove: `master.decision`, `master.hold`, `master.batch` from `LedgerEvent`

### 10B. Make `aspTarget` required on ASP variant

**`packages/shared/src/types.ts`**
- ASP variant: `aspTarget: string` (required, no longer optional)

**`packages/shared/src/schemas/ws.ts`**
- `SessionBackendConfigSchema` ASP variant: `aspTarget: z.string()` (required)

### 10C. Remove old project schemas

**`packages/shared/src/schemas/project.ts`**
- Remove: `SidecarConfigSchema`, `PersonaConfigSchema`, `AspTargetSchema`, `MasterConfigSchema`

### 10D. Remove sidecar from protocol types

**`packages/shared/src/types.ts`**
- `ControlPlaneHello.features` — remove `sidecar: boolean`

**`packages/shared/src/schemas/ws.ts`**
- `ControlPlaneHelloSchema` — remove `sidecar` from features
- Remove: `ControlPlaneSidecarResponseSchema`

## Phase 11: Repository — stop dual-read, null legacy columns

### 11A. Database migration to null legacy columns

**New file: `packages/control-plane/src/db/migrations/031-drop-legacy-project-columns.ts`**

```sql
UPDATE projects SET
  sidecar_json = NULL,
  agent_spaces_json = NULL,
  asp_target_json = NULL,
  personas_json = NULL,
  wrkq_db_path = NULL;
```

### 11B. Update repository — remove dual-read

**`packages/control-plane/src/db/repositories/project-repository.ts`**

- `projectRowToConfig()`: remove fallback reads from old columns
- `upsertProject()` / `updateProject()`: stop writing old columns
- Remove old `parseJsonColumn` calls for `sidecar_json`, `agent_spaces_json`, `asp_target_json`, `personas_json`
- Remove `normalizeProjectCode()` function

## Phase 12: Final Cleanup

1. Global search for `sidecar`, `master` (persona context), `blaster` — remove all remaining references in runtime/protocol code. Note: if shared shim types use `SidecarShim` naming, rename or remove those explicitly.
2. Clean up documentation: `CLAUDE.md`, `README.md`, `docs/`
3. `tsc --build` across all packages
4. Run full test suite

---

## Verification

1. `just build` — clean compile, no type errors
2. `just test` — all tests pass (after updating/removing sidecar tests)
3. Start control plane with existing DB — migration runs, projects load correctly with migrated persona and aspTarget-in-backend
4. Create a new project via API with `sessionBackend: { kind: 'asp', harness: 'agent-sdk', aspTarget: 'dev' }` — verify it persists and loads
5. Send a Discord message — verify it goes directly to `runs.enqueue()` without triage
6. Verify wrkq still works using global `CP_WRKQ_DB_PATH`
7. Spawn a smokey ASP agent via ghostmux and run smoke tests end-to-end
8. Grep entire repo for `sidecar`, `blaster`, `agentSpaces` in runtime/protocol code — zero hits (excluding git history, shim types if intentionally retained)
