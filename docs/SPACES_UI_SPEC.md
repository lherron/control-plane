# Spaces UI Specification (agent-spaces only)

Date: 2025-12-27

## Summary

`spaces-ui` is a dedicated UI for **authoring and operating Agent Spaces**:

- Manage the **global catalog** (skills, hooks, tools, commands)
- Manage **spaces** (refs + local items) stored on disk
- **Compose** multiple spaces, preview merge results + conflicts
- **Materialize/build** spaces into Claude Code plugin directories
- **Pack/unpack** spaces as `.aspk` archives for distribution
- **Promote / inject** code between space-local items and the global catalog (forking + publishing)

It intentionally excludes Rex “control-plane” operations (sessions, runs, bindings, gateways, permissions, etc.).

This spec is informed by:
- repo overview in `README.md`
- the requirements and concepts in `AGENT_SPACES_SPEC.md`
- the implementation shape and APIs implied by `AGENT_SPACES_IMPLEMENTATION_PLAN.md`
- UI patterns + component conventions in `packages/admin-ui`

---

## Goals

1. **Single purpose:** ship a small UI that does only “agent-spaces” workflows.
2. **Fast authoring loop:** create/edit catalog + space content, preview composition, materialize outputs quickly.
3. **Composable-first UX:** make precedence + conflicts visible and actionable (reorder spaces, rename items, inspect winners).
4. **Disk is source of truth:** all state maps cleanly to the on-disk agent-spaces layout (`~/.asp/...` by default).
5. **Re-use existing UI language:** match `packages/admin-ui` structure (React + Vite + Tailwind + Radix, toasts, tables).

## Non-goals

- Control-plane admin operations (spaces as runtime sessions), including session lifecycle, bindings, gateways, audits, guardrails.
- Running interactive Claude Code sessions *inside the browser* (pty/terminal embedding is post-MVP).
- Tool execution/MCP server generation (explicitly deferred in `AGENT_SPACES_SPEC.md`).
- Managing Claude Code “pass-through” files (e.g. `agents/*.md`, `.lsp.json`, `.mcp.json`) as first-class items in MVP (these should be preserved and optionally surfaced read-only).

---

## Design system (spaces-ui)

This is an authoring tool, not a dashboard. The UI should feel like a **workbench**: layered, inspectable, and precise.

### Aesthetic direction: “Strata Workbench”

Composition is the heart of agent-spaces, so the UI’s visual language should make **layering** intuitive:
- Each space in a composition is a **layer** with a deterministic color (hash of space name).
- Merge results read like a “cross-section”: winners sit on the top layer; conflicts are stacked.

### Palette

Borrow the admin-ui token approach (OKLCH + CSS variables), but tune it for authoring:
- **Base**: deep graphite backgrounds with paper-like “card” surfaces
- **Accents**: one warm primary + per-space “layer” colors used for chips/badges
- **Status**: healthy/warning/error aligned to admin-ui status tokens

Space “layer colors” should:
- Be auto-assigned (hash → hue) but user-overridable in Settings.
- Always have readable text (auto-pick foreground based on contrast).

### Typography

Admin UI already establishes a font stack; spaces-ui should introduce a stronger editor identity:
- **Display/UI**: a distinctive display face for navigation + headings (avoid default system vibes).
- **Body**: a clean sans for dense tables and forms.
- **Mono**: a legible mono for IDs, refs (`skill:foo`), paths, and diffs.

### Motion & interaction

Use motion to clarify state changes (not decoration):
- Drag reorder in Compose should “lift” a layer and reflow preview with a short, crisp transition.
- Conflict rows should animate when precedence changes (winner badge swaps).
- Editor saves should have subtle, non-modal confirmation (toast + inline “Saved” timestamp).

### Layout primitives

Spaces-ui needs split-pane density that admin-ui does not:
- **List → inspector** layouts (table left, detail right)
- **Tri-pane Compose** (layers | merged tree | inspector/diff)
- **Editors with preview** (markdown split, TypeScript with diagnostics panel)

---

## Target users & scenarios

- **Space author** curating reusable skill/hook/tool/command libraries.
- **Operator** composing spaces for a specific project run (e.g. `dnd,imagegen,animestyles`).
- **Publisher** packaging spaces into `.aspk` archives to share with others.

---

## Core concepts (UI language)

### Catalog vs Space

- **Catalog**: global library, default root `~/.asp/catalog`.
- **Space**: curated selection, default root `~/.asp/spaces/<space>/`.
- A space references catalog items via **refs** and can also define **local** items.

### Refs + Local

- **Refs** are stable pointers like `skill:code-review` or `hook:pre-tool-guard`.
- **Local** items live inside the space directory and are tracked by `.asp/space.json`.
- Local items should be treated as “owned by this space” and are the primary authoring surface.

### Composition

- A composition is an ordered list of spaces.
- Merge precedence is **last space wins** (per current agent-spaces merge behavior).
- The UI must make ordering obvious and allow reordering.

### Materialization

- “Materialize” writes a merged output directory in **Claude Code plugin format** (default) or a **standalone** output.
- “Build” is treated as “materialize a single space to a chosen output directory”.

### Archives

- `.aspk` archives are portable exports of a space.
- The UI surfaces checksum validation and metadata (createdAt/createdBy/version).

### Promote vs Inject (catalog ↔ space)

Agent-spaces supports two important “directional” workflows that the UI should treat as first-class:

- **Inject**: copy a catalog item into a space as a new **local** item (a fork you can edit).
- **Promote**: publish a space-local item into the **global catalog** (reusable across spaces).

The UI should always show *exactly* what will happen (paths created/updated, ids used, and any overwrite risk).

---

## Information architecture

### Navigation (left sidebar)

1. **Spaces**
2. **Catalog**
3. **Compose**
4. **Archives**
5. **Settings**

### Routes (suggested)

- `/spaces`
- `/spaces/:spaceName` (or `:spaceId` if using an internal id)
- `/catalog/:type` where `type ∈ {skills,hooks,tools,commands}`
- `/catalog/:type/:id`
- `/compose`
- `/archives`
- `/settings`

---

## UX requirements (by surface)

### Global UX requirements

- **Command palette (Cmd/Ctrl+K)** for:
  - Jump to space / catalog item
  - Create: space, local item, catalog item
  - Run: resolve, materialize, pack/unpack, validate
- **Keyboard-first authoring**: tab focus order, shortcuts surfaced in tooltips/menus.
- **Dirty state & safe navigation**: warn before leaving editors with unsaved changes; show per-file “dirty” badges.
- **Copy-first ergonomics**: every id/ref/path has a one-click copy affordance (`skill:foo`, absolute path, outputDir).
- **Predictable empty states**: each surface has an opinionated “first run” CTA (e.g. “Create your first space”, “Import an archive”).
- **A11y baseline**: WCAG AA contrast, visible focus ring, no color-only meaning (conflicts/status need labels + icons).

### 1) Spaces (list)

Must provide:
- Search by name/path/description.
- Create a space:
  - name, description, location (“global” under `ASP_SPACES_DIR`, or “custom path”)
  - option to “seed from template” (empty, coding, writing) (template system can be post-MVP).
- Import a space from `.aspk` (unpack wizard).
- Quick stats per space:
  - refs count (and/or breakdown by type)
  - local items count (and/or breakdown)
  - last materialize/build time (if available via recent manifest and/or server-side op history)
  - warnings badge (missing refs, missing local files, conflicts detected in a common composition).

Nice-to-have:
- “Open in Finder/Explorer” action.
- “Copy `asp run …`” action (for a single space).
- “Promote…” entry point (publish a local item to catalog).
- “Inject…” entry point (fork a catalog item into this space).

### 2) Space detail

Recommended tabs:

**Overview**
- Description editor.
- On-disk location, last updated times.
- Quick actions: Build/Materialize, Pack, Add refs, Create local item.

**Refs**
- List current refs grouped by type.
- Add refs via searchable catalog picker.
- Remove refs.
- Highlight missing refs (catalog item no longer exists).
- Show ref “health” (exists, content hash if available, last updated timestamp).

**Local**
- List local skills/hooks/tools/commands from `.asp/space.json`.
- Create local item (template + file creation):
  - skill: creates `skills/<name>/SKILL.md`
  - hook: creates `hooks/src/<name>.ts`
  - tool: creates `tools/src/<name>.ts`
  - command: creates `commands/<name>.md`
- Edit local item metadata that lives in `.asp/space.json` (path, description, hook events).
- Open/edit the underlying file (markdown or TypeScript editor).
- Delete local item (remove from `.asp/space.json`; optionally delete files).
- Promote local item → catalog (with id mapping UI).
- Convert ref → local (inject) for “fork then edit”.

**Build**
- Build/materialize this single space:
  - output dir (default `dist/` under space)
  - format: `plugin` | `standalone`
  - clean output toggle
- Show results:
  - output path + open/copy buttons
  - counts per type
  - list of generated files (manifest-driven)
  - build errors with surfaced TypeScript diagnostics.
- Provide a “Preview” mode (resolve without writing) to show what would be emitted.

Nice-to-have:
- Skill resource browser for local skills (file tree + preview, upload, delete).
- “Pass-through files” panel (read-only) for `agents/`, `.lsp.json`, `.mcp.json`, and other plugin-supported artifacts that agent-spaces should preserve but does not model as catalog items.

### 3) Catalog (browser + editor)

Catalog home (`/catalog/:type`) must provide:
- Tabs: Skills | Hooks | Tools | Commands
- Search by id/name/description.
- Create new catalog item (with templates).
- Edit existing item:
  - Skill: markdown editor + preview, plus resource browser
  - Hook/Tool: TypeScript editor + extracted JSDoc metadata view (events, description, timeout)
  - Command: markdown editor + frontmatter form (name/description/allowedTools)
- Delete catalog item.
- “Add to space…” quick action (pick a space, appends ref).
- “Inject to space…” quick action (fork as local into a chosen space).

Nice-to-have:
- Usage count: how many spaces reference `skill:x` (computed by scanning spaces roots).
- Content hash display + copy button.
- “Promote from space…” action (pick a space local item and publish to catalog).

### 4) Compose (multi-space)

Compose is the “center of gravity” for agent-spaces:

Must provide:
- Multi-select spaces, ordered list with drag-and-drop reorder.
- Preview merged result (“resolve”):
  - grouped by type (skills/hooks/tools/commands)
  - show per-item source (“from space X”)
  - show conflicts list with winners
- Make merge semantics explicit in the UI:
  - skills/tools/commands/settings: last space wins
  - hooks: merged by event; ordering shown explicitly
- Materialize merged output:
  - output dir (defaults under `ASP_TEMP_DIR/merged-…` or user-chosen)
  - format: `plugin` | `standalone`
  - clean output toggle
  - show manifest and conflicts

Recommended layout (tri-pane):
- **Left:** “Layers” list (spaces in order, colored)
- **Middle:** merged tree (type → item), with badges for conflicts + winners
- **Right:** inspector (origin stack, preview of emitted file path, diff for winner vs runner-up)

Run integration:
- MVP: generate runnable commands and copy-to-clipboard:
  - `asp run spaceA,spaceB[,spaceC]`
  - `claude --plugin-dir <outputDir>` (when materialized)
- Optional MVP: “Run (print mode)” for non-interactive invocations (`claude --print`) and stream stdout.

Post-MVP:
- Embedded terminal (xterm.js + pty server) for interactive `claude` sessions.
- Optional “extends/inheritance” support for spaces (if adopted): expose an `extends` field and visualize the resulting effective space as `base -> derived` in addition to composition.

### 5) Archives

Must provide:
- Pack wizard:
  - choose a space
  - choose output `.aspk` path
  - set createdBy (default `$USER`)
- Validate wizard:
  - choose `.aspk`
  - display meta + checksum validity
- Unpack wizard:
  - choose `.aspk`
  - choose destination (either named space under `ASP_SPACES_DIR` or custom path)
  - prevent overwrite unless explicitly confirmed

Nice-to-have:
- Catalog library packs (post-MVP if supported by agent-spaces/asp-cli):
  - pack selected catalog items to a `.aspk`
  - import catalog archive into local catalog (with preview + conflict handling)

### 6) Settings

Must provide:
- Configure dirs (mirrors `packages/asp-cli`):
  - `ASP_CATALOG_DIR`
  - `ASP_SPACES_DIR`
  - `ASP_TEMP_DIR`
- “Effective config” view showing resolved paths.
- Claude integration settings:
  - `claude` binary path override (optional; defaults to `claude` in PATH)
  - temp dir cleanup policy (delete on success; keep N hours; keep always) (policy can be post-MVP).
  - temp dir cleanup action (UI equivalent of an `asp clean` command) to remove old `merged-*` directories safely.
- Layer color overrides (space name → color mapping).
- Editor preferences: autosave, format-on-save (hooks/tools), markdown preview mode.

---

## Architecture

### Frontend

- New package: `packages/spaces-ui`
- Stack: React + Vite + TypeScript + Tailwind (align with `packages/admin-ui`)
- UI primitives: Radix + the existing shadcn-ish components/patterns in `packages/admin-ui`

Design notes:
- Keep the same layout patterns: sidebar navigation, top header, “table + editor modal” flows.
- Use the same conventions: `useApiData`/`useApiMutation` hooks pattern, toast context, error boundary.

### Backend (“spacesd”)

Because the UI needs filesystem access, it requires a local backend service.

Recommended implementation:
- New package: `packages/spaces-api` (or add `asp serve` to `packages/asp-cli`)
- Runs on `127.0.0.1` and is not intended to be exposed publicly.
- Uses `@lherron/agent-spaces` directly:
  - `Catalog`, `SpaceStore`, `Materializer`, `packSpace`, `unpackSpace`, `validateArchive`
- Provides a small HTTP API for the UI.

Security:
- Restrict all filesystem operations to configured roots (catalog/spaces/temp) unless explicitly allowed.
- Validate/sanitize all path inputs (no `..`, no absolute paths unless in allowlist).
- Optional token header for protection if bound beyond localhost.
- Enforce origin checks for browser clients (deny unexpected `Origin` values) to mitigate CSRF on localhost.

---

## Data model (UI-level)

UI should treat these as primary entities:

- **SpaceSummary**: `{ name, path, description?, refsCount, localCount, lastBuiltAt?, warnings[] }`
- **SpaceDetail**:
  - `spaceJson` (`.asp/space.json`)
  - `refs[]` (catalog refs)
  - `local{skills,hooks,tools,commands}` (local entries)
  - derived “resolved view” for preview (optional, on-demand)
- **CatalogItemSummary**: `{ type, id, name?, description?, updatedAt?, contentHash? }`
- **CatalogItemDetail**: includes raw markdown/ts + parsed frontmatter/jsdoc
- **ResolvedMerge**: merged items + `conflicts[]` + summary
- **MaterializeManifest**: output dir + file list + conflicts

---

## HTTP API (draft)

The API is intentionally small and mirrors agent-spaces operations.
All responses are JSON unless noted.

### Config

- `GET /api/config`
  - returns effective `{ catalogDir, spacesDir, tempDir, claudePath? }`
- `PATCH /api/config`
  - allows updating persisted config (if using a config file) or returns guidance if env-driven.

### Spaces

- `GET /api/spaces`
- `POST /api/spaces`
  - create/init a space
- `GET /api/spaces/:space`
- `PATCH /api/spaces/:space`
  - update description, etc
- `DELETE /api/spaces/:space`

Files (for local editing):
- `GET /api/spaces/:space/file`
  - query: `?path=<relative-path-within-space>`
- `PUT /api/spaces/:space/file`
  - body: `{ path, content }`

Refs:
- `POST /api/spaces/:space/refs`
  - body: `{ refs: string[] }` (e.g. `["skill:code-review"]`)
- `DELETE /api/spaces/:space/refs`
  - body: `{ ref: string }`

Local entries:
- `POST /api/spaces/:space/local/:type`
  - type: `skills|hooks|tools|commands`
  - create + write template file + update `.asp/space.json`
- `PATCH /api/spaces/:space/local/:type/:name`
  - update entry fields like `path`, `description`, `events`
- `DELETE /api/spaces/:space/local/:type/:name`
  - optionally delete files

Promote / inject:
- `POST /api/spaces/:space/promote`
  - body: `{ type, name, catalogId?, overwrite? }`
- `POST /api/spaces/:space/inject`
  - body: `{ catalogRef, asLocalName?, overwrite? }`

Build/materialize:
- `POST /api/spaces/:space/materialize`
  - body: `{ outputDir, format, clean }`

### Catalog

- `GET /api/catalog`
  - optional query: `?type=skills|hooks|tools|commands`
- `POST /api/catalog/:type`
  - create a new item
- `GET /api/catalog/:type/:id`
- `PUT /api/catalog/:type/:id`
- `DELETE /api/catalog/:type/:id`

Skill resources:
- `GET /api/catalog/skills/:id/resources`
- `POST /api/catalog/skills/:id/resources`
  - upload new resource (multipart or base64 JSON)
- `DELETE /api/catalog/skills/:id/resources`
  - body: `{ path }`

### Compose

- `POST /api/compose/resolve`
  - body: `{ spaces: string[] }` (ordered)
- `POST /api/compose/materialize`
  - body: `{ spaces: string[], outputDir, format, clean }`

Optional jobs API (recommended if build/materialize emits logs or takes >1s):
- `POST /api/jobs/materialize`
- `POST /api/jobs/resolve`
- `GET /api/jobs/:id`
- `GET /api/jobs/:id/events` (SSE stream: logs + progress)

### Archives

- `POST /api/archives/pack`
  - body: `{ space, outputPath, createdBy? }`
- `POST /api/archives/validate`
  - body: `{ archivePath }`
- `POST /api/archives/unpack`
  - body: `{ archivePath, outputDir }`

---

## Error handling & diagnostics

- Surface file/path errors with actionable messages:
  - missing space (`.asp/space.json` absent)
  - missing catalog refs
  - invalid frontmatter/jsdoc
  - TypeScript transpile errors (show excerpt + file path)
- Follow admin-ui patterns:
  - `InlineError` with retry
  - toast success/failure for mutations

Also:
- Provide a “Diagnostics” drawer for the last operation (resolve/build/materialize/pack):
  - inputs, output paths, timings
  - logs and structured errors
  - copy-to-clipboard for bug reports

---

## Phase plan

### MVP (spaces-ui v0)

1. Spaces list + detail (refs/local editor, description)
2. Catalog browser + item editor
3. Compose: resolve preview + materialize merged output
4. Archives: pack/unpack/validate flows
5. Settings: configure dirs + copy run commands

### Post-MVP

- Interactive conflict resolution UI:
  - reorder spaces, rename items, “open winner source”
  - optional “conflict report” export (markdown/json)
- Promote/inject workflows (catalog ↔ space) once agent-spaces/asp-cli exposes stable APIs
- Embedded terminal for interactive `claude` runs
- Integrity checker:
  - dangling refs, missing local files, path traversal guards, duplicate names
- Catalog versioning support (if adopted in agent-spaces)
- Dematerialize/sync back from output → space
- Watch mode integration (`asp build --watch` equivalent)
- Tool execution integration (MCP generation) once agent-spaces supports it
- Space inheritance UI (`extends`), if the model is adopted beyond composition
