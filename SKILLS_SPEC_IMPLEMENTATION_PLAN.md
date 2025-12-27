# Agent Skills Catalog Implementation Plan

Date: 2025-12-27
Owner: Rex control-plane + session-pi

This plan implements the shared catalog model for skills/hooks/tools described in `SKILLS_SPEC_SUPPORT_DESIGN.md`, including catalog references in space config, pack/unpack semantics, and integrity checks. It assumes a **manual move** (no migration layer), because this space is the only deployment target.

## Goals
- Full Agent Skills spec support (skill directories with `SKILL.md` + resources).
- Shared catalogs for skills/hooks/tools under `REX_STATE_DIR` with stable IDs.
- Space config references catalog entries via `skillId` / `hookId` / `toolId`.
- Pack/unpack updates catalogs for catalog-backed entries.
- Add foundational integrity checks (dangling refs + same-name duplicates).

## Non‑Goals
- No compression or content-addressed storage for resources.
- No path‑safety enforcement (e.g., symlink escapes) at this stage.
- No optional field validation beyond parsing.
- No automatic migration layer; manual move only.

## Current State (baseline)
- Skills stored inline in `spaces.json` as `SpaceSkillCode` with `markdown` only.
- Hooks/tools stored inline as TypeScript strings in `spaces.json`.
- Materialize/dematerialize supports only SKILL.md (skills) and TS files (hooks/tools).
- Session-pi materializes skills/tools to `REX_STATE_DIR/spaces/<spaceId>/...`.

## Decisions (final)
- Catalog IDs are **stable** and are the primary reference.
- Resolution is by **ID** (not name). UI may warn on name collisions.
- Space overrides on catalog entries: **enabled only**.
- Disallow duplicate active entries with the same name within a space (skills/tools/hooks).
- Pack always updates the catalog for catalog-backed entries.
- Global changes are visible to other spaces **after pack** and reload.
- `allowed-tools` is informational only; surface in prompt preview/admin UI.

## Architecture Summary

### Shared catalogs (state dir)
```
REX_STATE_DIR/skills/<skillId>/
  SKILL.md
  scripts/
  references/
  assets/
  ... (arbitrary subdirs)

REX_STATE_DIR/hooks/<hookId>/
  hook.ts
  meta.json

REX_STATE_DIR/tools/<toolId>/
  tool.ts
  meta.json
```

### Space config references
- `SpaceSkillCode.skillId`
- `SpaceHookCode.hookId`
- `SpaceToolCode.toolId`

Catalog-backed entries keep minimal metadata in space config (name, description/schema/events, enabled, priority). Inline entries are still supported as space-local entries.

### Manifest additions
- `origin: 'catalog' | 'inline'`
- `catalogId` (when catalog-backed)
- `spaceLocal: boolean`

## Implementation Steps

### Phase 0 — New Types + Catalog Metadata (no behavior changes yet)
1) **Shared types** (`@lherron/shared`)
   - Add catalog ID fields to `SpaceSkillCode`, `SpaceHookCode`, `SpaceToolCode`.
   - Add resource metadata for skills (already in design).
   - Add manifest fields: `origin`, `catalogId`, `spaceLocal`.
2) **Catalog meta schemas**
   - Define `HookCatalogMeta` and `ToolCatalogMeta` interfaces (hook/tool ID, name, events/schema, hash, timestamps).

### Phase 1 — Catalog Storage Layer
3) **Catalog storage helpers** (control-plane)
   - `SkillCatalogStore`: read/write SKILL.md + resource files under `REX_STATE_DIR/skills/<skillId>`.
   - `HookCatalogStore`: read/write `hook.ts` + `meta.json`.
   - `ToolCatalogStore`: read/write `tool.ts` + `meta.json`.
   - Compute content hashes from raw bytes (no compression).
4) **SpaceCodeStore updates**
   - Support create/update for catalog-backed entries by writing to catalog store.
   - Allow space-local inline entries as first-class (no catalog ID).
   - Enforce duplicate-name rule within a space (skills/tools/hooks).

### Phase 2 — Materialize / Dematerialize (catalog-aware)
5) **Materializer (control-plane)**
   - When entry has catalog ID: materialize from catalog store.
   - When space-local inline: materialize from inline content.
   - Write `origin`, `catalogId`, `spaceLocal` into manifest entries.
6) **Dematerializer (control-plane)**
   - For catalog-backed entries: update the catalog on file changes.
   - For space-local entries: update inline content in `spaces.json`.
   - Deleted catalog-backed entry: remove space ref only; catalog remains.
   - New files: default create catalog entry + space ref (configurable). 

### Phase 3 — Session Runtime Materialization
7) **session-pi**
   - Update skill materializer to fetch full skill directories from catalog store.
   - Continue to write runtime copies into `REX_STATE_DIR/spaces/<spaceId>/skills/<name>`.

### Phase 4 — Integrity Checks (Foundational Lint)
8) **Integrity checker**
   - Validate dangling catalog IDs.
   - Validate duplicate names within a space.
   - Expose results in:
     - Admin startup log warnings
     - Optional admin endpoint `/admin/spaces/:id/integrity`

### Phase 5 — Manual Move
9) **Manual move script / checklist**
   - Export inline skills/hooks/tools from space config to catalogs.
   - Update space code entries to reference `skillId/hookId/toolId`.
   - Verify integrity checker output is clean.

## Test Plan
- Unit tests for catalog stores (read/write, hashes).
- Materialize/dematerialize round‑trip for catalog-backed and inline entries.
- Space duplicate-name rejection (skills/tools/hooks).
- Integrity checker: dangling refs + duplicates.
- session‑pi uses catalog-backed skill resources.

## Rollout / Verification
- Use a test space to validate pack/unpack → catalog updates → pack changes visible across spaces.
- Confirm “local changes until pack” semantics by editing materialized files without packing.
- Verify prompt preview shows `allowed-tools` when present in frontmatter.

## Open Questions (None)
All decisions are captured above and in `SKILLS_SPEC_SUPPORT_DESIGN.md`.
