# Task Metadata JSON Field (Task.meta)

Status: draft

## Context

We need a durable, generic place to store task-specific metadata (ex: `triaged_at`,
`triage_status`, or future app-specific fields) that flows end-to-end through wrkq,
Rex control-plane, and webwrkq. This should avoid proliferating one-off columns
and should ride the existing webhook delivery path.

## Goals

- Add a JSON metadata field on tasks that can hold arbitrary keys/values.
- **Replace semantics**: updates replace the entire metadata object (no merges).
- **No explicit size limit** in wrkq storage; webwrkq webhook endpoint remains **1MB**.
- Metadata must be included in webhook payloads so webwrkq can update UI in real time.
- Provide an end-to-end path (wrkq -> control-plane -> webwrkq) with clear tests.

## Non-Goals

- No schema validation of metadata keys beyond JSON validity.
- No partial "patch" semantics at the API level.
- No new webhooks or webhook delivery guarantees beyond existing wrkq behavior.
- No indexing or query language for metadata in this phase.

## Data Model (wrkq)

### Storage

Add a `meta` column to the tasks table.

- Type: JSON stored as TEXT (SQLite).
- Default: NULL (absence is allowed; **clients emit `{}`** for display/APIs).
- **No explicit size limit** in wrkq storage (bounded by SQLite row limits/transport).
- Webwrkq webhook endpoint stays at **1MB**; no change required.

Proposed migration snippet:

```sql
ALTER TABLE tasks ADD COLUMN meta TEXT;
```

If wrkq already uses views (ex: `v_task_paths`), include `meta` in those view
definitions.

### Domain Types

Task struct gains `Meta` field:

- Type: `json.RawMessage` (preferred to preserve exact JSON).
- Or `map[string]any` if existing patterns prefer decoding.
- Interpret `NULL` as empty object for display only; keep NULL for storage.

### Create/Update Semantics

- **Create**: `meta` optional. If omitted, store NULL.
- **Update**:
  - If `meta` is present, **replace** stored value with provided JSON.
  - If `meta` is `null`, clear the stored value (set to NULL).
  - If `meta` is omitted, keep existing value (no change).
- No server-side merging. Clients must read-modify-write if they need patch-like behavior.

### API / CLI Surface

Expose `meta` on task read payloads and allow it on create/update.

- Example update payload:
  ```json
  {
    "title": "Fix triage flow",
    "meta": { "triage_status": "completed", "triaged_at": "2026-01-04T08:12:00Z" }
  }
  ```
- CLI: add `--meta` flag (JSON string) and optional `--meta-file` for large payloads.
  - `--meta null` clears.
  - **Scope:** `touch` and `set` only (for now). Bundle import/export carries meta via frontmatter.
- Validate JSON on entry for `touch`/`set` (object or `null`).

#### Emission Defaults (resolved)

- **API shape:** `meta` is emitted as a JSON object (parsed).
- **When absent:** emit `{}` (not `null`, not omitted).
- **Exposure:** `meta` is included on **list** payloads and details (including `cat` JSON).

### Webhooks (wrkq)

Include `meta` in task objects in all webhook payloads.

- No new webhook events.
- Real-time updates should reflect `meta` changes when tasks are updated.
- Payload always includes `meta` (use `{}` when unset).

## Rex Control-Plane (CP)

### Schema

Add `meta` to the shared wrkq task schema so CP can read and pass it through.

### Behavior

- CP should **not** mutate `meta` unless explicitly intended.
- If CP needs to set metadata (ex: triage), it should:
  1. Fetch current task `meta`.
  2. Update in memory.
  3. Send full replacement in update request.

### Triage Integration (future use of meta)

On triage completion, CP sets metadata to enable UI differentiation:

```json
{
  "meta": {
    "triage_status": "completed",
    "triaged_at": "2026-01-04T08:12:00Z",
    "triage_run_id": "run_abc123"
  }
}
```

Resolved statuses for `triage_status`: `queued`, `running`, `completed`, `failed`.
Recommended behavior:
- On enqueue: `triage_status: "queued"`, `triage_run_id`.
- On start: `triage_status: "running"`, `triage_run_id`.
- On success: `triage_status: "completed"`, `triage_run_id`, `triaged_at` (RFC3339).
- On failure: `triage_status: "failed"`, `triage_run_id`.

This uses `meta` rather than new top-level fields. If CP does not set these, webwrkq
can still rely on `run_status`, but metadata enables additional UI cues.

## Webwrkq

### Schema

Add `meta` to client-side task schema and ensure it is preserved across API reads.

### UI

Use `task.meta` to visually differentiate triaged tasks.

Suggested rules:

- If `meta.triaged_at` exists, show a `triaged` label (lowercase).
- Label should be green (same theme as "open") and appear in **both** inbox card + task detail header.
- Optionally show status from `meta.triage_status` if present.

No new webhook logic is required beyond consuming the existing wrkq webhooks.

## End-to-End Flow

1) **wrkq** stores and serves `task.meta`, and emits it in webhooks.
2) **CP** reads/updates `meta` (replace semantics) when it needs to mark triage.
3) **webwrkq** receives webhook updates and uses `meta` to render UI state.

## Testing Plan

### wrkq

- Create task with `meta` -> read back exactly same JSON.
- Update task with new `meta` -> verify replacement (old keys removed).
- Update task with `meta: null` -> storage clears; webhook uses `{}`.
- Webhook payload includes `meta` on every task (never omitted).
- `touch`/`set` rejects invalid JSON for `meta`.

### CP

- Fetch task with `meta` -> schema parses.
- Update task with `meta` replacement -> `meta` changed as expected.
- Triage flow: update `meta` for queued/running/completed/failed.

### webwrkq

- Task list rendering uses `meta` to show triaged indicator.
- Webhook update updates `meta` and UI reacts.

## Rollout Notes

- Adding `meta` is backward-compatible (new field is optional).
- Replace semantics require clients to avoid "blind updates" that include stale meta.
- No explicit size limit in wrkq storage; webwrkq webhooks still cap at **1MB**.

## Bundles / Offline Use

- Bundle export must include `meta` in task frontmatter.
- Bundle import should apply `meta` from frontmatter with replace semantics.
- Minimal encoding: store `meta` as a single-line JSON value in frontmatter
  (like `labels`). Import may accept either JSON string or YAML map.
