# Admin‑UI Plan for Recent Capabilities

Date: 2025-12-27
Owner: Rex admin‑ui + control‑plane integration

## Scope
This plan adds admin‑ui surfaces for recently implemented capabilities: catalog‑backed skills/hooks/tools, materialize/pack dev loop, integrity checks, and session‑pi catalog materialization. It also stages UI for PI parity features that require future endpoints (prompt preview, injections, patches, policy). **No backend work is included**; only admin‑ui + API client updates.

## Current UI Baseline
- Pages: Dashboard, Projects, Project Detail (Sessions/Bindings/Settings), Runs, Run Detail, Sessions, Session Detail, Bindings, Gateways, Settings.
- Admin‑ui API client: projects, runs, sessions, bindings, gateways, send message, status.
- Project settings currently edit `rootDir`, `sessionBackend.kind/model/systemPrompt`, and permission policy as a simple enum.

## Design Principles
- Keep project‑level code management in **Project Detail** (new “Code” tab + “Dev Loop” panel).
- Catalog awareness is **additive** (origin badges, catalogId, link to catalog) without breaking inline flow.
- Dev loop is explicit: **Unpack/Pack** with manifest summary and materialized path.
- Integrity checks are lightweight, read‑only warnings.
- P1+ UI surfaces should be hidden behind “feature available” checks until endpoints exist.

## Phase 0 — Foundation (Immediate, uses existing endpoints)
**Goal:** Surface catalog + materialize/dev loop + integrity in admin‑ui.

### 0.1 Project Code Tab (Project Detail)
- Add a new tab: **Code**
- List skills/hooks/tools with:
  - kind, name, enabled, priority, contentHash
  - origin (catalog vs inline), catalogId, projectLocal
  - updatedAt/updatedBy if available (display when present)
- Actions:
  - Create / Edit / Delete / Enable / Disable
  - Promote inline → catalog (set `skillId`/`hookId`/`toolId`)
- Endpoints:
  - `GET /admin/projects/:id/code`
  - `POST /admin/projects/:id/code`
  - `PUT /admin/projects/:id/code/:codeId`
  - `DELETE /admin/projects/:id/code/:codeId`
  - `POST /admin/projects/:id/code/:codeId/enable`
  - `POST /admin/projects/:id/code/:codeId/disable`

### 0.2 Dev Loop Panel (Project Detail)
- Add “Dev Loop” panel (or sub‑panel within Code tab):
  - Unpack / Pack buttons
  - Materialized path display
  - Manifest summary: created/updated/deleted/unchanged
  - Last run timestamp
- Endpoints:
  - `POST /admin/projects/:id/materialize`
  - `POST /admin/projects/:id/dematerialize`

### 0.3 Integrity Check UI
- Add “Integrity” widget (Project Detail and/or Dashboard)
- Button to run `GET /admin/projects/:id/integrity` and show warnings
- Show warning badges on Projects list if issues exist

### 0.4 Project Settings Extensions
- Extend Project settings to include:
  - `codeSource` (`injected` | `materialized`)
  - `materializedDir`
  - `materializedCwd` (`project` | `materialized`)
- Keep system prompt editor; show sync status vs materialized file if available

## Phase 1 — Observability & Debugging (Blocked on PI parity endpoints)
**Goal:** Expose prompt composition and request inspection once endpoints exist.

### 1.1 Prompt Preview Panel (Session or Run Detail)
- Show:
  - base prompt
  - context files (with source)
  - skills/tools/hooks lists
  - project code + injections
  - overrides + final composed prompt
  - token estimate (if provided)
- Endpoint (future): `POST /admin/sessions/:id/prompt/preview`

### 1.2 Request Inspector (Run Detail)
- Show system + user messages sent to model
- Token breakdown per message
- Endpoint (future): `GET /admin/runs/:id/request`

## Phase 2 — Runtime Control (Blocked on PI parity endpoints)
**Goal:** Manage injections, prompt patches, and tool gating when endpoints are live.

### 2.1 Active Injections Panel (Session Detail)
- List active injections (kind, scope, TTL, expiresAt, actor)
- View source (markdown/TS), remove injection
- Endpoints (future):
  - `GET /admin/sessions/:id/injections`
  - `DELETE /admin/sessions/:id/injections/:injectionId`

### 2.2 Inject Code Modal (Session Detail)
- Inject skill/hook/tool with scope + TTL
- Endpoints (future):
  - `POST /admin/sessions/:id/inject/skill`
  - `POST /admin/sessions/:id/inject/hook`
  - `POST /admin/sessions/:id/inject/tool`

### 2.3 Prompt Patches Panel (Session Detail)
- List active patches, allow removal
- Endpoints (future):
  - `GET /admin/sessions/:id/prompt/patches`
  - `DELETE /admin/sessions/:id/prompt/patches/:patchId`

### 2.4 Apply Patch Modal (Session Detail)
- Apply patch with type/target/scope/TTL
- Endpoint (future): `POST /admin/sessions/:id/prompt/patch`

### 2.5 Tool Policy Panel (Session Detail or Project Settings)
- View and edit tool allow/deny/require‑approval lists
- Endpoint (future): policy/config patch endpoints

## Phase 3 — Catalogs & Skill Resources (Optional, medium priority)
**Goal:** Manage shared catalogs and skill resources in UI.

### 3.1 Catalog Browser (New Top‑Level Page)
- Tabs: Skills | Hooks | Tools
- List entries, metadata, usage counts (projects referencing)
- Create/Edit/Delete catalog entries
- Add “link to project” flow

### 3.2 Skill Resource Viewer
- View resource tree under skill directories
- File preview/download, hashes, sizes
- Optional editor for SKILL.md in catalog context

## Phase 4 — Audit & Advanced (Optional)
- Audit log page for code CRUD, injections, patches, policy changes
- Prompt history timeline + diff between runs
- Guardrails dashboard (when policy endpoints exist)

## API Client Work (admin‑ui)
- Add API methods for:
  - Project code CRUD + enable/disable
  - Materialize/dematerialize
  - Integrity check
  - (Future) prompt preview/request inspector, injections, patches, policies
- Update admin‑ui types to align with control‑plane types:
  - `SessionBackendConfig.kind` should match `pi|agent-sdk|mock|playback` (currently uses `pi-session|agents-sdk-session`)
  - `PermissionPolicy` should include `alwaysAllowTools` structure
  - Add `ProjectSkillCode/ProjectHookCode/ProjectToolCode` types with catalogId/frontmatter/resources fields

## UX Notes
- Use clear badges for origin (`catalog` vs `inline`), and show catalogId on hover/copy.
- Dev loop actions should show confirmation + results summary.
- Integrity warnings are non‑blocking but visible at project list level.
- Hide P1+ panels until endpoints exist (feature flag or capability check).

