# Control-Plane Task DB Inversion and Offline Sync

**Status:** Draft (implementation-ready)
**Owner:** control-plane
**Last Updated:** 2025-12-31

## Decision Summary

- CP is the system of record for tasks and stores them in a **single SQLite DB** using the **wrkq schema and migrations**.
- **wrkq is the offline client** and remains CP-agnostic.
- **Single writer rule:** all writes to the wrkq schema go through wrkq Go core (CLI or daemon). CP does not write via its own SQL library.
- Offline sync uses **wrkq bundles** (project-scoped by default).
- API surface is renamed to **/admin/tasks**; **/admin/wrkq** remains a compatibility layer for webwrkq.

## Constraints

- wrkq must not depend on CP.
- Schema and migrations remain defined in wrkq.
- CP must avoid introducing a second write implementation for the same schema.

## Problem Statement

CP currently stitches multiple wrkq DBs into a cross-project view. This is brittle and causes failures for cross-project moves and edits. We want CP to be the canonical task store, with offline agents working from snapshots and syncing back in batches.

## Goals

- Canonical task store in CP (single DB, global identity).
- Offline/batch sync that works without CP access.
- Shared schema and migrations; one authoritative writer.
- Web UI uses a generic tasks API, not a wrkq-branded API.
- Cross-project moves are stable and conflict-safe.

## Non-Goals

- Real-time multi-writer sync.
- Replacing wrkq with a different storage engine.
- Introducing CP dependencies into wrkq.

## Terminology

- **Project**: a top-level container root in the canonical CP DB.
- **Workspace**: webwrkq term for a project (compatibility only).
- **Snapshot**: a complete SQLite DB file (and optional attachments) for offline work.
- **Bundle**: a wrkq change set (`bundle create`) that can be applied to a DB.
- **Cursor**: an event-log position used for incremental export (`event:<id>` or `ts:<iso>`).

## Architecture Overview

### Canonical Database

- CP uses **one** SQLite database with wrkq schema.
- Projects are top-level containers (project roots) within this DB.
- Task UUIDs are globally unique across all projects.

### Single Writer Path

**Rule:** only wrkq Go core writes to the DB.

Phased implementation:

1. **Phase 1 (CLI):** CP shells out to `wrkq`/`wrkqadm` for writes.
2. **Phase 2 (daemon):** Add `wrkqd` (or `wrkq serve`) for JSON/HTTP over localhost/UDS. CP reads/writes via wrkqd. CLI uses the same internal packages.

Reads can be done via wrkqd (preferred) or read-only SQL in CP. Writes must always go through wrkq core.

**Phase 1 detail:** CP should use `wrkq --json/--ndjson` for reads as well, to avoid building a second reader library. Direct SQL is allowed only for strictly read-only access and must not duplicate write logic.

### Concurrency

- CP must serialize write operations (use the existing write queue).
- wrkq applies WAL + busy_timeout pragmas; still treat the DB as single-writer.

### CP-to-wrkq CLI Mapping (Phase 1)

Use these commands for CP operations while in CLI mode:

- Containers tree: `wrkq tree --json`
- Project task list: `wrkq find <projectPath/**> --json`
- Cross-project list: `wrkq find --json`
- Task detail: `wrkq cat <id|uuid|path> --json`
- Create task: `wrkq touch <path> --json ...`
- Update task: `wrkq set <id> --json --if-match <etag> ...`
- Comments: `wrkq comment ls/add --json`
- Relations: `wrkq relation ls/add/rm --json`
- Sync export: `wrkq bundle create --out <dir> ...`
- Sync import: `wrkqadm bundle apply --from <dir> --json`

These routes should all use the canonical DB path via `WRKQ_DB_PATH` or `--db`.

### Offline Sync (Bundle-Based)

- CP exports a bundle for a project (default scope).
- Agent works offline in wrkq.
- Agent returns a bundle; CP applies via wrkq core.

Default scope: **project-only**, plus optional lightweight stubs for referenced tasks outside the project.

## Data Model

- Reuse wrkq tables: actors, containers, tasks, comments, relations, attachments, event_log.
- Use task UUID as the **global identity**.
- `global_task_id` remains an API-level derived value for cross-project UX (example: `projectId:T-00042` or `projectId:uuid`).
- Project boundaries are defined by top-level containers.
- CP maintains a **project registry** (existing CP registry) that maps `projectId` -> root container UUID and display name. Store the mapping in container `meta` for traceability (e.g., `{ \"project_id\": \"foo\" }`).
- Event log entries must be emitted for all mutating operations to support cursored export.

### State Semantics

- `archived`: user-initiated soft delete (visible with `filter=all`).
- `deleted`: system-level tombstone (used for cross-project moves and restore flow).
- API defaults should exclude `deleted` unless explicitly requested.

## API Surface

### Headers and Auth

- `x-rex-token`: existing CP auth token.
- `x-wrkq-actor`: actor slug for attribution (kept for compatibility).
- `If-Match`: optional etag for optimistic concurrency.

### Error Shape

- Use `apiErrorSchema` from shared schemas: `{ message: string, details?: unknown }`.
- 409 is used for etag conflicts.

### Actor Resolution

- `x-wrkq-actor` header -> `WRKQ_ACTOR` env -> default `codex-agent`.
- If the actor slug does not exist, CP (via wrkq core) should create it with a default role.

### Guiding Rules

- `/admin/tasks` is the primary API.
- `/admin/wrkq` stays as a compatibility shim during migration.
- Response shapes follow `packages/shared/src/schemas/wrkq.ts` to avoid schema drift.

### Core Endpoints (Task-Generic)

**Projects**
- `GET /admin/tasks/projects`
  - Response: list of project roots (containers) with `id`, `uuid`, `slug`, `title`, `path`, `enabled`.
  - Compatibility: `/admin/projects/wrkq` continues to work and maps here.
  - Suggested response shape:
    ```json
    {
      "projects": [
        { "id": "project-a", "uuid": "...", "slug": "project-a", "title": "Project A", "path": "project-a", "enabled": true }
      ]
    }
    ```

**Containers**
- `GET /admin/tasks/containers/tree`
  - Response: `crossProjectContainersTreeSchema`.

**Project Task List**
- `GET /admin/tasks/:projectId/tasks?filter=&sort=&direction=&limit=`
  - Response: `projectTasksResponseSchema`.
  - Query parsing uses `taskListQuerySchema` (supports `active`, `open`, `all`, `deleted`).

**Cross-Project Task List**
- `GET /admin/tasks/tasks?filter=&sort=&direction=&limit=`
  - Response: `crossProjectTasksResponseSchema`.
  - Query parsing uses `taskListQuerySchema`.

**Task Detail**
- `GET /admin/tasks/:projectId/tasks/:taskId`
  - Response: `taskDetailResponseSchema`.
  - `:taskId` accepts friendly ID (`T-00001`) or UUID.

**Create/Update Task**
- `POST /admin/tasks/:projectId/containers/:containerId/tasks`
  - Body: `createTaskRequestSchema`.
  - Response: `taskDetailResponseSchema`.

- `PATCH /admin/tasks/:projectId/tasks/:taskId`
  - Body: `updateTaskRequestSchema`.
  - Header: `If-Match` optional.
  - Response: `taskDetailResponseSchema` or 409 conflict.

**Archive/Restore**
- `POST /admin/tasks/:projectId/tasks/:taskId/archive`
- `POST /admin/tasks/:projectId/tasks/:taskId/restore`
  - Body: `restoreTaskRequestSchema` (optional).
  - Honor `If-Match` when provided.

**Comments**
- `GET /admin/tasks/:projectId/tasks/:taskId/comments`
  - Response: `taskCommentsResponseSchema`.
- `POST /admin/tasks/:projectId/tasks/:taskId/comments`
  - Body: `createCommentRequestSchema`.

**Relations**
- `GET /admin/tasks/:projectId/tasks/:taskId/relations`
  - Response: `taskRelationsResponseSchema`.
- `POST /admin/tasks/:projectId/tasks/:taskId/relations`
  - Body: `createTaskRelationRequestSchema`.
- `DELETE /admin/tasks/:projectId/tasks/:taskId/relations/:kind/:toTaskId`

**Actors**
- `GET /admin/tasks/actors`
- `POST /admin/tasks/actors`
- `PATCH /admin/tasks/actors/:actorId`
  - Responses: `wrkqActorsResponseSchema`, `wrkqActorResponseSchema`.

**Move/Copy (Cross-Project)**
- `POST /admin/tasks/tasks/:globalTaskId/move`
- `POST /admin/tasks/tasks/:globalTaskId/copy`
  - Request/response: re-use existing cross-project move/copy schemas.
  - Must preserve UUIDs and use deleted state for source tasks.
  - `globalTaskId` format: `projectId:T-00001` or `projectId:<uuid>`.
  - Implementation should follow `docs/specs/CROSS-PROJECT-TASK-MOVE.md`.

### Sync Endpoints

**Export**
- `POST /admin/tasks/sync/export`
  - Body:
    ```json
    {
      "projectId": "string",
      "scope": "project" | "full",
      "paths": ["optional/path/prefix"],
      "since": "event:12345" | "ts:2025-12-31T00:00:00Z",
      "includeAttachments": true,
      "includeEvents": false,
      "includeRefs": true
    }
    ```
  - Response:
    - streamed archive containing `wrkq.db` (+attachments) and optional bundle, or
    - `{ "snapshotUrl": "...", "bundleUrl": "...", "manifest": {...} }`.

**Import**
- `POST /admin/tasks/sync/import`
  - Body: multipart or binary bundle archive.
  - Status: 200 on success, 409 if any conflicts.
  - Response:
    ```json
    {
      "applied": 12,
      "skipped": 1,
      "conflicts": 2,
      "conflictTasks": ["T-00012", "T-00033"],
      "conflictDetails": [
        {
          "taskId": "T-00012",
          "taskUuid": "uuid-...",
          "reason": "etag_mismatch",
          "diff": "optional unified diff or patch"
        }
      ],
      "message": "conflicts require manual resolution"
    }
    ```

### Compatibility Layer

- `/admin/wrkq/*` routes map to `/admin/tasks/*` with response shape preservation.
- webwrkq can migrate by swapping route prefixes; response schemas stay stable.
  - Example mappings:
    - `/admin/wrkq/containers/tree` -> `/admin/tasks/containers/tree`
    - `/admin/wrkq/:projectId/tasks` -> `/admin/tasks/:projectId/tasks`
    - `/admin/wrkq/tasks` -> `/admin/tasks/tasks`
    - `/admin/wrkq/:projectId/tasks/:taskId` -> `/admin/tasks/:projectId/tasks/:taskId`
    - `/admin/wrkq/:projectId/tasks/:taskId/comments` -> `/admin/tasks/:projectId/tasks/:taskId/comments`
    - `/admin/wrkq/tasks/:globalTaskId/move` -> `/admin/tasks/tasks/:globalTaskId/move`

## Shared Schema Updates (CP Repo)

Add schemas in `packages/shared/src/schemas/wrkq.ts` or a new `tasks.ts` and re-export:

- `taskProjectSchema`:
  - `id`, `uuid`, `slug`, `title`, `path`, `enabled`, `display_name?`
- `taskProjectsResponseSchema`:
  - `{ projects: taskProject[] }`
- `syncExportRequestSchema` + `syncImportResponseSchema`
- `syncConflictDetailSchema` (task id/uuid, reason, optional diff)

These schemas are used by `/admin/tasks/*` and also by the `/admin/wrkq/*` compatibility layer where needed.

## Sync Protocol Details

### Bootstrap Snapshot (Offline Jobs)

- Default export provides a **full project snapshot**: `wrkq.db` + optional attachments.
- Agents run wrkq against that snapshot, then return a bundle of changes.
- This avoids requiring the agent to apply incremental bundles locally.

**Batch workflow (recommended):**
1. CP exports snapshot + manifest for the target project.
2. Agent runs offline, using `WRKQ_DB_PATH` pointing at the snapshot DB.
3. Agent returns `wrkq bundle create --out <dir>`.
4. CP imports the bundle and reports conflicts.

### Incremental Sync (Optional)

- CP can export a **delta bundle** using a cursor (event id or timestamp).
- Agents with `wrkqadm` can apply the bundle to update a local DB.
- This is optional for batch-mode agents.
- Preferred cursor: `event_log.id` (monotonic). Fallback: timestamp.
- CP should persist the last exported cursor per project/job for incremental exports.

### Project Scoping

- CP resolves `projectId` -> root container path via the project registry.
- Export uses wrkq bundle scoping flags (`--project` or `--path-prefix`) to restrict output to the project subtree.

### Bundle Format

Use wrkq `bundle create`. Extend `manifest.json` with optional fields (ignored by older tools):

```json
{
  "schema_version": 1,
  "project_id": "project-alpha",
  "scope": "project",
  "exported_at": "2025-12-31T00:00:00Z",
  "cursor": "event:12345"
}
```

Add optional `refs/` stubs for out-of-project references:

```json
{
  "uuid": "...",
  "id": "T-00042",
  "title": "Ref task",
  "state": "open",
  "path": "otherproject/inbox/ref-task"
}
```

`refs/` should include any task UUID referenced by:
- task relations (`blocks`, `relates_to`, `duplicates`), or
- parent/subtask links that point outside the project scope.

### Export Package Layout (Suggested)

```
export.tar.gz
  manifest.json          # export metadata (project_id, scope, cursor)
  wrkq.db                # project-scoped snapshot
  attachments/           # optional
  bundle/                # optional delta bundle
    manifest.json
    containers.txt
    tasks/<path>.md
    events.ndjson
    attachments/<task_uuid>/*
    refs/<uuid>.json
```

### Apply Order

1. Ensure containers exist.
2. Apply tasks with `base_etag` checks.
3. Apply comments (append-only, dedupe by UUID).
4. Apply relations (dedupe by tuple).
5. Apply attachments (dedupe by relative_path + checksum if present).

### Conflict Handling (MVP)

- Apply task updates with `base_etag`.
- If etag mismatches, return conflict (409) and include a diff payload.
- If `base_etag` is missing, treat as create-only; do not overwrite existing tasks.
- Comments, relations, and attachments are appended if not already present.

### Conflict Handling (Enhanced)

- Use bundle metadata and event_log timestamps to perform field-level merge.
- Description uses 3-way merge (base/current/edited).
- Labels/relations use OR-Set semantics.
- Scalar fields use LWW (client vs CP) with event timestamp comparison.

### Merge Inputs

- Base version: `base_etag` task from bundle.
- Client version: bundle task body.
- Server version: CP current task.

### Idempotency

- Import should be safe to re-run. Dedup by UUIDs in comments/relations/attachments.

## Migration and Backfill (Detailed)

### Inputs

- Current per-project wrkq DBs (from registry or CP config).

### Steps

1. **Create canonical CP DB**
   - `wrkqadm migrate` to apply schema.

2. **For each project DB:**
   - Read containers, tasks, comments, relations, attachments, actors.
   - Create a project root container in CP if missing.
   - Recreate container hierarchy under that root (prefixing paths with `projectId/` if needed).

3. **Task merge rules**
   - Primary key: task UUID.
   - If UUID not present in CP: insert.
   - If UUID exists: merge fields using updated_at and etag (prefer newest).
   - Preserve comments (append if not already present).
   - Preserve relations (dedupe by (from,to,kind)).

4. **Slug/path collisions**
   - If same path maps to different UUIDs, keep earliest and rename the other with deterministic suffix (e.g., `slug--dup-2`).
   - Record collision in a migration report.

5. **Actors**
   - Merge by slug. If slug exists, reuse UUID.
   - If slug conflict with different roles, keep existing role and record a warning.

6. **Attachments**
   - Copy attachment files by task UUID; preserve metadata.

7. **Event log**
   - Option A: import events from source DBs with rewritten actor UUIDs.
   - Option B (MVP): emit a synthetic `task.imported` event and skip full history.

8. **Verification**
   - Run `wrkqadm doctor` on canonical DB.
   - Compare counts: containers, tasks, comments per project.
   - Spot-check random tasks for correctness.

### Output

- Canonical CP DB file.
- Migration report listing collisions and warnings.

## Failure and Recovery

- **Bundle apply failures:** apply in a transaction; on failure, roll back and return conflict details.
- **Partial attachment failures:** do not mark tasks as updated unless attachments succeed; report as `skipped`.
- **Idempotent retry:** import can be re-run safely; dedupe by UUIDs.

## Security and Access

- Export/import endpoints require `x-rex-token` authorization.
- Export scope must be explicit (`project` or `full`), with `full` restricted to admin tokens.
- Bundles and snapshots should be signed or stored in private object storage for offline agents.

## Implementation Plan

### Phase 0: Canonical DB

- Add CP config for canonical DB path.
- Run `wrkqadm migrate` at CP startup.
- Remove multi-DB wrkq indexer and health checks.
- Update wrkq utils (`resolveWrkqDbPath`, `getWrkqEnabledProjects`) to point at the canonical DB.

### Phase 1: API and Read Path

- Implement `/admin/tasks/*` APIs using canonical DB.
- Keep `/admin/wrkq/*` compatibility routes.
- Add cross-project task list and container tree over canonical DB.
- Refactor `WrkqIndexService` to read from the single DB (or remove if no longer needed).

### Phase 2: Offline Sync

- Implement `/admin/tasks/sync/export` and `/admin/tasks/sync/import`.
- Use wrkq bundles for project scope.
- Return conflicts and diffs for manual resolution.

### Phase 3: wrkqd Daemon

- Add wrkqd in wrkq repo.
- Switch CP writes (and optionally reads) to wrkqd.

### Phase 4: Webwrkq Migration

- Update webwrkq to call `/admin/tasks`.
- Remove compatibility paths when webwrkq is fully migrated.
- Update `apps/web/src/api/client.ts` to drop response reshaping once `/admin/tasks` matches shared schemas.

## Testing

- Bundle round-trip: project export -> offline edits -> import.
- Conflict detection for concurrent edits.
- Cross-project move within canonical DB.
- Backfill migration with collision cases.

## Observability

- Log bundle export/import results (counts, conflicts).
- Emit metrics for sync latency, conflicts, and error rates.

---

# wrkq Changes (Send to wrkq Repo)

This section describes required updates inside wrkq. These changes must not introduce CP dependencies.

## 1) wrkqd Daemon

- Add a local JSON/HTTP or JSON-RPC server to expose wrkq operations.
- Default listen: localhost or UDS.
- Optional: accept `WRKQD_TOKEN` for local auth; CP can provide token in header.
- Implementation should reuse existing internal store/selectors packages (no parallel write logic).
- Endpoints should mirror core CLI operations used by CP:
  - `containers.tree`, `tasks.list`, `tasks.get`, `tasks.create`, `tasks.update`, `tasks.archive`, `tasks.restore`
  - `comments.list`, `comments.create`
  - `relations.list`, `relations.create`, `relations.delete`
  - `actors.list`, `actors.create`, `actors.update`
  - `bundle.create`, `bundle.apply`
  - `health` / `doctor`

**Suggested HTTP shape (example):**

- `POST /v1/tasks/list` body: `{ "project": "path|uuid", "filter": "active|all|deleted", "sort": "...", "limit": 200 }`
- `POST /v1/tasks/get` body: `{ "selector": "T-00001|uuid|path" }`
- `POST /v1/tasks/create` body: `{ "path": "project/inbox/task", "fields": { ... } }`
- `POST /v1/tasks/update` body: `{ "selector": "...", "fields": { ... }, "ifMatch": 12 }`
- `POST /v1/tasks/archive|restore`
- `POST /v1/comments/list|create`
- `POST /v1/relations/list|create|delete`
- `POST /v1/bundle/create|apply`
- `GET /v1/health`

Responses should be JSON and align with existing wrkq CLI `--json` output where possible.

## 2) Bundle Enhancements

- Add flags to scope export:
  - `--project <path|uuid>`
  - `--path-prefix <path>` (repeatable)
  - `--since <cursor>`
  - `--include-refs`
- Allow bundle to include optional `refs/` stubs and `manifest.json` metadata.
- Ensure `bundle apply --json` returns structured conflict info.

## 3) Conflict Support

- Improve `bundle apply` to optionally emit diffs and conflict reasons per task.
- Keep strict `--if-match` behavior as default.
- Suggested diff format: unified diff for description + JSON for field-level changes.
- Ensure `bundle apply` is transactional by default (all-or-nothing), with an opt-in flag for partial apply if needed.

## 4) Cross-Project Identity Support

- Ensure `touch --force-uuid`, `restore`, and `deleted` state are implemented (if not already).
- Ensure `cat` works for deleted tasks.

## 5) Snapshot Export Helper (Optional)

- Provide a machine-readable snapshot export (JSON) for CP reads if wrkqd read path is not ready.
