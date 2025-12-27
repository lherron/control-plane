# Agent Skills Spec Support Design

Date: 2025-12-27
Owner: Rex control-plane + session-pi

## Goals
- Fully support the Agent Skills specification for skills stored in Control Plane.
- Preserve the complete skill directory (SKILL.md + optional resources) across materialize/dematerialize.
- Validate skills on ingest (frontmatter, naming constraints, required fields).
- Keep backward compatibility with existing ProjectSkillCode storage.

## Spec Summary (for design scope)
- A skill is a directory containing `SKILL.md` (required). Optional directories include `scripts/`, `references/`, `assets/`.
- `SKILL.md` must include YAML frontmatter with required `name` and `description` fields. Optional fields include `license`, `compatibility`, `metadata`, `allowed-tools`.
- `name` must be lowercase alphanumeric + hyphens, 1–64 chars, no leading/trailing hyphen, no consecutive hyphens, and must match the skill directory name.
- `description` must be 1–1024 characters, describing what the skill does and when to use it.
- Progressive disclosure: name/description loaded at startup; SKILL.md loaded on activation; resources loaded on demand.
- File references should be relative to the skill root (e.g., `references/REFERENCE.md`).

Reference: https://agentskills.io/specification

## Current State
- CP stores skills in `ProjectConfig.code.skills[]` with fields: name, description, markdown (SKILL.md), contentHash, enabled, priority.
- No representation for additional skill files or directories.
- Session-pi materializes only `SKILL.md` into state dir; optional resources are lost.
- Materialize/dematerialize writes only `SKILL.md` for skills.

## Proposed Design

### 1) Data Model Extensions
Add structured skill metadata + resource tracking for skills, plus parallel catalog references for hooks/tools.

**Shared types** (`@lherron/shared`):
- `ProjectSkillCode` gains optional `frontmatter` fields:
  - `license?: string`
  - `compatibility?: string`
  - `metadata?: Record<string, string>`
  - `allowedTools?: string[]`
- `ProjectSkillCode.skillId?: string` (catalog reference)
- `ProjectSkillResource`:
  - `path: string` (relative to skill root)
  - `contentHash: string`
  - `sizeBytes: number`
  - `mimeType?: string`
  - `lastUpdatedAt: number`
- `ProjectSkillCode.resources?: ProjectSkillResource[]`
- `ProjectHookCode.hookId?: string` (catalog reference)
- `ProjectToolCode.toolId?: string` (catalog reference)

Notes:
- `name` and `description` stay first-class for fast metadata scanning.
- `allowed-tools` is normalized to an array for storage; parsed from frontmatter space-delimited string.
- Catalog IDs are stable identifiers (not ephemeral UUIDs) to ease linking across environments.

### 2) Storage Layout
Persist full skill contents in a shared skill container under the state dir (outside any project), and do the same for hooks/tools. Keep only references + metadata in `projects.json`.

**State directory layout** (new shared skill catalog):
```
REX_STATE_DIR/skills/
  <skillId>/
      SKILL.md
      scripts/
      references/
      assets/
```

**Shared hook/tool catalogs**:
```
REX_STATE_DIR/hooks/
  <hookId>/
    hook.ts
    meta.json

REX_STATE_DIR/tools/
  <toolId>/
    tool.ts
    meta.json
```

**Hook catalog metadata (`meta.json`)**:
```
{
  "hookId": "uuid",
  "name": "hook-name",
  "events": ["PreToolUse", "PostToolUse"],
  "contentHash": "sha256",
  "createdAt": 123,
  "updatedAt": 123
}
```

**Tool catalog metadata (`meta.json`)**:
```
{
  "toolId": "uuid",
  "name": "tool-name",
  "description": "Tool",
  "schema": { "type": "object", "properties": {}, "required": [] },
  "contentHash": "sha256",
  "createdAt": 123,
  "updatedAt": 123
}
```

**Project registry** (`projects.json`):
- Project skill entries become lightweight refs to the shared skill catalog:
  - `skillId` (stable ID in the catalog)
  - `name`, `description`, `contentHash`, `enabled`, `priority`
- Store `resources[]` metadata (paths + hashes) but not file contents.
- Backward compatibility: allow legacy inline `markdown` until the manual move is complete.
- Project hooks/tools become refs to their catalogs:
  - `hookId` / `toolId` plus metadata (name, events/schema, enabled, priority)
  - Project-local inline `typescript` remains supported as a first-class option.

### 3) Materialize / Dematerialize

**Materialize** (CP → filesystem):
- For each skill, create `materialized/skills/<skill-name>/`.
- Write SKILL.md from the shared skill catalog.
- Copy resource files from the shared catalog into the skill directory.
- Update manifest with `resources[]` for skills.
- For hooks/tools, write `materialized/hooks/<name>.ts` and `materialized/tools/<name>.ts` from catalogs.

**Dematerialize** (filesystem → CP):
- For each skill directory:
  - Parse SKILL.md, validate frontmatter, update metadata.
  - Copy all subdirectories (not just scripts/references/assets) into the shared catalog.
  - Record `resources[]` with hashes + sizes.
  - Delete missing files when `deleteMissing=true`.
- For new skill directories, create a catalog skill and add a project skill ref.
- For deletions, remove the project skill ref and optionally GC unused catalog skills.
- For hooks/tools, update the catalog entry if the manifest entry was catalog-backed.
- If a catalog-backed entry is deleted in materialized, remove only the project ref (catalog is retained unless GC is run).

### 4) Validation Rules
Add a validator used by ProjectCodeStore + materializer:
- Must have YAML frontmatter with required `name`, `description`.
- Validate `name` constraints and ensure it matches directory name (on dematerialize).
- Validate `description` length and non-empty.
- Do not validate optional fields beyond parsing; store them as-is.

Validation can be implemented in CP (custom rules) and optionally gated by an external validator (`skills-ref`) for stricter checks.

### 5) Session Runtime Materialization
Update `packages/session-pi/src/skills/materializer.ts`:
- Materialize full skill directory into `stateDir/projects/<projectId>/skills/<skill-name>/` by copying resources from the shared catalog.
- Keep SKILL.md in that directory to preserve relative file references.

### 6) Admin API Extensions (Optional)
- Expose skill resources in `/admin/projects/:projectId/code` response so UI can render resource lists.
- Optional: endpoints to fetch or upload skill resources without the materialize flow.

### 7) Manual Move (No Migration Layer)
- This project is the only deployment target; move existing skills/hooks/tools into the shared catalogs manually.
- No migration compatibility layer is required beyond a one-time manual move.

## Tests
- Validate frontmatter rules (name, description, allowed-tools parsing).
- Round-trip materialize/dematerialize with resources present.
- Deletion propagation when resource files are removed.
- Session-pi runtime materialization includes resources and supports relative references.

## Open Items (Resolved)
- Allow arbitrary subdirectories beyond `scripts/`, `references/`, `assets/` with no warnings.
- Do not enforce `allowed-tools` in permission policy.
- Do not use compression or content-addressed storage for skill resources.

## Additional Consideration: Shared Catalogs (Skills/Hooks/Tools)
We should move skills/hooks/tools into shared containers outside any project so they can be referenced and reused across projects.

Recommended approach:
- Introduce catalogs under `REX_STATE_DIR/skills/<skillId>`, `REX_STATE_DIR/hooks/<hookId>`, `REX_STATE_DIR/tools/<toolId>`.
- Project code entries store catalog IDs plus per-project overrides (enabled, priority). Optionally allow per-project name/description overrides for skills.
- Provide a project-level “link/import” operation that attaches a catalog entry to a project without copying files.
- Support optional GC of unused catalog entries (not referenced by any project) as a maintenance task.

This keeps skills/hooks/tools reusable and composable across projects while preserving per-project enablement and priority.

## Project Config References (Global Catalog)
Project config continues to expose `code.skills/hooks/tools[]`, but entries become catalog-backed when they include a catalog ID:
- `ProjectSkillCode.skillId`
- `ProjectHookCode.hookId`
- `ProjectToolCode.toolId`

Project-local inline entries remain supported as a first-class mode (no catalog ID, inline markdown/typescript).

### Name Collisions & Resolution
- Project references should resolve by catalog ID (not by name).
- If multiple catalog entries share the same `name`, UI/search should warn but resolution is still by ID.

### Overrides & Conflicts
- Project-level overrides for catalog entries are limited to `enabled` only.
- Disallow configuring two active entries with the same `name` within a project (skills, tools, hooks).
- Priority is still project-owned metadata, but if duplicate names exist, the config should be rejected.

## Catalog Integrity Checks (Foundational Lint)
Introduce a lightweight integrity check that runs at admin startup and via an on-demand endpoint:
- Detect dangling project refs (catalog ID not found).
- Detect duplicate names within a project (skills/tools/hooks).
- Report issues as warnings (non-blocking initially).
This is the start of a broader linting/integrity system.

## Pack/Unpack Semantics for Catalog Entries
- Manifest entries include `origin: 'catalog' | 'inline'` and `catalogId` when applicable.
- **Unpack**: resolve catalog entries to materialized files from the catalog store.
- **Pack**:
  - If a catalog-backed file changes: update the catalog entry and refresh hashes/metadata.
  - If a catalog-backed file is deleted: remove only the project reference; catalog retained (GC optional).
  - If a new file appears: default to creating a new catalog entry and add a project ref (configurable if we want project-local by default).

## Consistency Model
- Changes to catalog-backed entries become visible to other projects **after pack** (and their next reload).
- While a project is unpacked, edits are local until packed back into the catalog.

## allowed-tools Visibility
- `allowed-tools` remains informational only.
- Surface it in prompt preview and admin UI metadata views for skills.

## Manifest Clarity
- Add `origin`, `catalogId`, and `projectLocal: true|false` fields to manifest entries.

## Catalog GC vs Dangling Refs (Clarification)
- **Integrity check** flags dangling refs (project points to missing catalog ID).
- **GC** is a maintenance operation that removes catalog entries **not referenced by any project**.
- GC should never delete entries still referenced; it is distinct from integrity checks.
