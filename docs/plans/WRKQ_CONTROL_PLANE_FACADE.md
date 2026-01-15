# WRKQ Control-Plane Facade (CLI-backed) - Design and Implementation Plan

Date: 2025-12-30
Owner: control-plane + wrkq

## Summary
Rewrite the control-plane WRKQ API to use the wrkq CLI as the only reader/writer, add a control-plane actor directory, add explicit cross-project move/copy endpoints, and introduce a control-plane index DB for fast cross-project views (tree/inbox/search) while keeping per-project DBs authoritative and isolated.

This plan assumes:
- CLI will write concurrently with the control-plane.
- `event_log` is authoritative for audits/patch/watch.
- Per-project WRKQ DBs remain the source of truth.

## Goals
- True facade semantics with correct WAL/locking and `event_log` writes.
- Cross-project task movement and assignment without breaking per-project isolation.
- Stable actor identity across projects.
- Fast cross-project aggregation without opening every DB per request.
- Minimal changes to per-project wrkq schema; keep dependency-free local DBs.

## Non-goals
- Global physical merge of all WRKQ DBs.
- Replacing wrkq CLI UX; the CLI remains the primary local interface.

## Current State (for implementation context)
- Control-plane uses sql.js to read/write per-project DBs and exports to file.
  - `packages/control-plane/src/services/wrkq-db.ts`
  - `packages/control-plane/src/wrkq-router.ts`
- This approach does not respect WAL or concurrent writes and bypasses `event_log`.
- Cross-project aggregation currently loops all projects and applies per-project limit.

## Decision: Global Actor Identity vs Per-project Aliases
Recommendation: **Global identity with consistent slug across projects**, plus a control-plane directory.

Rationale:
- Cross-project assignment requires unambiguous identity.
- Slug is already the primary identifier in CLI (`--as`, `WRKQ_ACTOR`).
- Slug collisions can be managed at the control-plane directory level.

Design:
- Control-plane maintains a global actor directory:
  - `actor_id` (global UUID or ULID)
  - `slug` (canonical, unique)
  - `display_name`
  - `role` (human, agent, system)
  - `meta`
- Per-project `actors` table stores the same slug and role.
- Per-project `actors.meta` stores `{"cp_actor_id":"..."}` to link back.
- Control-plane resolves any incoming actor header to a global actor, then ensures the per-project actor exists (create if missing via `wrkqadm actors add`).

Fallback:
- Optional alias map per project (future). If you need per-project slug overrides, store them in the CP directory (but keep canonical slug for cross-project API).

## Decision: Global Task Slugs
Recommendation: **Keep task slugs per project; do not enforce global uniqueness.**

Rationale:
- Slugs are human-friendly and naturally collide across projects.
- For global reference, use a composite key.

Global task identity:
- Canonical: `projectId:taskUUID`
- Readable: `projectId:taskID` (friendly ID, like `T-00031`)
- Provide both in API responses.

## API Surface (Facade)

### Per-project (existing, CLI-backed)
- `GET /admin/wrkq/:projectId/containers/tree`
- `GET /admin/wrkq/:projectId/tasks`
- `GET /admin/wrkq/:projectId/tasks/:taskId`
- `POST /admin/wrkq/:projectId/containers/:containerId/tasks`
- `PATCH /admin/wrkq/:projectId/tasks/:taskId`
- `POST /admin/wrkq/:projectId/tasks/:taskId/comments`
- `POST /admin/wrkq/:projectId/tasks/:taskId/archive`
- `POST /admin/wrkq/:projectId/tasks/:taskId/restore`
- `DELETE /admin/wrkq/:projectId/tasks/:taskId`
- `GET /admin/wrkq/:projectId/tasks/:taskId/relations`
- `POST /admin/wrkq/:projectId/tasks/:taskId/relations`
- `DELETE /admin/wrkq/:projectId/tasks/:taskId/relations/:toTaskId/:kind`

### Cross-project (new or reworked)
- `GET /admin/wrkq/containers/tree` -> from CP index (fast) with `projectId`/`projectName`.
- `GET /admin/wrkq/tasks` -> from CP index by default; `?source=live` to aggregate live (slow).
- Cross-project inbox view: filter tasks where `path` starts with `inbox/` across all projects (no new container). Expose as `GET /admin/wrkq/inbox` or `GET /admin/wrkq/tasks?path=inbox/**`.
- `POST /admin/wrkq/tasks/:globalTaskId/move`
  - Body: `{ toProjectId, toContainerPath, copyAttachments?, linkRelation? }`
  - Behavior: copy task (with comments + relations as metadata), optionally archive source, create relation between source and dest.
- `POST /admin/wrkq/tasks/:globalTaskId/copy`
  - Same as move but does not modify source.
- `GET /admin/wrkq/actors` / `POST /admin/wrkq/actors` / `PATCH /admin/wrkq/actors/:actorId`
  - Control-plane actor directory API.

## CLI-backed Facade Implementation

### CLI wrapper
Introduce a thin wrapper in control-plane:
- `WrkqCli` service spawns `wrkq` or `wrkqadm` with args.
- Supports `--db` and `--as` for actor.
- Uses `--json` / `--ndjson` for parseable output.
- Configurable binary path via env: `WRKQ_BIN` and `WRKQADM_BIN`.

Suggested call pattern:
- `CP_WRKQ_DB_PATH` (preferred) or `WRKQ_DB_PATH` (legacy) or `--db` set to project DB path.
- `--as` set to canonical actor slug.
- `--json` for single objects, `--ndjson` for streams.

### Endpoint to CLI mapping (core)
- Tree: `wrkq tree --json [path]` (uses `--open` or `-a` as needed)
- List tasks (per project): `wrkq find --json [path] --state <filter>`
- Task detail: `wrkq cat --json <task>` (includes comments + relations)
- Create task: `wrkq touch <path> -t <title> -d <desc> --priority X --assignee <slug>`
- Update task: `wrkq set <taskId> --state ... --priority ... --assignee ...`
- Comments: `wrkq comment add <taskId> -m <body> --meta <json>`
- Relations: `wrkq relation add|rm|ls ... --json`
- Archive/restore: `wrkq set <taskId> --state archived|open`
- Delete: `wrkq rm <taskId> [--purge]`

Notes:
- `wrkq cat --json` includes comments and relations; use this for move/copy.
- `wrkq watch --ndjson --follow` streams event_log for indexing.

### Actor provisioning
Control-plane ensures per-project actor exists:
- If missing, run `wrkqadm actors add <slug> --role <role> --name <display>`.
- Keep global actor directory as source of truth.

### Concurrency
Because CLI and control-plane will write concurrently:
- Avoid sql.js and direct file writes.
- Use CLI for all writes (SQLite WAL will serialize writes).
- Optional per-project write queue in CP to avoid contention spikes.

## Cross-project Move/Copy Semantics

### Move flow (CLI only)
1. Fetch source task via `wrkq cat --json` (includes comments + relations).
2. Create destination task via `wrkq touch` (slug may collide; fallback to `slug-<shortid>` if needed).
3. Recreate comments via `wrkq comment add`:
   - Use `--as` for original actor slug if available.
   - Store original `created_at`, `source_task_id`, `source_project_id` in `meta`.
4. Optionally copy attachments (if allowed):
   - Use `wrkq cp --with-attachments` when source and dest are in same DB (not possible cross-project).
   - For cross-project: copy files at CP layer or add a `wrkqadm attach import` helper (future).
5. Link tasks via `wrkq relation add <src> relates_to <dest>` or a new `moved_to` kind (if added).
6. Archive or cancel source task (`wrkq set --state archived` or `cancelled`).

### Required API fields
- `globalTaskId` (projectId:taskUUID or projectId:taskID)
- `toProjectId`, `toContainerPath`
- `copyAttachments` (boolean)
- `preserveAssignee` (boolean)

### Behavior notes
- Task IDs are per-project, so response must include `global_task_id`.
- Comments are immutable; preserve attribution via `--as` and meta.
- Attachments need explicit policy and/or additional tooling.

## Control-plane Index DB

### Purpose
- Fast cross-project queries for tree/inbox/global search.
- Avoid opening every project DB on every request.

### Usage recommendation
- Use index DB for cross-project endpoints (`/admin/wrkq/tasks`, `/admin/wrkq/containers/tree`).
- Per-project endpoints remain live via CLI for freshness.
- Provide `?source=live` for debugging or strict freshness.

### Update strategy
- Initial snapshot: per-project `wrkq tree --json` + `wrkq find --json`.
- Incremental updates: per-project `wrkq watch --ndjson --follow` stream from `event_log`.
- On restart: resume `watch` from last indexed event ID per project.

### Minimal schema sketch
- `projects (project_id, name, db_path, enabled, last_indexed_event_id, updated_at)`
- `tasks (project_id, task_uuid, task_id, slug, title, state, priority, kind, path, assignee_slug, updated_at, etag)`
- `containers (project_id, container_uuid, container_id, slug, title, path, parent_uuid, updated_at)`
- Optional `task_relations` (for cross-project graph queries)

### Index correctness
- Event log is authoritative; index is derived.
- If indexing falls behind, live queries remain available.

## Implementation Plan (Phased)

### Phase 0: Prep
- Add `WRKQ_BIN` and `WRKQADM_BIN` config support in control-plane.
- Add `WrkqCli` wrapper with:
  - `runJson`, `runNdjson`, `runText`
  - common error parsing
  - per-project DB path resolution

### Phase 1: CLI-backed Router
- Replace sql.js database calls in `wrkq-router.ts` with CLI calls.
- Keep API shape stable.
- Remove `services/wrkq-db.ts` usage for reads/writes in WRKQ router.

### Phase 2: Actor Directory
- Add CP actor directory (SQLite or JSON in `state/`).
- Add `GET/POST/PATCH /admin/wrkq/actors`.
- Implement `ensureActor(projectId, actorSlug)` using `wrkqadm actors add`.

### Phase 3: Cross-project Move/Copy
- Add endpoints `POST /admin/wrkq/tasks/:globalTaskId/move` and `/copy`.
- Implement CLI orchestration using `wrkq cat --json` + `touch` + `comment add` + `relation add`.
- Add metadata for provenance.

### Phase 4: Index DB
- Add `wrkq-index` service with:
  - initial full sync per project
  - per-project watch process via `wrkq watch --ndjson --follow`
  - resume after restart
- Switch cross-project endpoints to index by default.

### Phase 5: Hardening
- Add per-project write queue (optional).
- Add metrics: index lag, CLI error rates, per-project health.
- Add integration tests for cross-project move/copy.

## Required wrkq Details (to reduce exploration)

CLI and config:
- DB path: `CP_WRKQ_DB_PATH` (preferred), `WRKQ_DB_PATH` (legacy), or `--db` flag.
- Actor: `WRKQ_ACTOR` or `--as` flag.
- JSON output flags: `--json`, `--ndjson`, `--porcelain`.

Commands used:
- `wrkq tree --json` (supports `--open`, `-a`, `-L`).
- `wrkq find --json --state <filter>` (filter aliases include `active` / `open`).
- `wrkq cat --json` (includes comments + relations by default).
- `wrkq touch` + `wrkq set` for create/update.
- `wrkq comment add` for comments.
- `wrkq relation add|rm|ls --json` for relations.
- `wrkq watch --ndjson --follow` to stream `event_log`.
- `wrkqadm actors add --role <role> --name <display>` for actor provisioning.

## Open Questions
- Attachment policy for cross-project move/copy.
- Should cross-project move create a new relation kind (e.g., `moved_to`) or reuse `relates_to`?
- Should cross-project APIs accept container path or container ID, or both?

## Success Criteria
- All WRKQ read/write operations in control-plane use the CLI wrapper; sql.js is no longer used for WRKQ data access.
- Concurrent CLI and control-plane writes are safe and preserve WAL semantics; no lost writes under concurrent load.
- `event_log` remains authoritative: facade operations show up in `wrkq log/watch`.
- Cross-project move/copy endpoints preserve task content, comments, assignee, and provenance metadata.
- Actor resolution is consistent across projects (global actor directory + per-project provisioning).
- Cross-project aggregation performance no longer scales linearly with project count in normal operation (index DB used by default).
- Cross-project inbox view aggregates `inbox/**` tasks across projects without creating a new global inbox container.

## Validation / Grounding Loop
Use this loop to verify that the implementation matches the plan and spec.

1) Traceability check (spec ↔ implementation)\n\
   - For each API route in this plan, confirm a matching handler exists and is wired.\n\
   - For each handler, confirm the CLI wrapper is used (no direct sql.js reads/writes).\n\
   - Confirm `WRKQ_BIN`/`WRKQADM_BIN` configuration is plumbed and documented.\n\
\n\
2) WAL + concurrency safety\n\
   - Run a CLI write (e.g., `wrkq touch`) while a CP write (e.g., POST task) occurs; verify no data loss.\n\
   - Confirm no files are overwritten via in-memory exports; only CLI touches the DB.\n\
\n\
3) Event log authority\n\
   - Create/update/comment via CP; then run `wrkq log` and `wrkq watch --since` to verify events are recorded.\n\
   - Confirm event payloads include the updated fields (assignee, state, etc.).\n\
\n\
4) Cross-project move/copy semantics\n\
   - Move a task across projects; verify destination has copied comments and provenance meta.\n\
   - Verify source is archived/cancelled (per chosen policy) and a relation links source↔dest.\n\
   - Verify attachments follow the documented policy (copied, skipped, or explicit failure).\n\
\n\
5) Actor identity\n\
   - Assign a global actor from CP; verify per-project actor exists with consistent slug + role.\n\
   - Verify `actors.meta.cp_actor_id` set and preserved.\n\
\n\
6) Index DB correctness\n\
   - Run initial indexing; compare index results vs live per-project `wrkq find --json`.\n\
   - Tail events with `wrkq watch --ndjson --follow` and verify index updates.\n\
   - Confirm cross-project endpoints use index by default and `?source=live` works.\n\
\n\
7) Inbox aggregation\n\
   - Create tasks under `inbox/` in multiple projects; verify `/admin/wrkq/inbox` returns them.\n\
   - Validate sorting and filters match per-project semantics.\n\
