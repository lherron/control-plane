# Control Plane SQLite Migration Spec

Status: Draft  
Last updated: 2026-01-13

## Purpose
Move all **non-log** Control Plane (CP) state from JSON files and ad-hoc directories into a
single SQLite database under `CP_STATE_DIR`, while preserving existing behavior and APIs.
This spec is intentionally detailed so it can be reviewed by another model for
recommendations and modifications.

## Scope
In scope:
- Projects, bindings, sessions, runs, recordings, wrkq caches, catalogs, media, and other CP-owned state.
- Schema definition, relationships, invariants, and access patterns.
- Migration strategy from current flat files.

Out of scope:
- Canonical wrkq database (`projects-wrkq.db`).
- CP logs and append-only log sinks (JSONL logs, ledger dumps, hook logs).
- Session backends’ internal storage (pi JSONL, agent-sdk transcripts) as primary storage.
- Agent Spaces lock files and other cross-process lock primitives (may be revisited later).

## Key Decisions (Confirmed)
1) **New database**: create a new SQLite DB for CP state (`control-plane.db`).
2) **File-backed artifacts**: large artifacts (media, session outputs, recording events) remain
   on disk with **file references stored in DB** and a **CP API to dereference**.
3) **wrkq index**: store wrkq cache data in **normalized tables** (projects, tasks, containers).

## Success Criteria
- No public API shape changes required for Admin UI or gateways.
- Deterministic binding resolution (no duplicates for the same conversation).
- Import + verify yields identical counts and representative content hashes vs legacy files.
- Cold start remains within acceptable bounds (target: no worse than current).
- wrkq sync does not introduce long write locks (batch writes, short transactions).

## Glossary (CP Terms)
- **Project** (aka “Space” in older code): CP-managed unit that owns sessions, runs, bindings,
  and project-specific configuration. Stored in `ProjectConfig`.
- **Binding**: links a gateway conversation (e.g., Discord channel/thread) to a project, and
  optionally to a specific session.
- **Session**: CP canonical session record (multi-session support). Sessions track lifecycle
  and backend metadata.
- **Run**: CP-level execution that starts from an input prompt and emits outputs and tool history.
- **Recording**: capture of hook events for replay and renderer debugging.
- **wrkq index**: CP cache derived from wrkq database for task lists and containers.
- **Catalog**: stored skill/hook/tool definitions managed by CP (distinct from inline project code).

## Enumerations (Canonical Values)
- SessionRecordStatus: `active`, `archived`
- SessionBackendKind: `agent-sdk`, `pi`, `playback`, `mock`
- RunStatus: `queued`, `injecting`, `running`, `awaiting_permission`, `completed`, `failed`, `cancelled`, `launched`
- `launched` is used for terminal-launched runs awaiting the first hook event.
- RecordingStatus: `recording`, `stopped`

## Current State (Flat Files)
All paths are under `CP_STATE_DIR` unless noted.

| Asset | Current Path(s) | Owner | Notes |
| --- | --- | --- | --- |
| Projects | `projects.json` | `ProjectRegistry` | `ProjectConfig` records. |
| Bindings | `bindings.json` | `ProjectRegistry` | Routing rules for gateway conversations. |
| Sessions | `sessions/index.json` | `SessionRepository` | Session index only. |
| Run history | `runs/index.json`, `runs/<runId>.json` | `RunHistoryRepository` | Optional; capped by env. |
| Recordings | `recordings/index.json`, `recordings/<id>/meta.json`, `recordings/<id>/events.jsonl` | `RecordingsRepository/Manager` | JSONL events are append-only. |
| wrkq index cache | `wrkq-index.json` | `WrkqIndexService` | Derived cache from wrkq DB. |
| wrkq actors | `wrkq-actors.json` | `WrkqActorDirectory` | Local actor directory. |
| Skill catalog | `skills/<skillId>/SKILL.md` + resources | `SkillCatalogStore` | Markdown + resource files. |
| Hook catalog | `hooks/<hookId>/hook.ts`, `meta.json` | `HookCatalogStore` | TS + meta JSON. |
| Tool catalog | `tools/<toolId>/tool.ts`, `meta.json` | `ToolCatalogStore` | TS + meta JSON. |
| Media blobs | `media/<id>.bin`, `media/<id>.json` | `shared/media` | Binary + metadata. |
| Preferences | in-memory | `PreferenceStore` | Not persisted today (TODO). |
| Ledger dumps | `ledger-<ts>.jsonl` | `Ledger` | Log output (exclude from DB). |
| Logs | `CP_LOG_DIR/...` | logging | Log output (exclude from DB). |
| Session outputs | `~/.pi/agent/.../*.jsonl`, `transcript_path` files | session backends | Large artifacts outside CP state. |

## Legacy → DB Mapping
| Legacy source | Target table(s) | Notes |
| --- | --- | --- |
| `projects.json` | `projects`, `project_code`, `project_code_resources` | Project config + inline code. |
| `bindings.json` | `bindings` | Conversation tuple is normalized into `conversation_key`. |
| `sessions/index.json` | `sessions` | Session metadata only. |
| `runs/index.json` + `runs/<runId>.json` | `runs` | Prefer per-run JSON as authoritative; index is a cache/accelerator. |
| `recordings/index.json` + `recordings/<id>/meta.json` | `recordings` | `hookCounts` captured in JSON. |
| `recordings/<id>/events.jsonl` | `recordings.events_root_kind` + `events_path` (or `recording_events`) | File-backed by default. |
| `wrkq-index.json` | `wrkq_index_projects`, `wrkq_index_tasks`, `wrkq_index_containers` | Rebuildable cache. |
| `wrkq-actors.json` | `wrkq_actors` | Actor directory. |
| `skills/<id>/...` | `skill_catalog`, `skill_resources` | Markdown + resources. |
| `hooks/<id>/...` | `hook_catalog` | Typescript + meta. |
| `tools/<id>/...` | `tool_catalog` | Typescript + meta. |
| `media/<id>.bin` + `media/<id>.json` | `media` | File-backed media with metadata. |
| `PreferenceStore` (in-memory) | `preferences` | Starts empty; no legacy import. |

## Target State Overview
- **Single SQLite database**: `${CP_STATE_DIR}/control-plane.db`.
- **New config**: `CP_STATE_DB_PATH` overrides default DB path.
- **New config**: `CP_STATE_STORAGE=auto|sqlite|files` controls rollout (default: `auto`).
- **Repository layer**: new DB-backed repositories replace flat-file repositories.
- **Flat files become artifacts**: file-backed artifacts are referenced by DB rows and
  dereferenced by CP APIs.

## System Context (What CP Owns)
Control Plane is the server that:
- Registers projects (spaces) and gateway bindings.
- Resolves sessions and manages session lifecycle.
- Queues and tracks runs (input → tool history → response/error).
- Ingests hook events and permissions.
- Hosts Admin UI queries (projects, runs, sessions, wrkq cache, recordings).
- Stores catalogs (skills, hooks, tools) and inline project code.
- Stores per-project preferences for Master/Blaster workflows.
- Exposes media and other artifacts to gateways/UI.

### Data Ownership and Source of Truth
| Dataset | Source of Truth | Derived? | Write Trigger | Notes |
| --- | --- | --- | --- | --- |
| Projects | CP | No | Admin/CLI upsert | Canonical project config. |
| Bindings | CP | No | Admin/CLI upsert | One per gateway conversation. |
| Sessions | CP | No | Session resolution | Canonical session metadata. |
| Runs | CP | No (snapshot) | Enqueue + status changes | History only; live run execution stays in memory. |
| Recordings (meta) | CP | No | Record start/stop | Events are file-backed. |
| Recording events | Files | No | Hook ingress | JSONL append-only. |
| wrkq index | CP cache | Yes | wrkq sync/watch | Rebuildable from wrkq DB. |
| wrkq actors | CP | No | Admin CRUD | Local directory for wrkq UI. |
| Catalogs | CP | No | Admin CRUD | Skills/hooks/tools store full source. |
| Media | CP | No | Media upload | File-backed by default. |
| Preferences | CP | No | Master/CLI setPreference | Persist per-project user preferences. |
| Session outputs | Backend | Yes (metadata only in DB) | Backend output | CP only indexes metadata/path. |

### Non-Persisted / In-Memory State
These remain out of the DB because they are transient or log-like:
- Active run queue + in-flight run state (RunManager internal maps).
- SessionObserver maps (sessionId → projectId, transcript path cache).
- Ledger ring buffer (recent activity).
- Logs, hook logs, access logs, ledger dumps.
- Materialized project code outputs (generated files in project working dirs).

### SQLite settings
Per connection:
- `PRAGMA journal_mode=WAL;`
- `PRAGMA synchronous=NORMAL;`
- `PRAGMA foreign_keys=ON;`
- `PRAGMA busy_timeout=5000;`

## Operational Model (SQLite in CP)
- CP is the **single writer** for its state DB. Gateways and backends talk to CP, not the DB.
- Use one DB connection (or a small pool) per CP process; set PRAGMAs per connection.
- All multi-table writes are wrapped in **explicit transactions**.
- Keep transactions short; never stream file contents inside a transaction.
- For write operations, consider `BEGIN IMMEDIATE` to fail fast if a write lock is held.
- Handle `SQLITE_BUSY` with retry/backoff (in addition to `busy_timeout`).
- Choose driver deliberately:
  - `better-sqlite3` is synchronous (simpler, but can block the event loop).
  - `sqlite3`/`node:sqlite` async is safer if wrkq sync becomes heavy.

### Shared DB Handle (Implementation Shape)
Introduce a single “state DB” module (e.g., `SqliteState`) responsible for:
- Resolving and `realpath()`-normalizing the DB path (`CP_STATE_DB_PATH` or default).
- Opening the database, applying PRAGMAs, and enabling foreign keys per connection.
- Running migrations (`schema_migrations`) and recording import markers (`cp_kv`).
- Optionally mirroring the current schema version into `PRAGMA user_version` for quick checks.
- Providing helpers for transactions, retries, and structured error handling.

Repositories should accept `(db, stateDir)` so they can use SQLite for state while still
reading/writing file-backed artifacts under `stateDir` (recording events, media, etc.).

## Backup and Maintenance
- Backups must include `control-plane.db`, `control-plane.db-wal`, and `control-plane.db-shm`.
- Prefer SQLite online backup APIs (e.g., `.backup`) instead of file copy while running.
- Periodically checkpoint WAL to avoid unbounded growth.
- Avoid frequent `VACUUM`; use only for major size reclamation.

## Timestamp Normalization
All timestamps stored in the DB should be **INTEGER unix milliseconds** for consistency.
If upstream data is ISO strings (e.g., wrkq), store both:
- `*_at_ms INTEGER` (canonical for sorting/retention)
- `*_at_iso TEXT` (optional, for debugging or round-trip display)

### Stackctl + dev/stable
Current convention: `projects.json` is symlinked dev → stable.
SQLite has WAL/SHM sidecars, so **do not symlink the DB file** directly.
Preferred pattern:
- Use `CP_STATE_DB_PATH` to point dev and stable at the same **real** path, or
- Symlink the entire state directory (not the DB file) so WAL/SHM stay co-located.
- Always `realpath()` the DB path before opening it to ensure all processes agree.

Defaults:
- Stable: `~/.control-plane/state/control-plane.db`
- Dev: `~/.control-plane/dev/state/control-plane.db`

## Session Outputs Decision
**Decision: keep outputs as file-backed artifacts** (DB stores metadata + paths only).

Rationale:
- Session outputs and transcripts are large, append-only, and often streamed.
- Storing them as BLOBs inflates DB size and WAL churn.
- Files are better for continuous writes and out-of-process generation (pi backend).

What is stored in DB:
- Artifact metadata (sessionId, kind, path, size, hash, timestamps).
- Optional “last seen” tracking for cleanup and audit.

What remains on disk:
- pi JSONL session files, transcript files, and other backend-generated outputs.

## Artifact Storage Policy
The database stores **metadata and references** for large artifacts. The actual bytes
remain on disk to avoid DB bloat and to allow streaming writes.

Artifact classes (file-backed):
- **Session outputs**: transcript files, pi JSONL session files.
- **Recording events**: JSONL hook events per recording.
- **Session event logs**: if CP ever persists per-session event streams, keep them append-only JSONL.
- **Media**: binary attachments (images, files).

Policy:
- CP stores `storage_root_kind` + `relative_path` (no NULLs) plus size/hash when available.
- Absolute paths are optional/debug-only and are **never** used for serving.
- CP deref endpoints validate the ID, resolve the root, and verify the file stays under the root.
- CP does **not** follow arbitrary paths; only known artifacts from DB may be served.

Root kinds (initial set):
- `cp_state_dir` → `${CP_STATE_DIR}`
- `cp_media_dir` → `${CP_STATE_DIR}/media`
- `cp_recordings_dir` → `${CP_STATE_DIR}/recordings`
- `pi_sessions_dir` → `${PI_CODING_AGENT_DIR}/sessions` (or configured equivalent)

Optional future guardrails:
- `CP_ARTIFACT_ROOTS` allowlist for deref (recommended default-on).
- Size caps for BLOB storage (if enabled for small payloads).

## Data Model (Narrative)
This section describes the **target entities**, what each represents, and how they
relate to one another. These descriptions map directly to `packages/shared/src/types.ts`
structures.

### Projects
Projects are the primary CP unit. A project owns all sessions, runs, bindings, and
project-level configuration.

Key fields:
- `projectId` (primary key)
- `rootDir`
- `createdAt`
- `permissionPolicy` (JSON)
- `sessionBackend` (JSON)
- `personas` (JSON)
- `sidecar` (JSON)
- `agentSpaces` + `aspTarget` (JSON)
- wrkq configuration (`wrkqDbPath`, `wrkqEnabled`, `wrkqDisplayName`)

Relationships:
- **1 Project → many Sessions**
- **1 Project → many Runs**
- **1 Project → many Bindings**
- **1 Project → many Recordings**
- **1 Project → many ProjectCode entries**
- **1 Project → many wrkq index rows** (cache)
- **1 Project → many Preferences**

JSON shapes (examples):
```
permissionPolicy: { "alwaysAllowTools": ["*"] }
sessionBackend: { "kind": "pi", "model": "claude-3-haiku-20240307", "persistSessions": true }
agentSpaces: ["space:rex@stable", "space:tools@^1.0.0"]
aspTarget: { "projectPath": "/path/to/project", "target": "dev" }
```

### Project Code (Inline)
Projects may embed inline skills/hooks/tools directly in their config.
These are stored in a separate table to avoid bloating the `projects` row and to
enable efficient updates and resource tracking.

Key fields:
- `codeId`, `projectId`, `kind`
- `name`, `description`
- `markdown` (skills) or `typescript` (hooks/tools)
- `schema` (tools), `events` (hooks)
- `contentHash`, `enabled`, `priority`
- `createdAt/By`, `updatedAt/By`
- `frontmatter` (skills)

Relationships:
- **1 Project → many ProjectCode**
- **1 ProjectCode → many ProjectCodeResources** (skill resources)

### Bindings
Bindings map gateway conversations to projects, optionally pinning a session.

Key fields:
- `bindingId`
- `gatewayId`
- `projectId`
- `conversation` (kind, workspaceId, channelId, threadId, userId)
- `conversationKey` (canonical string, NOT NULL)
- optional `sessionId`
- optional `sessionBackend` override (JSON)
- `createdAt`

Invariants:
- Unique binding per (gatewayId + conversationKey).
- If `sessionId` exists, it must belong to the same project.
- Avoid NULL-based uniqueness; use `conversation_key` for deterministic enforcement.

ConversationKey format (example):
```
${kind}:${workspaceId || '-'}:${channelId || '-'}:${threadId || '-'}:${userId || '-'}
```
If bindings are not user-scoped, omit `userId` from the key.

Upsert behavior:
- Prefer upserting by `(gateway_id, conversation_key)` and preserving `binding_id` when a binding
  already exists for that key.
- Avoid “delete-then-insert” unless the binding ID is intentionally unstable.

### Sessions
Sessions are CP’s canonical record of threaded session state. They track lifecycle
and backend-specific metadata.

Key fields:
- `sessionId`
- `projectId`
- `status` (`active` | `archived`)
- `createdAt`, `lastActivityAt`
- `backendKind` (`agent-sdk` | `pi` | `playback` | `mock`)
- `backend` JSON (backend session ID, sessionPath, config)
- `source` JSON (e.g., `claude-code` vs `batch`)
- `gatewayMeta` JSON (Discord channel/thread info)

Relationships:
- **1 Session → many Runs**
- **1 Session → many SessionOutputs**

Notes:
- Session IDs are CP-owned UUIDs, separate from backend session IDs.
- Backend IDs (e.g., Claude resume IDs) live in `backend_json`.

### Runs (History)
Runs are stored as **snapshots** persisted at key transitions (enqueue, status changes,
completion). Run history is bounded by `CP_RUN_HISTORY_MAX_RUNS` and can be disabled.

Key fields (aligned with `RunDetail`):
- `runId`, `projectId`, `sessionId`
- `status`
- `createdAt`, `completedAt`
- `input.content`, `input.truncated`, `input.attachments`
- `progress` JSON
- `toolHistory` JSON
- `response.content`, `response.truncated`
- `error` JSON

Key fields detail:
- `input_content`: raw user input text (normalized).
- `input_attachments_json`: array of `{ kind: 'url' | 'file', filename? }`.
- `tool_history_json`: array of tool events with `toolUseId`, `summary`, `input`, `output`,
  `status`, timestamps, and truncation flags.
- `response_content`: final assistant response when available.
- `error_json`: `{ code, message }`.

Constraints:
- Runs reference `projectId` (required) and `sessionId` (optional).
- Completed runs should have `completedAt` and `response_content` or `error_json`.

Status note:
- `launched` is used for **terminal-launched** runs created before the first hook arrives.
  The first hook transitions `launched → running`.

Relationships:
- **Run belongs to Project** (always)
- **Run optionally belongs to Session**

### Recordings
Recordings capture hook payloads for replay. We store metadata in DB; events remain
file-backed JSONL unless explicitly configured.

Key fields:
- `recordingId`, `projectId`
- `name`, `status`
- `startedAt`, `stoppedAt`
- `eventCount`
- `hookCounts` (JSON)
- `eventsStorage` (`jsonl` | `db`)
- `eventsRootKind` + `eventsPath` (relative path if `jsonl`)

Relationship:
- **1 Recording → many RecordingEvents** (if stored in DB)

Recording event structure (TapeEventV1):
- `seq` monotonic integer (per recording)
- `capturedAt`, `source`
- `meta` (HookIngressMeta: hookRunId, pid, ts, host?)
- `hook` (raw hook payload)
- `permissionResponse` (optional)
- `derived` (optional, e.g., `lastResponse`)

### Session Outputs (File-backed Artifacts)
Session outputs capture references to transcript files or other backend-generated
artifacts. They are file-backed with metadata in DB.

Key fields:
- `outputId`
- `sessionId`
- `kind` (e.g., `transcript`, `pi_session`, `sdk_transcript`)
- `storageRootKind` + `relativePath`
- optional `pathAbs` (debug only; not used for serving)
- `sizeBytes`, `contentHash`
- `createdAt`, `lastSeenAt`

Examples:
- `kind=transcript`, `storageRootKind=cp_state_dir`, `relativePath=transcripts/<id>.jsonl`
- `kind=pi_session`, `storageRootKind=pi_sessions_dir`, `relativePath=--<cwd>--/<timestamp>_<id>.jsonl`

### Media (File-backed)
Media blobs represent attachments (images, files) used by CP or gateways.

Key fields:
- `mediaId`
- `filename`, `mimeType`, `sizeBytes`, `createdAt`
- `storageKind` (`file` | `db`)
- `storageRootKind` + `relativePath` (if file-backed)
- optional link to `projectId` or `runId`

Notes:
- Default storage is `file`. DB BLOB storage is optional for small blobs only.
- Deref via CP API ensures auth + consistent URLs for UI/gateway.

### Preferences
Per-project user preferences used by Master/Blaster workflows. These are currently in-memory
only (`PreferenceStore`) and should be persisted for durability across restarts.

Key fields:
- `projectId`
- `key`
- `valueJson` (JSON-encoded scalar: string/number/boolean/null)
- `updatedAt`

Notes:
- Setting a preference to `null` clears it (delete row).
- These are not part of legacy flat-file migration; they start empty.

### wrkq Index Cache (Normalized)
The wrkq cache is derived from the wrkq DB and indexed for admin/UI queries.
It is stored normalized for query performance and joins.

Entities:
- `wrkq_index_projects`
- `wrkq_index_tasks`
- `wrkq_index_containers`

Notes:
- These rows are derived and can be re-synced from wrkq.
- Treat as cache: safe to rebuild if needed.
- Provide a **truncate/rebuild** admin path for cache tables.
- Optional future split: `control-plane.db` (canonical) + `control-plane-cache.db` (wrkq cache)
   to reduce WAL churn and write contention. If split, add `CP_STATE_CACHE_DB_PATH` (or similar).

Task fields (from WrkqIndexService):
- Core task fields: `uuid`, `id`, `slug`, `title`, `state`, `priority`, `kind`, `updated_at_ms`.
- Relationships/metadata: `parent_task_uuid`, `assignee_json`, `labels_json`, `meta_json`.
- CP correlation: `cp_project_id`, `cp_run_id`, `cp_session_id`, `sdk_session_id`, `run_status`.
- UI fields: `project_ref_json`, `project_id_ref`, `project_name_ref`, `global_task_id`, `path`.
- Timestamps: store `*_at_ms` as canonical; keep `*_at_iso` for debugging if needed.

Container fields:
- `uuid`, `id`, `slug`, `title`, `path`, `parent_uuid`
- `kind` (`project` | `feature`), `etag`, `open_task_count`, `total_task_count`

### wrkq Actor Directory
Local actor directory for wrkq UI (not the wrkq DB itself).

Key fields:
- `actorId`, `slug`, `displayName`, `role`
- `meta` JSON
- `createdAtMs`, `updatedAtMs` (with optional ISO for debugging)

### Catalogs (Skills, Hooks, Tools)
Catalog entries are reusable assets referenced by projects. In the new DB:
- Full content is stored in DB for metadata + content consistency.
- Resource blobs are stored in DB (small) or as file references if large.

Entities:
- `skill_catalog` + `skill_resources`
- `hook_catalog`
- `tool_catalog`

Notes:
- `skill_resources` currently store content bytes; can be flipped to file refs if needed.
- Preserve existing store interfaces that materialize catalogs to disk:
  - `copyToDir()` and `syncFromDir()` become “DB ↔ directory” adapters.
  - `ProjectCodeMaterializer` continues to write generated files into project materialized dirs.

## Lifecycle and Write Points
This section describes **when** each entity is created/updated in CP.

### Project + Binding lifecycle
- Projects are created/updated via Admin/CLI commands (ProjectRegistry today).
- Bindings are created/updated alongside project configuration or via explicit bind actions.

### Session lifecycle
- Sessions are created during session resolution (e.g., when a conversation arrives).
- `lastActivityAt` is updated on run activity and hook events.
- Sessions can be archived or deleted; on archive/delete, observers are cleaned up.

### Run lifecycle (history only)
- Runs are created in memory when queued.
- A RunDetail snapshot is persisted on enqueue and on status changes (may capture in-progress states).
- If run history is disabled, no rows are persisted.

### Recording lifecycle
- Start: create recording row, set status `recording`, initialize events file.
- During recording: append TapeEvent JSONL; increment eventCount.
- Stop: mark status `stopped`, write hookCounts, finalize metadata.

### wrkq index lifecycle
- CP watches wrkq DB; on updates it rebuilds cache rows for projects.
- Cache can be rebuilt from wrkq DB without losing canonical state.

### Catalog lifecycle
- Skills/hooks/tools are created or updated via admin endpoints; content hash changes.
- Inline project code is stored per project and materialized to files as needed.

### Media lifecycle
- Media is stored on upload/attachment ingestion, generating an ID + metadata.
- Deref endpoints stream the file for UI/gateway rendering.

## Invariants and Cascades
- Deleting a project cascades to sessions, bindings, runs, recordings, and wrkq cache rows.
- If a binding references a session, the session must belong to the same project.
- Session deletion should nullify binding.session_id (not delete binding).
- Run history is append-only except for retention pruning.
- wrkq index rows are derived and can be truncated/rebuilt at any time.
- Binding uniqueness is enforced by `(gateway_id, conversation_key)` with no NULLs.
- Storage discriminators (media, recordings) should be enforced via CHECK constraints.

## ER Diagram (Target)
```mermaid
erDiagram
  PROJECTS ||--o{ BINDINGS : routes
  PROJECTS ||--o{ SESSIONS : owns
  PROJECTS ||--o{ PREFERENCES : has
  SESSIONS ||--o{ RUNS : has
  PROJECTS ||--o{ RUNS : has
  PROJECTS ||--o{ RECORDINGS : captures
  RECORDINGS ||--o{ RECORDING_EVENTS : contains
  PROJECTS ||--o{ PROJECT_CODE : inline_code
  PROJECT_CODE ||--o{ PROJECT_CODE_RESOURCES : has
  SKILL_CATALOG ||--o{ SKILL_RESOURCES : has
  PROJECTS ||--o{ WRKQ_INDEX_PROJECTS : indexes
  WRKQ_INDEX_PROJECTS ||--o{ WRKQ_INDEX_TASKS : tasks
  WRKQ_INDEX_PROJECTS ||--o{ WRKQ_INDEX_CONTAINERS : containers
  SESSIONS ||--o{ SESSION_OUTPUTS : outputs
  PROJECTS ||--o{ MEDIA : owns
```

## Schema (SQL, annotated)
This schema is intended as the target structure and is annotated to clarify
relationships and data intent. JSON columns store canonical shapes from
`packages/shared/src/types.ts`.

```sql
-- Migration tracking
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL,
  description TEXT NOT NULL
);

-- Key/value metadata (import markers, versioning, etc.)
CREATE TABLE cp_kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- Projects
CREATE TABLE projects (
  project_id TEXT PRIMARY KEY,
  root_dir TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  permission_policy_json TEXT,
  session_backend_json TEXT,
  personas_json TEXT,
  sidecar_json TEXT,
  agent_spaces_json TEXT,
  asp_target_json TEXT,
  wrkq_db_path TEXT,
  wrkq_enabled INTEGER CHECK (wrkq_enabled IN (0,1)),
  wrkq_display_name TEXT
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (permission_policy_json IS NULL OR json_valid(permission_policy_json))
);

CREATE TABLE project_code (
  code_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('skill', 'hook', 'tool')),
  name TEXT NOT NULL,
  description TEXT,
  markdown TEXT,
  typescript TEXT,
  schema_json TEXT,
  events_json TEXT,
  catalog_id TEXT,
  content_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  priority INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  frontmatter_json TEXT
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (frontmatter_json IS NULL OR json_valid(frontmatter_json))
);

CREATE TABLE project_code_resources (
  code_id TEXT NOT NULL REFERENCES project_code(code_id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  mime_type TEXT,
  last_updated_at INTEGER NOT NULL,
  PRIMARY KEY (code_id, path)
);

-- Sessions
CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  created_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  name TEXT,
  description TEXT,
  backend_kind TEXT NOT NULL CHECK (backend_kind IN ('agent-sdk','pi','playback','mock')),
  backend_json TEXT,
  source_json TEXT,
  gateway_meta_json TEXT
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (backend_json IS NULL OR json_valid(backend_json))
  -- CHECK (source_json IS NULL OR json_valid(source_json))
  -- CHECK (gateway_meta_json IS NULL OR json_valid(gateway_meta_json))
);

CREATE INDEX sessions_project_id ON sessions(project_id);
CREATE INDEX sessions_last_activity ON sessions(last_activity_at);

-- Bindings
CREATE TABLE bindings (
  binding_id TEXT PRIMARY KEY,
  gateway_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
  session_backend_json TEXT,
  conversation_kind TEXT NOT NULL,
  conversation_workspace_id TEXT,
  conversation_channel_id TEXT,
  conversation_thread_id TEXT,
  conversation_user_id TEXT,
  conversation_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (session_backend_json IS NULL OR json_valid(session_backend_json)),
  CHECK (conversation_key <> '')
);

CREATE UNIQUE INDEX bindings_unique_conversation_key
  ON bindings (gateway_id, conversation_key);

CREATE INDEX bindings_by_project
  ON bindings(project_id);

CREATE INDEX bindings_by_gateway
  ON bindings(gateway_id);

-- Runs (history)
CREATE TABLE runs (
  run_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','injecting','running','awaiting_permission','completed','failed','cancelled','launched')),
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  input_content TEXT NOT NULL,
  input_truncated INTEGER CHECK (input_truncated IN (0,1) OR input_truncated IS NULL),
  input_attachments_json TEXT,
  progress_json TEXT,
  tool_history_json TEXT,
  response_content TEXT,
  response_truncated INTEGER CHECK (response_truncated IN (0,1) OR response_truncated IS NULL),
  error_json TEXT
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (input_attachments_json IS NULL OR json_valid(input_attachments_json))
  -- CHECK (progress_json IS NULL OR json_valid(progress_json))
  -- CHECK (tool_history_json IS NULL OR json_valid(tool_history_json))
  -- CHECK (error_json IS NULL OR json_valid(error_json))
);

CREATE INDEX runs_project_created ON runs(project_id, created_at DESC);
CREATE INDEX runs_session_created ON runs(session_id, created_at DESC);
CREATE INDEX runs_status ON runs(status);

-- Session outputs (file-backed metadata)
CREATE TABLE session_outputs (
  output_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  storage_root_kind TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  path_abs TEXT,
  size_bytes INTEGER,
  content_hash TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  CHECK (relative_path <> '')
);

-- Recordings
CREATE TABLE recordings (
  recording_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('recording', 'stopped')),
  started_at INTEGER NOT NULL,
  stopped_at INTEGER,
  event_count INTEGER NOT NULL,
  hook_counts_json TEXT,
  events_storage TEXT NOT NULL DEFAULT 'jsonl' CHECK (events_storage IN ('jsonl','db')),
  events_root_kind TEXT,
  events_path TEXT,
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (hook_counts_json IS NULL OR json_valid(hook_counts_json))
  CHECK (
    (events_storage='jsonl' AND events_root_kind IS NOT NULL AND events_path IS NOT NULL) OR
    (events_storage='db' AND events_root_kind IS NULL AND events_path IS NULL)
  )
);

-- Optional: store recording events in DB (if enabled)
CREATE TABLE recording_events (
  recording_id TEXT NOT NULL REFERENCES recordings(recording_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  captured_at INTEGER NOT NULL,
  source TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  hook_json TEXT NOT NULL,
  permission_response_json TEXT,
  derived_json TEXT,
  PRIMARY KEY (recording_id, seq)
);

-- Media (file-backed by default)
CREATE TABLE media (
  media_id TEXT PRIMARY KEY,
  filename TEXT,
  mime_type TEXT,
  size_bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  storage_kind TEXT NOT NULL CHECK (storage_kind IN ('db', 'file')),
  storage_root_kind TEXT,
  relative_path TEXT,
  data BLOB,
  project_id TEXT REFERENCES projects(project_id) ON DELETE SET NULL,
  run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
  CHECK (
    (storage_kind='file' AND storage_root_kind IS NOT NULL AND relative_path IS NOT NULL AND data IS NULL) OR
    (storage_kind='db' AND data IS NOT NULL AND storage_root_kind IS NULL AND relative_path IS NULL)
  )
);

-- Preferences (per-project)
CREATE TABLE preferences (
  project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, key)
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (json_valid(value_json))
);

-- wrkq actor directory
CREATE TABLE wrkq_actors (
  actor_id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT,
  role TEXT NOT NULL CHECK (role IN ('human', 'agent', 'system')),
  meta_json TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  created_at_iso TEXT,
  updated_at_iso TEXT
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (meta_json IS NULL OR json_valid(meta_json))
);

-- wrkq index cache (normalized)
CREATE TABLE wrkq_index_projects (
  project_id TEXT PRIMARY KEY REFERENCES projects(project_id) ON DELETE CASCADE,
  project_name TEXT NOT NULL,
  last_event_id INTEGER NOT NULL DEFAULT 0,
  last_event_at_ms INTEGER,
  last_event_at_iso TEXT,
  last_sync_at_ms INTEGER,
  last_sync_at_iso TEXT
);

CREATE TABLE wrkq_index_tasks (
  project_id TEXT NOT NULL REFERENCES wrkq_index_projects(project_id) ON DELETE CASCADE,
  task_uuid TEXT NOT NULL,
  task_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  priority INTEGER NOT NULL,
  kind TEXT NOT NULL,
  parent_task_uuid TEXT,
  assignee_json TEXT,
  due_at_ms INTEGER,
  due_at_iso TEXT,
  labels_json TEXT,
  meta_json TEXT,
  updated_at_ms INTEGER NOT NULL,
  updated_at_iso TEXT,
  etag INTEGER NOT NULL,
  requested_by_project_id TEXT,
  assigned_project_id TEXT,
  acknowledged_at_ms INTEGER,
  acknowledged_at_iso TEXT,
  resolution TEXT,
  cp_project_id TEXT,
  cp_run_id TEXT,
  cp_session_id TEXT,
  sdk_session_id TEXT,
  run_status TEXT,
  blocked_by_json TEXT,
  project_ref_json TEXT,
  project_id_ref TEXT,
  project_name_ref TEXT,
  global_task_id TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (project_id, task_uuid)
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (assignee_json IS NULL OR json_valid(assignee_json))
  -- CHECK (labels_json IS NULL OR json_valid(labels_json))
  -- CHECK (meta_json IS NULL OR json_valid(meta_json))
  -- CHECK (blocked_by_json IS NULL OR json_valid(blocked_by_json))
  -- CHECK (project_ref_json IS NULL OR json_valid(project_ref_json))
);

CREATE INDEX wrkq_tasks_by_state ON wrkq_index_tasks(project_id, state);

CREATE TABLE wrkq_index_containers (
  project_id TEXT NOT NULL REFERENCES wrkq_index_projects(project_id) ON DELETE CASCADE,
  container_uuid TEXT NOT NULL,
  id TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  path TEXT NOT NULL,
  parent_uuid TEXT,
  kind TEXT NOT NULL,
  sort_index INTEGER NOT NULL,
  section_uuid TEXT,
  etag INTEGER NOT NULL,
  open_task_count INTEGER NOT NULL,
  total_task_count INTEGER NOT NULL,
  PRIMARY KEY (project_id, container_uuid)
);

-- Catalogs
CREATE TABLE skill_catalog (
  skill_id TEXT PRIMARY KEY,
  markdown TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  frontmatter_json TEXT
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (frontmatter_json IS NULL OR json_valid(frontmatter_json))
);

CREATE TABLE skill_resources (
  skill_id TEXT NOT NULL REFERENCES skill_catalog(skill_id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  mime_type TEXT,
  last_updated_at INTEGER NOT NULL,
  content BLOB NOT NULL,
  PRIMARY KEY (skill_id, path)
);

CREATE TABLE hook_catalog (
  hook_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  events_json TEXT NOT NULL,
  typescript TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (events_json IS NULL OR json_valid(events_json))
);

CREATE TABLE tool_catalog (
  tool_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  schema_json TEXT NOT NULL,
  typescript TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
  -- Optional JSON validity checks (requires JSON1):
  -- CHECK (schema_json IS NULL OR json_valid(schema_json))
);
```

## Schema Evolution Policy
SQLite has limited `ALTER TABLE` capabilities. The migration framework should explicitly use:
- **Table rebuild**: create new table → copy data → drop old → rename.
or
- **Expand/contract**: add columns + backfill + later cleanup.

For constraints added after initial deployment, prefer table rebuild migrations.

Optional optimization:
- For large composite PK tables (e.g., `wrkq_index_tasks`, `recording_events`), consider
  `WITHOUT ROWID` to reduce size and improve lookups.

## JSON Validity Checks
If the SQLite build includes JSON1 (common), enable `json_valid(...)` CHECK constraints
on JSON columns. If JSON1 is unavailable, skip these checks and rely on application validation.

## File-Backed Artifact Deref API (CP)
Large artifacts are stored as files and referenced by DB. CP exposes read-only
dereference endpoints to retrieve content.

Suggested endpoints (auth via `x-cp-token`):
- `GET /admin/media/:mediaId` → stream media file
- `GET /admin/session-outputs/:outputId` → stream transcript/session file
- `GET /admin/recordings/:recordingId/events` → stream JSONL events

Behavior:
- Validate ID format and DB ownership (project/session context).
- Resolve `storage_root_kind` to an allowlisted root directory.
- Join root + `relative_path`, then `realpath()` and confirm it stays within root.
- Refuse `..` segments and (optionally) refuse symlinks by default.
- Stream file with `Content-Type` when available; support `Range` for large files.
- Prefer `ETag` from `content_hash` when available; consider `Cache-Control: private`.
- For missing files, return 404 with metadata summary (optional).

## Migration Strategy
Storage mode (rollout control):
- `CP_STATE_STORAGE=auto` (default): if DB exists, use it; else create/import DB and use it.
- `CP_STATE_STORAGE=sqlite`: force SQLite; fail fast if DB cannot be created/opened/migrated.
- `CP_STATE_STORAGE=files`: force legacy file-backed state (debug/rollback path).

1) **DB bootstrap**
   - If DB file exists and has migrations, use it.
   - If DB is empty, create schema and import flat files.
   - Import should be **transactional** (rollback on failure).
   - Import is **idempotent** when `cp.import.completed_at_ms` is present.
   - Use `cp_kv` to store import markers:
     - `cp.import.legacy_state_hash`
     - `cp.import.completed_at_ms`
     - `cp.db.created_by_version`

2) **Import order**
   - Projects → Bindings → Sessions → Runs → Recordings → wrkq caches → Catalogs → Media
   - Runs: prefer `runs/<runId>.json` as truth; use `runs/index.json` only to discover/prune.
   - Bindings: compute `conversation_key` with the same normalization used at runtime.
   - Recordings: store metadata, record `events_root_kind` + `events_path` and `events_storage='jsonl'`.
   - Media: store metadata plus `storage_root_kind` + `relative_path` for file-backed storage.

3) **Cutover**
   - Switch repository implementations to DB-backed ones.
   - Keep flat files untouched during the first release to allow rollback.

4) **Verification**
   - Compare counts and sample hashes between legacy files and DB rows.
   - Catalogs: verify `content_hash`/`markdown_hash` match computed hashes of stored content.
   - Add `cp db export --format=legacy-files` for rollback.
   - Add `cp db verify --against=legacy` to compare counts and hashes.
   - Verify file-backed artifacts exist; mark missing paths explicitly.

5) **Optional shadow-write (safety release)**
   - Reads from files, writes to both file + DB.
   - Background verifier compares and logs mismatches.

## Post-Migration Cleanup Policy
Options after a successful cutover:
- Conservative (recommended): keep legacy JSON files/dirs in place but stop writing them.
- Optional cleanup: move legacy files into `state/legacy/` (or rename to `*.bak`) after verification.
- Future: add an admin/CLI “compact state” command that archives or removes legacy files safely.

## Rollout Sequence (Low Risk)
Suggested implementation order to minimize behavioral changes:
1. Introduce a shared DB handle (e.g., `SqliteState`) + migrations behind `CP_STATE_STORAGE`.
2. Migrate `ProjectRegistry` and `SessionRepository` (highest value, lowest complexity).
3. Migrate `RunHistoryRepository` and recordings metadata (reduces file churn).
4. Migrate wrkq caches and actor directory.
5. Migrate catalog stores (skills/hooks/tools) while preserving materialization workflows.
6. Persist `PreferenceStore` to the `preferences` table.
7. Add/maintain `cp db verify` + `cp db export` for confidence and rollback.
8. After cutover, update high-level docs to reflect SQLite as the durable store.

## Repository Replacement Plan (Implementation Context)
Design goal: keep method signatures and in-memory caches where useful (fast routing), while
swapping persistence from “rewrite JSON files” to row-level SQL upserts/deletes.

Current file-backed components and their DB replacements:
- `ProjectRegistry` → `ProjectRepository` (projects + bindings + inline code).
- `SessionRepository` → `SessionRepositoryDB`.
- `RunHistoryRepository` → `RunHistoryRepositoryDB`.
- `RecordingsRepository` + `RecordingsManager` → DB-backed metadata, file-backed events.
- `WrkqIndexService` → same behavior, but persistence in normalized tables.
- `WrkqActorDirectory` → DB-backed.
- `SkillCatalogStore`, `HookCatalogStore`, `ToolCatalogStore` → DB-backed catalogs.
- `shared/media` → DB metadata + file-backed content, deref via CP API.
- `PreferenceStore` → DB-backed preferences (new `preferences` table).

Notes:
- `RunHistoryRepositoryDB` can drop the separate “index file” concept entirely; list/detail queries
  come from SQL, and retention pruning is a single SQL delete over the oldest rows.

## Retention & Limits
- Runs: enforce `CP_RUN_HISTORY_MAX_RUNS` as a DB prune job (delete oldest rows).
- Recordings: optional future `CP_RECORDINGS_MAX` or size-based pruning.
- Media: optional future `CP_MEDIA_MAX_BYTES` or TTL-based cleanup.

## Artifact Garbage Collection
Provide an explicit GC path for file-backed artifacts:
- Mark-and-sweep based on DB references (sessions, recordings, media).
- Optionally consider `last_seen_at` + TTL.
- Expose a dry-run admin/CLI command that reports reclaimable bytes before deleting.

## Access Patterns (Index Guidance)
Common queries and expected indices:
- List projects → `projects` primary key.
- List bindings per gateway → index on `bindings.gateway_id`.
- Resolve bindings by conversation → unique index on `(gateway_id, conversation_key)`.
- List bindings per project → index on `bindings.project_id`.
- List sessions per project by recency → index on `sessions.project_id`, `sessions.last_activity_at`.
- List runs per project/session by recency → indexes on `runs(project_id, created_at)` and `runs(session_id, created_at)`.
- wrkq task queries by state/priority → `wrkq_tasks_by_state` + additional indexes if needed.
- Preferences get/list per project → `preferences` primary key `(project_id, key)`.

## Risks / Tradeoffs
- **Large artifacts**: file-backed artifacts require correct path management and cleanup.
- **Concurrency**: multiple processes should not write to the same DB without clear ownership.
- **Native dependencies**: some SQLite drivers (e.g., `better-sqlite3`) require native builds.
- **DB growth with BLOBs**: if catalogs store large resources as BLOBs, DB size can grow quickly; consider a size threshold and store large resources as file-backed artifacts if needed.
- **WAL sidecars**: symlinked DB files can scatter WAL/SHM and cause corruption.
- **Cache churn**: wrkq cache writes can increase WAL growth and write contention.
- **Migration safety**: partial imports must be detectable and retryable.
- **Schema evolution**: migrations must be incremental and backward-compatible.

## Open Questions
- Should recording events ever move to DB by default, or remain JSONL only?
- Should skill resources remain BLOBs or become file-backed for large assets?
- Should we add database-level validation for JSON columns (via CHECK or JSON1)?
- Should wrkq cache live in a separate cache DB by default to reduce WAL churn?
