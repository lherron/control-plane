# Minimal Single-Record Round-Trip for wrkq (CLI-First)

**Status:** Draft (proposal)
**Owner:** wrkq + control-plane
**Last Updated:** 2025-12-31

## Decision Summary

- Keep **one canonical task record** for cross-project work (no upstream request objects, no subtasks).
- Add **minimal routing + acknowledgment fields** to the wrkq task schema.
- Use **wrkq CLI** against the canonical DB as the primary interface (CP is optional and must remain a passthrough).
- Avoid new lifecycle states; use **acknowledged_at** and optional **resolution** instead of `closed`.

## Problem Statement

Round-tripping tasks between projects (e.g., webwrkq ↔ rex or agent-spaces ↔ rex) is currently clumsy:
- Too many calls or duplicated records.
- No clear, lightweight way for the requester to **acknowledge** completed work.
- Upstream projects must remain **CP-agnostic** and rely on the wrkq CLI.

We need a **minimal, CLI-first contract** that supports round-tripping without extra lifecycle stages or heavy API usage.

## Goals

- **Single-record** task flow across projects.
- **Minimal calls**: create → complete → ack (batch).
- **wrkq CLI first**; CP must not be required by upstream projects.
- **Schema minimalism**: add only what’s needed for routing + ack.
- **Backward compatible**: old tasks remain valid.

## Non-Goals

- Multi-writer CRDT semantics.
- Per-project shadow request records.
- New state machine (e.g., `closed`).
- Forcing UI teams to move off local task concepts.

## Terminology

- **Requester**: project that needs the work (expects completion signal).
- **Assignee project**: project responsible for executing the work.
- **Canonical DB**: shared wrkq DB (e.g., `~/.rex/projects-wrkq.db`).

## Proposed Data Model (Minimal Fields)

Add the following optional columns to `tasks`:

- `requested_by_project_id TEXT`  
  The project that should **acknowledge** completion (the “return-to” target).

- `assigned_project_id TEXT`  
  The project responsible for execution.

- `acknowledged_at TEXT`  
  Timestamp when the requester has seen/closed the completion.

- `resolution TEXT`  
  Optional enum: `done | wont_do | duplicate | needs_info`.

**No new lifecycle state.** `state=completed` is still the completion signal.

### Indexes

Add indexes to keep routing queries fast:

- `tasks_requested_by_idx` on `(requested_by_project_id)`  
- `tasks_assigned_idx` on `(assigned_project_id)`  
- Optional partial: `tasks_ack_pending_idx` on `(requested_by_project_id, state, acknowledged_at)`  

## CLI-First Workflow (2–3 Calls)

### 1) Request / Assign (single record)

```bash
wrkq touch inbox/<slug> -t "Title" -d "Context" \
  --requested-by agent-spaces \
  --assigned-project rex
```

### 2) Complete (assignee project)

```bash
wrkq set T-123 --state completed --resolution done
wrkq comment add T-123 -m "Summary, results, links"
```

### 3) Acknowledge / Close (requester, batch)

```bash
wrkq ack T-123 T-124 T-125
```

`ack` sets `acknowledged_at=now` for each task (only valid for `completed|cancelled`).

## CLI Filters (Routing Queries)

Add minimal flags to keep UX lightweight:

- `wrkq find --assigned-project <projectId>`
- `wrkq find --requested-by <projectId>`
- `wrkq find --ack-pending`  
  (alias for `acknowledged_at IS NULL` + `state IN (completed,cancelled)`)

## Compact List Payloads (Context Trim)

To reduce agent context bloat, return a **compact list projection** by default in cross-project views:

```
id, uuid, slug, title, state, priority,
assigned_project_id, requested_by_project_id,
assignee, updated_at,
acknowledged_at, resolution
```

All other fields remain available on **detail** endpoints (`cat`, `/tasks/:id`).

This change is API-level only and does not remove fields from storage.

## CP Compatibility (Optional, Non-Required)

CP should:
- **Pass through** new fields in `/admin/tasks` and `/admin/wrkq` responses.
- Allow `ack` via API (optional) but **must not be required** for upstream projects.
- Keep **wrkq CLI** as the writer of record.

## Migration Plan

1) **wrkq migration** adds new columns and indexes.  
2) **Defaults** for existing tasks: all new fields `NULL`.  
3) Update wrkq CLI:
   - `touch` and `set` accept `--requested-by`, `--assigned-project`, `--resolution`.
   - Add `wrkq ack` command (bulk).
   - Add `find` filters described above.

## wrkq Implementation Notes (for wrkq team)

### Schema / Migration

Add columns to `tasks` (via standard table-rebuild migration pattern):

```sql
ALTER TABLE tasks ADD COLUMN requested_by_project_id TEXT;
ALTER TABLE tasks ADD COLUMN assigned_project_id TEXT;
ALTER TABLE tasks ADD COLUMN acknowledged_at TEXT;
ALTER TABLE tasks ADD COLUMN resolution TEXT;
```

Because wrkq migrations rebuild the table, include the new columns in:
- `CREATE TABLE tasks_new`  
- `INSERT INTO tasks_new (...) SELECT ... FROM tasks`  
- `v_task_paths` view (include these columns if the view is used for list/detail outputs)

Indexes:

```sql
CREATE INDEX tasks_requested_by_idx ON tasks(requested_by_project_id);
CREATE INDEX tasks_assigned_idx ON tasks(assigned_project_id);
CREATE INDEX tasks_ack_pending_idx ON tasks(requested_by_project_id, state, acknowledged_at)
  WHERE acknowledged_at IS NULL;
```

### CLI Surface

Add flags:

- `wrkq touch ... --requested-by <projectId> --assigned-project <projectId> --resolution <value>`
- `wrkq set <task> --requested-by <projectId> --assigned-project <projectId> --resolution <value>`
- `wrkq find --requested-by <projectId>`
- `wrkq find --assigned-project <projectId>`
- `wrkq find --ack-pending` (alias for `acknowledged_at IS NULL AND state IN (completed,cancelled)`)

New command:

```
wrkq ack <task...>
```

Behavior:
- Sets `acknowledged_at = now` for each task.
- Requires `state IN (completed,cancelled)` unless `--force`.
- Uses current actor for attribution (standard update path; increments etag).
- Bulk-friendly (single command for many tasks).

### JSON Outputs

Include new fields in JSON output for:
- `find`, `ls`, `cat`, `tree` (where tasks are emitted)

Fields should be present and nullable:
`requested_by_project_id`, `assigned_project_id`, `acknowledged_at`, `resolution`.

### Validation Rules (lightweight)

- `requested_by_project_id` and `assigned_project_id` are free-form strings (no FK).
- `resolution` may be validated to a strict enum or left free-form (see Open Questions).
- `acknowledged_at` is set only by `ack` (or `set --acknowledged-at now` if you prefer that interface).

### Tests (suggested)

- Migration applies cleanly to existing DB.
- `touch` + `set` persist new fields.
- `find` filters (`--requested-by`, `--assigned-project`, `--ack-pending`) work.
- `ack` updates timestamps and rejects non-completed tasks by default.

## Backward Compatibility

- Tasks without new fields behave exactly as today.
- `state=completed` remains the canonical signal of completion.
- `acknowledged_at` is only used to **hide completed tasks from requester inbox**.

## Open Questions

- Should `resolution` be limited to a strict enum or allow free-form strings?
- Should `ack` allow `--clear` (undo acknowledgment)?
- Should CP expose `?view=compact` or make compact the default for cross-project lists?
