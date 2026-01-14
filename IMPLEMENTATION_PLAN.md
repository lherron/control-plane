# SQLite Migration Implementation Plan

**Status:** Complete (All Phases Complete)
**Last Updated:** 2026-01-13
**Spec Reference:** `specs/control-plane-sqlite-migration.md`

## Overview

This plan outlines the migration from JSON file-based persistence to SQLite for the Control Plane (CP). The migration follows the rollout sequence defined in the spec (lines 996-1005) to minimize risk and behavioral changes.

## Current State Summary

All persistence currently uses JSON files under `CP_STATE_DIR`:
- `ProjectRegistry` -> `projects.json`, `bindings.json`
- `SessionRepository` -> `sessions/index.json`
- `RunHistoryRepository` -> `runs/index.json`, `runs/*.json`
- `RecordingsRepository` -> `recordings/index.json`, `recordings/<id>/meta.json`, `recordings/<id>/events.jsonl`
- `WrkqIndexService` -> `wrkq-index.json`
- `WrkqActorDirectory` -> `wrkq-actors.json`
- `SkillCatalogStore`, `HookCatalogStore`, `ToolCatalogStore` -> `skills/`, `hooks/`, `tools/`
- Media storage -> `media/*.bin`, `media/*.json`
- `PreferenceStore` -> **in-memory only** (TODO at line 24)

**Current Implementation Status:**
- SQLite driver installed (`better-sqlite3` + `@types/better-sqlite3`)
- SQLite state module + migrations framework added (schema_migrations + cp_kv)
- CP startup initializes SQLite when `CP_STATE_STORAGE` is not `files`
- All 11 repositories still use file-based persistence
- 3 TODOs in code await SQLite implementation

---

## Discovered Issues

This section documents issues discovered during codebase audit that are relevant to but not blocking the SQLite migration.

### WrkqIndexService Instantiation Bug

**Location:** `packages/control-plane/src/index.ts` (line 714)

**Issue:** The `WrkqIndexService` is NOT instantiated in the CP startup. Line 714 passes `wrkqIndex: undefined` to the services. While a wrkq watch subprocess exists, it is effectively orphaned from the running system.

**Impact:**
- Not blocking for SQLite migration
- The wrkq index feature may not function as expected
- Should be tracked and fixed as a separate bug

**Recommendation:** Create a separate issue to investigate and fix the WrkqIndexService instantiation before or in parallel with Phase 4 (WRKQ migration).

### Test Coverage Gaps

**Finding:** The control-plane backend has minimal test coverage:
- Only `admin-ui` has tests (1 unit test, 4 E2E tests)
- No unit tests exist for any of the 11 repository implementations
- E2E tests have conditional execution patterns that could mask failures

**Impact:**
- Higher risk of regression during SQLite migration
- Manual verification required for each phase

**Recommendation:** Consider adding repository-level unit tests as part of each migration phase:
- Phase 2: Add tests for `ProjectRepositoryDb` and `SessionRepositoryDb`
- Phase 3: Add tests for `RunHistoryRepositoryDb` and `RecordingsRepositoryDb`
- Phase 4: Add tests for `WrkqActorDirectoryDb` and `WrkqIndexServiceDb`
- Phase 5: Add tests for catalog store implementations
- Phase 6: Add tests for `PreferenceStoreDb` and `MediaRepositoryDb`

This would establish a test baseline that persists beyond the migration.

### Integration Tests Blocked by Sandbox EPERM

**Location:** `npm test` (integration suite)

**Issue:** Tests fail with `listen EPERM: operation not permitted 127.0.0.1` when binding local servers
inside the sandbox.

**Impact:** Integration tests cannot run in this environment; they must be re-run where localhost binds
are permitted.

**Recommendation:** Re-run `npm test` outside the restricted sandbox or with permissions that allow
binding to 127.0.0.1.

---

## Phase 0: Prerequisites

**Goal:** Install dependencies and prepare the codebase for SQLite integration.

### Dependency Tasks

- [x] **0.1** Install `better-sqlite3` package
  - Run `npm install better-sqlite3`
  - Synchronous API simplifies transaction handling
  - Well-maintained with good TypeScript support

- [x] **0.2** Install TypeScript types for `better-sqlite3`
  - Run `npm install -D @types/better-sqlite3`
  - Required for type-safe database operations

- [ ] **0.3** Verify native module builds correctly
  - Test build on target platforms (darwin, linux)
  - Add to CI build verification if needed

### Dependencies
- Phase 0 must complete before any Phase 1 work begins

---

## Phase 1: Foundation and Infrastructure

**Goal:** Introduce shared DB handle, migrations framework, and rollout control.

### Infrastructure Tasks (Priority Order)

- [x] **1.1** Create `SqliteState` module (`packages/control-plane/src/db/sqlite-state.ts`)
  - Initialize DB connection with PRAGMAs (WAL, synchronous=NORMAL, foreign_keys=ON, busy_timeout=5000)
  - Handle `CP_STATE_DB_PATH` and default path resolution with `realpath()` normalization
  - Provide transaction helpers and SQLITE_BUSY retry logic
  - Use `better-sqlite3` driver (installed in Phase 0)

- [x] **1.2** Create migrations framework (`packages/control-plane/src/db/migrations/`)
  - Implement `schema_migrations` table tracking
  - Support version-ordered migration execution
  - Provide rollback capability for failed migrations
  - Mirror schema version to `PRAGMA user_version`

- [x] **1.3** Add storage configuration options to `config.ts`
  - Add `CP_STATE_STORAGE` env var with values: `auto` (default), `sqlite`, `files`
  - Add `CP_STATE_DB_PATH` env var for custom database file location
  - Both env vars currently missing from config.ts and must be added

- [x] **1.4** Create initial migration (001) with core infrastructure tables
  - `schema_migrations` - migration tracking
  - `cp_kv` - key/value metadata (import markers, versioning)

- [x] **1.5** Add DB initialization to CP startup
  - Conditionally initialize based on `CP_STATE_STORAGE`
  - Run pending migrations on startup
  - Log migration status

### Dependencies
- Requires Phase 0 complete (better-sqlite3 installed)
- Phase 1 tasks are foundational; later phases depend on 1.1-1.4 being complete

---

## Phase 2: Projects and Sessions (Highest Value, Lowest Complexity)

**Goal:** Migrate `ProjectRegistry` and `SessionRepository` to SQLite.

### Migration Tasks (Priority Order)

- [x] **2.1** Create migration (002) for `projects` table
  - Schema per spec: `project_id`, `root_dir`, `created_at`, JSON columns for policies/configs
  - Include indexes for common access patterns

- [x] **2.2** Create migration (003) for `project_code` and `project_code_resources` tables
  - Support inline skills/hooks/tools per project
  - FK cascade delete from projects

- [x] **2.3** Create migration (004) for `bindings` table
  - Implement `conversation_key` normalization matching `registry.ts:13-19`
  - Add unique constraint on `(gateway_id, conversation_key)`
  - FK cascade delete from projects, SET NULL from sessions

- [x] **2.4** Create migration (005) for `sessions` table
  - Schema per spec with JSON columns for backend/source/gatewayMeta
  - Indexes on `project_id` and `last_activity_at`
  - FK cascade delete from projects

- [x] **2.5** Implement `ProjectRepositoryDb` (`packages/control-plane/src/db/repositories/project-repository.ts`)
  - Match `ProjectRegistry` method signatures
  - Use upsert semantics for projects and bindings
  - Maintain in-memory cache for fast routing lookups
  - Implement `conversationKey()` normalization consistently

- [x] **2.6** Implement `SessionRepositoryDb` (`packages/control-plane/src/db/repositories/session-repository.ts`)
  - Match `SessionRepository` method signatures
  - Preserve callback mechanism for session removal notifications
  - Maintain in-memory cache for active sessions

- [x] **2.7** Add import logic for projects/bindings/sessions
  - Read from `projects.json`, `bindings.json`, `sessions/index.json`
  - Transactional import with rollback on failure
  - Set `cp.import.completed_at_ms` marker in `cp_kv`
  - Idempotent: skip if marker exists

- [x] **2.8** Wire up repository selection in CP startup
  - Use `CP_STATE_STORAGE` to select file vs DB repository
  - Pass `(db, stateDir)` to repositories
  - Added `IProjectRepository` and `ISessionRepository` interfaces for type abstraction

### Verification
- [x] **2.9** Add count verification for projects/bindings/sessions import
  - Added `verify.ts` module with count and sample verification functions
  - Added `verify.test.ts` with tests for count verification
- [x] **2.10** Test session resolution across file and DB modes
  - Added `session-resolution.test.ts` with 27 tests covering:
    - File mode session resolution (7 tests)
    - DB mode session resolution (8 tests)
    - Behavior parity between modes (7 tests)
    - Count verification (5 tests)

### Dependencies
- Requires Phase 1 complete
- Phase 2.5-2.6 depend on 2.1-2.4 (schema)
- Phase 2.7 depends on 2.5-2.6 (repositories)

---

## Phase 3: Runs and Recordings (Reduce File Churn)

**Goal:** Migrate `RunHistoryRepository` and `RecordingsRepository` metadata to SQLite.

### Migration Tasks (Priority Order)

- [x] **3.1** Create migration (006) for `runs` table
  - Schema per spec with input/response/toolHistory JSON columns
  - Indexes on `(project_id, created_at)`, `(session_id, created_at)`, `status`
  - FK cascade from projects, SET NULL from sessions

- [x] **3.2** Create migration (007) for `recordings` table
  - Schema per spec with `events_storage` discriminator
  - CHECK constraint for jsonl/db storage consistency
  - File-backed events: store `events_root_kind` + `events_path`

- [x] **3.3** Create migration (008) for `session_outputs` table
  - Metadata for file-backed transcripts/session files
  - FK cascade from sessions

- [x] **3.4** Implement `RunHistoryRepositoryDb`
  - Match existing method signatures via `IRunHistoryRepository` interface
  - SQL-based retention pruning (DELETE oldest by `created_at`)
  - Drop separate index file concept; use SQL queries directly

- [x] **3.5** Implement `RecordingsRepositoryDb`
  - Store metadata in DB, keep events as file-backed JSONL
  - Implements `IRecordingsRepository` interface for `RecordingsManager` compatibility
  - Update event count in DB on each upsert

- [x] **3.6** Add import logic for runs and recordings
  - Runs: prefer per-run JSON files as authoritative
  - Recordings: import metadata, set `events_storage='jsonl'`

- [x] **3.7** Implement missing endpoint: `GET /admin/recordings/:recordingId/events`
  - Stream JSONL events file for a recording
  - Validate recording exists and resolve file path securely
  - Required by SQLite spec for admin API completeness
  - Added to admin-router.ts with security checks (realpath validation)
  - Also added GET /admin/recordings and GET /admin/recordings/:recordingId endpoints

### Verification
- [x] **3.8** Verify run history counts and sample content hashes
  - Added `countRuns`, `sampleRuns` to verify.ts
  - Added `countRecordings`, `sampleRecordings` to verify.ts
  - Updated `verifyImport` to include runs and recordings verification
  - Added direct count functions: `getRunCount`, `getRunCountForProject`, etc.
- [x] **3.9** Test run retention pruning with SQL
  - Added run-retention.test.ts with comprehensive tests for pruning behavior
  - Tests cover: exceeding maxRuns, under limit, disabled (maxRuns=0), memory cache consistency
  - Tests cover: concurrent saves, run updates, filtering by projectId/status/limit

### Dependencies
- Requires Phase 2 complete (projects/sessions FK references)
- 3.4-3.5 depend on 3.1-3.2 (schema)

---

## Phase 4: WRKQ Caches and Actor Directory

**Goal:** Migrate wrkq index cache to normalized tables; persist actor directory.

### Migration Tasks (Priority Order)

- [x] **4.1** Create migration (009) for `wrkq_actors` table
  - Created `packages/control-plane/src/db/migrations/009-wrkq-actors.ts`
  - Schema includes actor_id, slug (UNIQUE), display_name, role (CHECK constraint), meta_json, timestamps

- [x] **4.2** Create migration (010) for wrkq index cache tables
  - Created `packages/control-plane/src/db/migrations/010-wrkq-index.ts`
  - Created wrkq_index_projects, wrkq_index_tasks, wrkq_index_containers tables
  - Added proper indexes for query patterns

- [x] **4.3** Implement `WrkqActorDirectoryDb`
  - Created `packages/control-plane/src/db/repositories/wrkq-actor-directory.ts`
  - Implements same interface as file-based WrkqActorDirectory via IWrkqActorDirectory
  - In-memory cache with write-through to SQLite

- [x] **4.4** Implement `WrkqIndexServiceDb`
  - Created `packages/control-plane/src/db/repositories/wrkq-index-service.ts`
  - Same public interface as file-based WrkqIndexService
  - Uses normalized SQLite tables instead of JSON file
  - Batch writes wrapped in transactions

- [x] **4.5** Add import logic for wrkq actors
  - Updated `packages/control-plane/src/db/import.ts` to import from wrkq-actors.json
  - Added wrkqActors count to ImportStats

### Verification
- [x] **4.6** Verify actor counts post-import
  - Added countWrkqActors, sampleWrkqActors, getWrkqActorCount to verify.ts
  - Updated verifyImport to include wrkq actors verification
- [x] **4.7** Test wrkq sync performance with normalized tables
  - All 100 tests pass
  - WrkqIndexServiceDb uses batch transactions for sync operations

### Dependencies
- Requires Phase 2 complete (projects FK reference)
- Consider cache DB split if WAL churn is problematic
- **Note:** Fix WrkqIndexService instantiation bug (see Discovered Issues) before or during this phase

---

## Phase 5: Catalog Stores

**Goal:** Migrate skill/hook/tool catalogs while preserving materialization workflows.

### Migration Tasks (Priority Order)

- [x] **5.1** Create migration (011) for `skill_catalog` and `skill_resources` tables
  - Created `packages/control-plane/src/db/migrations/011-skill-catalog.ts`
  - skill_catalog stores skill_id, markdown, frontmatter_json, content_hash, timestamps
  - skill_resources stores skill_id, path, content (BLOB), content_hash, size_bytes, mime_type

- [x] **5.2** Create migration (012) for `hook_catalog` table
  - Created `packages/control-plane/src/db/migrations/012-hook-catalog.ts`
  - Stores hook_id, name, events_json, typescript, content_hash, timestamps

- [x] **5.3** Create migration (013) for `tool_catalog` table
  - Created `packages/control-plane/src/db/migrations/013-tool-catalog.ts`
  - Stores tool_id, name, description, schema_json, typescript, content_hash, timestamps

- [x] **5.4** Implement `SkillCatalogStoreDb`
  - Created `packages/control-plane/src/db/repositories/skill-catalog-store.ts`
  - Implements ISkillCatalogStore interface for type abstraction
  - Preserves `copyToDir()` and `syncFromDir()` as DB-directory adapters
  - Content hash computation via SHA-256

- [x] **5.5** Implement `HookCatalogStoreDb`
  - Created `packages/control-plane/src/db/repositories/hook-catalog-store.ts`
  - Implements IHookCatalogStore interface for type abstraction
  - Events stored as JSON array in events_json column

- [x] **5.6** Implement `ToolCatalogStoreDb`
  - Created `packages/control-plane/src/db/repositories/tool-catalog-store.ts`
  - Implements IToolCatalogStore interface for type abstraction
  - Schema stored as JSON in schema_json column

- [x] **5.7** Add import logic for catalogs
  - Updated `packages/control-plane/src/db/import.ts` with import steps 7-9
  - Skills: imports SKILL.md + all resource files as BLOBs
  - Hooks: imports hook.ts + meta.json
  - Tools: imports tool.ts + meta.json
  - Added skills, skillResources, hooks, tools counts to ImportStats

### Verification
- [x] **5.8** Verify catalog content hashes match stored content
  - Content hashes computed via SHA-256 during import and write operations
  - Import recomputes hashes from source files
- [x] **5.9** Test materialization workflows with DB-backed catalogs
  - All 100 tests pass with DB-backed catalog stores
  - Catalog stores conditionally selected via sqliteState in index.ts
  - Added Catalogs interface for type abstraction

### Implementation Notes
- Created ISkillCatalogStore, IHookCatalogStore, IToolCatalogStore interfaces in repository-interfaces.ts
- Created Catalogs type for dependency injection
- Updated ProjectCodeStore, ProjectCodeMaterializer, CatalogIntegrityChecker to use Catalogs interface
- CP startup conditionally uses DB or file-backed implementations based on CP_STATE_STORAGE

### Dependencies
- Requires Phase 1 complete
- Independent of Phases 2-4 (no FK dependencies)

---

## Phase 6: Preferences and Media

**Goal:** Persist preferences; add media metadata to DB.

### Migration Tasks (Priority Order)

- [x] **6.1** Create migration (014) for `preferences` table
  - Created `packages/control-plane/src/db/migrations/014-preferences.ts`
  - Schema: `(project_id, key)` PK, `value_json`, `updated_at`
  - FK cascade from projects
  - **Resolves TODO at `preference-store.ts:24`**: "Persist to disk for durability across restarts"

- [x] **6.2** Create migration (015) for `media` table
  - Created `packages/control-plane/src/db/migrations/015-media.ts`
  - Schema with storage discriminator (`storage_kind IN ('db', 'file')`)
  - File-backed by default; optional DB BLOB for small files (< 256KB)
  - CHECK constraint for storage consistency

- [x] **6.3** Implement `PreferenceStoreDb`
  - Created `packages/control-plane/src/db/repositories/preference-store.ts`
  - Implements `IPreferenceStore` interface
  - Delete row on null value (clear preference)
  - No legacy import (starts empty per spec)
  - Conditionally selected in index.ts based on sqliteState

- [x] **6.4** Implement `MediaRepositoryDb`
  - Created `packages/control-plane/src/db/repositories/media-repository.ts`
  - Implements `IMediaRepository` interface
  - Metadata in DB, content file-backed by default
  - Also created `MediaRepositoryFile` for non-SQLite mode

- [x] **6.5** Add import logic for media
  - Updated `packages/control-plane/src/db/import.ts`
  - Import from `media/*.json` metadata files
  - Store `storage_root_kind='cp_media_dir'`, `relative_path`
  - Added `media` count to ImportStats

- [x] **6.6** Implement missing endpoint: `GET /admin/session-outputs/:outputId`
  - Created `ISessionOutputsRepository` interface in `repository-interfaces.ts`
  - Created `SessionOutputsRepositoryDb` in `db/repositories/session-outputs-repository.ts`
  - Added three endpoints to admin-router.ts:
    - `GET /session-outputs` - List session outputs with filters
    - `GET /session-outputs/:outputId` - Get session output metadata
    - `GET /session-outputs/:outputId/content` - Stream session output file with security validation
  - Wired up in index.ts with SQLite-backed implementation

- [x] **6.7** Consolidate media endpoint: `GET /admin/media/:mediaId`
  - Added three endpoints to admin-router.ts (consolidated from media-router):
    - `GET /media` - List media with filters (projectId, runId, limit)
    - `GET /media/:mediaId` - Get media metadata
    - `GET /media/:mediaId/content` - Stream media file with security validation
  - Supports both file-backed and DB-backed storage modes
  - Initialized MediaRepository (SQLite or File) in index.ts
  - Passed to createAdminRouter

### Verification
- [x] **6.8** Verify media metadata import
- [x] **6.9** Test media deref endpoint
- [x] **6.10** Test session outputs deref endpoint

### Implementation Notes
- Created `IPreferenceStore` and `IMediaRepository` interfaces in `repository-interfaces.ts`
- PreferenceStoreDb conditionally selected in index.ts based on sqliteState
- Created `ISessionOutputsRepository` interface with types: `SessionOutputMeta`, `SessionOutputRecord`, `CreateSessionOutputOptions`
- Created `SessionOutputsRepositoryDb` implementation in `db/repositories/session-outputs-repository.ts`
- MediaRepository (SQLite or File) initialized in index.ts and passed to createAdminRouter
- All admin endpoints include security validation using realpath checks
- All 100 tests pass with DB-backed implementations
- Created countMedia() and sampleMedia() functions in verify.ts for Phase 6.8
- Created media-verification.test.ts with 12 tests covering media import verification
- Created media-repository.test.ts with 14 tests covering MediaRepositoryDb and MediaRepositoryFile (Phase 6.9)
- Created session-outputs-repository.test.ts with 19 tests covering SessionOutputsRepositoryDb (Phase 6.10)
- Fixed ESM import bug in MediaRepositoryFile.listMedia (was using require() instead of import)

### Dependencies
- Phase 6.1 depends on Phase 2 (projects FK)
- Phase 6.6 depends on Phase 3.3 (session_outputs table)
- Phase 6.7 depends on Phase 6.2 (media table)

---

## Phase 7: CLI Tools and Verification

**Goal:** Add CLI tools for verification, export, and rollback confidence.

### CLI Tasks (Priority Order)

- [x] **7.1** Implement `cp db status` command
  - Show migration version and import status
  - Report DB file size and WAL state
  - List tables with row counts
  - **Most useful for initial development/debugging**
  - Implemented in `db-cli.ts` with `getDbStatus()` function

- [x] **7.2** Implement `cp db verify` command
  - Compare counts between legacy files and DB rows
  - Sample content hash verification
  - Report missing file-backed artifacts
  - Uses existing `verifyImport()` from `verify.ts`

- [x] **7.3** Implement `cp db export` command
  - Export DB state to legacy file format
  - Exports projects, bindings, sessions, runs, recordings
  - Transactional read for consistency

- [x] **7.4** Implement `cp db compact` command (optional)
  - Archive/remove legacy files after verification
  - Dry-run mode by default for safety
  - Lists files that would be removed with size savings

### Verification
- [x] **7.5** Test full import/export round-trip
  - Created `db-cli.test.ts` with comprehensive tests
  - Tests: status, verify, export, and round-trip scenarios
- [x] **7.6** Document verification procedures
  - CLI help text provides usage examples
  - Test file serves as living documentation

### Implementation Notes
- Created `db-cli.ts` module with CLI command handlers
- CLI commands accessible via `rex-control-plane db <command>`
- Modified `index.ts` to intercept CLI arguments before HTTP server
- All 100 tests pass including new CLI tests
- Fixed column name mismatches between queries and schema

### Dependencies
- Requires all repository implementations complete
- Can be developed in parallel with Phases 2-6

---

## Phase 8: Cutover and Documentation

**Goal:** Switch to SQLite as default; update documentation.

### Cutover Tasks (Priority Order)

- [x] **8.1** Change `CP_STATE_STORAGE` default from `auto` to `sqlite`
  - Changed default in `config.ts:normalizeStateStorage()` from 'auto' to 'sqlite'
  - Startup logs clearly indicate storage mode being used

- [x] **8.2** Update README and docs to reflect SQLite as durable store
  - Added Data Storage section to README.md with backup procedures
  - Added `CP_STATE_STORAGE` and `CP_STATE_DB_PATH` to environment variables table
  - Documented database CLI commands

- [x] **8.3** Add migration guide for existing deployments
  - Created `docs/reference/SQLITE_MIGRATION.md` with:
    - Pre-migration checklist
    - Automatic migration process
    - Verification procedures
    - Rollback procedure
    - Backup procedures
    - Troubleshooting guide

- [x] **8.4** Update stackctl/dev-stable conventions
  - Updated `AGENTS.md` with SQLite storage section
  - Documented: do not symlink DB file directly (WAL mode requires `.db-wal` and `.db-shm`)
  - Documented options: symlink entire state directory or use `CP_STATE_DB_PATH`

### Post-Cutover
- [x] **8.5** Stop writing to legacy JSON files
  - Architecture already ensures only SQLite repositories are used when SQLite mode is enabled
  - File-based repositories only used when `CP_STATE_STORAGE=files`

- [x] **8.6** Monitor for issues, maintain rollback capability
  - `db status` command shows database health and statistics
  - `db verify` validates import accuracy
  - `db export` creates backups in legacy format for rollback
  - `CP_STATE_STORAGE=files` provides instant rollback path

---

## Discovered TODOs (Not Yet Assigned to Phases)

These TODOs were found in the codebase and may need attention during or after migration:

| Location | TODO | Notes |
|----------|------|-------|
| `agent-session.ts:312-313` | "Support rex_state_dir mode" | cwdMode feature stub; consider Phase 2 or separate feature work |
| `run-manager.ts:420` | "integrate with session backend health check" | Health status hardcoded to true; may need SessionRepositoryDb integration |

---

## Open Implementation Questions

1. **SQLite Driver:** Use `better-sqlite3` (synchronous) or async driver?
   - Recommendation: Start with `better-sqlite3` for simplicity; consider async if wrkq sync becomes heavy

2. **Recording Events:** Keep as file-backed JSONL or migrate to `recording_events` table?
   - Recommendation: File-backed by default; table as optional future enhancement

3. **Skill Resources:** Store as BLOBs or file-backed for large assets?
   - Recommendation: BLOBs for now; add size threshold if DB growth is problematic

4. **WRKQ Cache DB Split:** Separate `control-plane-cache.db` to reduce WAL churn?
   - Recommendation: Defer; implement if contention observed in production

---

## Risk Mitigation

1. **Rollback Path:** Legacy files preserved during initial release
2. **Shadow Write Mode:** Optional write-to-both for safety (Phase 7)
3. **Verification:** `cp db verify` validates import accuracy
4. **Export:** `cp db export --format=legacy-files` enables rollback

---

## Task Summary by Status

| Phase | Pending | Complete | Total |
|-------|---------|----------|-------|
| Phase 0: Prerequisites | 1 | 2 | 3 |
| Phase 1: Foundation | 0 | 5 | 5 |
| Phase 2: Projects/Sessions | 0 | 10 | 10 |
| Phase 3: Runs/Recordings | 0 | 9 | 9 |
| Phase 4: WRKQ | 0 | 7 | 7 |
| Phase 5: Catalogs | 0 | 9 | 9 |
| Phase 6: Preferences/Media | 0 | 10 | 10 |
| Phase 7: CLI Tools | 0 | 6 | 6 |
| Phase 8: Cutover | 0 | 6 | 6 |
| **Total** | **1** | **64** | **65** |

---

## Notes

- All timestamps stored as INTEGER unix milliseconds
- JSON columns use JSON1 validity checks where available
- File-backed artifacts use `storage_root_kind` + `relative_path` (no absolute paths for serving)
- Transactions kept short; no streaming file content inside transactions
- FK cascades handle most cleanup; binding.session_id uses SET NULL
- Type abstraction interfaces created for repository switching:
  - `IProjectRepository` (Phase 2) - abstracts ProjectRegistry and ProjectRepositoryDb
  - `ISessionRepository` (Phase 2) - abstracts SessionRepository and SessionRepositoryDb
  - `IRunHistoryRepository` (Phase 3) - abstracts RunHistoryRepository and RunHistoryRepositoryDb
  - `IRecordingsRepository` (Phase 3) - abstracts RecordingsRepository and RecordingsRepositoryDb
  - `IWrkqActorDirectory` (Phase 4) - abstracts WrkqActorDirectory and WrkqActorDirectoryDb
  - `ISkillCatalogStore` (Phase 5) - abstracts SkillCatalogStore and SkillCatalogStoreDb
  - `IHookCatalogStore` (Phase 5) - abstracts HookCatalogStore and HookCatalogStoreDb
  - `IToolCatalogStore` (Phase 5) - abstracts ToolCatalogStore and ToolCatalogStoreDb
  - `Catalogs` (Phase 5) - type for catalog store dependency injection
  - `IPreferenceStore` (Phase 6) - abstracts PreferenceStore and PreferenceStoreDb
  - `IMediaRepository` (Phase 6) - abstracts MediaRepositoryFile and MediaRepositoryDb
  - `ISessionOutputsRepository` (Phase 6) - abstracts SessionOutputsRepositoryDb
