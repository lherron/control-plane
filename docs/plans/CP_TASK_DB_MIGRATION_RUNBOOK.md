# CP Canonical Task DB Migration Runbook

**Status:** Draft (ready once wrkqadm migration tooling lands)
**Owner:** control-plane
**Last Updated:** 2025-12-31

## Objective

Migrate existing per-project wrkq SQLite databases into a single canonical DB used by the control plane (CP), without manual rebuild or data loss. The canonical DB is the system of record for tasks; wrkq remains an offline client.

## Scope

- Projects registered in CP with `wrkqEnabled: true`.
- wrkq schema data: containers, tasks, comments, relations, actors, event log.
- **Attachments are out of scope** for this migration (assumed minimal/unused).
- Migration is **one-time**, with a small maintenance window for final cutover.

## Dependencies

- **wrkqadm merge** (landed in wrkq).
  - Command: `wrkqadm merge --source <src.db> --dest <dest.db> --project <selector> [--path-prefix <prefix>] [--report <path>]`
  - Supports path prefixing under `<projectId>/...` and conflict reporting.
- CP build includes `CP_WRKQ_DB_PATH` canonical DB support.

## Assumptions

- wrkq/wrkqadm available in `PATH`.
- A maintenance window is acceptable for final cutover.
- Attachment migration is intentionally skipped. Use empty attachment dirs to avoid copy warnings.

## Preflight Checklist

- Confirm CP version includes canonical DB support.
- Confirm wrkqadm migration tool is installed and tested in staging.
- Inventory existing projects and their `wrkqDbPath`.
- Validate current DBs are consistent (`wrkqadm doctor`).
- Establish a read-only freeze window for final cutover.
 - Run `scripts/inspect-wrkq-inventory.py` to list top-level roots per DB.

## Artifacts & Paths

- Canonical DB path: `CP_WRKQ_DB_PATH`
- Migration reports: `/var/tmp/rex-migration/reports/` (or equivalent)
- Backups: `/var/tmp/rex-migration/backups/` (DBs only; attachments excluded)

## Migration Strategy (High Level)

1. **Build canonical DB** (new, empty).
2. **Import each project** from its current DB into canonical DB.
3. **Validate** counts and samples.
4. **Freeze writes**, re-run imports (delta or full), validate again.
5. **Cutover CP** to canonical DB.
6. **Monitor**, keep rollback option.

## Step-by-Step Runbook

### 1) Inventory & Backups

1. Export CP project registry (list `projectId`, `rootDir`, `wrkqDbPath`).
2. Back up each per-project DB:
   - `cp <db> <backup_dir>/<projectId>.db`
3. Create canonical DB:
   - `wrkqadm init --db <canonical.db>`
4. Create an empty attachments dir to skip attachment copying:
   - `mkdir -p <empty_attach_dir>`

### 2) Production Pre-Cutover (Warm Run)

1. Run a full import into canonical DB (write enabled):
   - `wrkqadm merge --source <project.db> --dest <canonical.db> --project <selector> --path-prefix <projectId> --report <report.json> --source-attach-dir <empty_attach_dir> --dest-attach-dir <empty_attach_dir>`
2. Validate:
   - Task counts per project
   - Container tree integrity
   - Sample tasks/comments/relations

### 3) Freeze Window (Final Delta)

1. Disable task writes in CP (maintenance mode):
   - Option A: disable write routes at gateway/CP.
   - Option B: block writes at LB or set `CP_WRKQ_WRITE_DISABLED=true` (if implemented).
2. Re-run imports for each project into the same canonical DB:
   - `wrkqadm merge --source <project.db> --dest <canonical.db> --project <selector> --path-prefix <projectId> --report <report.json> --source-attach-dir <empty_attach_dir> --dest-attach-dir <empty_attach_dir>`
3. Repeat validations.

### 4) Cutover

1. Update CP to use canonical DB:
   - Set `CP_WRKQ_DB_PATH=<canonical.db>`.
2. Restart CP.
3. Run smoke checks:
   - `/admin/tasks/projects`
   - `/admin/tasks/:projectId/containers/tree`
   - `/admin/tasks/:projectId/tasks`
   - `/admin/tasks/tasks`
   - `/admin/tasks/sync/export` and `/admin/tasks/sync/import` (optional)

### 5) Post-Cutover Monitoring

- Track error rates, 409 conflicts, and wrkq CLI errors.
- Confirm web UI loads and cross-project views work.
- Keep per-project DBs read-only for rollback.

## Validation Checklist

Per project:
- Container count matches (± expected renamed conflicts).
- Task count matches (open/archived/deleted breakdown).
- Sample tasks (10–20) match title, description, labels, comments.
- Relations preserved (spot-check in/out links).
- Attachments are not validated (out of scope).

Cross-project:
- `/admin/tasks/tasks` lists tasks across all projects.
- Cross-project move/copy works.

## Rollback Plan

If issues occur:
1. Stop CP.
2. Unset `CP_WRKQ_DB_PATH` or revert to per-project DB config.
3. Restart CP and verify project task lists.
4. Investigate and re-run migration after fixes.

## Contingency (No Migration Tool Available)

**Not recommended** for production, but possible:
- Export bundles from each project DB.
- Apply bundles to canonical DB using `wrkqadm bundle apply`.
- Requires manual path prefixing or a temporary script.

## Open Items / Follow-ups

- Confirm final wrkqadm command name + flags.
- Decide on maintenance mode mechanism for CP writes.
- Define acceptance criteria if attachments ever need migration.

## Notes: Attachment Handling

- Attachment files and metadata are **not migrated** in this runbook.
- If attachment migration becomes necessary later, plan a separate, explicit copy step and re-index in wrkq.

## Current Production Inventory (This Machine)

Source: `~/.control-plane/state/projects.json` on this machine.

- `rex-rearch` → `/Users/lherron/projects/rex-rearch/.wrkq/wrkq.db`
- `evaiskills` → `/Users/lherron/projects/evaiskills/.wrkq/wrkq.db`
- `rex-rearch-playback` → `/Users/lherron/projects/rex-rearch/.wrkq/wrkq.db`
- `dnd-friends` → `/Users/lherron/projects/dnd-friends/.wrkq/wrkq.db`
- `tweet-maker` → `/Users/lherron/projects/tweet-maker/.wrkq/wrkq.db`
- `coding-rex-rearch` → `/Users/lherron/projects/rex-rearch/.wrkq/wrkq.db`
- `coding-claude-code-plugins` → `/Users/lherron/projects/claude-code-plugins/.wrkq/wrkq.db`
- `webwrkq` → `/Users/lherron/projects/webwrkq/.wrkq/wrkq.db`
- `wrkq` → `/Users/lherron/projects/wrkq/.wrkq/wrkq.db`
- `rex` → `/Users/lherron/projects/rex/.wrkq/wrkq.db`
- `agent-spaces` → `/Users/lherron/projects/agent-spaces/.wrkq/wrkq.db`

No canonical DB is present under `~/.control-plane/state/` currently; we will create a new canonical DB for migration.

### Root Container Summary (This Machine)

Use `scripts/inspect-wrkq-inventory.py` to confirm these before running merge:

- `/Users/lherron/projects/rex-rearch/.wrkq/wrkq.db`: roots `(none)` (likely empty)
- `/Users/lherron/projects/evaiskills/.wrkq/wrkq.db`: roots `(none)` (likely empty)
- `/Users/lherron/projects/dnd-friends/.wrkq/wrkq.db`: roots `inbox`
- `/Users/lherron/projects/tweet-maker/.wrkq/wrkq.db`: roots `(none)` (likely empty)
- `/Users/lherron/projects/claude-code-plugins/.wrkq/wrkq.db`: roots `(none)` (likely empty)
- `/Users/lherron/projects/webwrkq/.wrkq/wrkq.db`: roots `inbox`, `webwrkq`
- `/Users/lherron/projects/wrkq/.wrkq/wrkq.db`: roots `inbox`, `patch-mode`
- `/Users/lherron/projects/rex/.wrkq/wrkq.db`: roots `agent-spaces`, `inbox`, `rex`, `spaces-ui`, `wrkq`
- `/Users/lherron/projects/agent-spaces/.wrkq/wrkq.db`: roots `inbox`

### Mapping Guidance

- If a DB has a single root container (e.g., `inbox`), use `--project inbox` and `--path-prefix <projectId>/inbox` to preserve inbox structure.
- If a DB has multiple root containers, pick the root that corresponds to the CP project’s task tree.
  - Example: for CP project `rex`, prefer `--project rex`.
  - If multiple roots belong to the same CP project, prefer distinct subpaths (e.g., `<projectId>/<root>`) to avoid root slug collisions.
- For empty DBs (no roots), skip migration.

### Machine-Specific Merge Commands (Current Plan)

Use an empty attachments directory to skip attachment copying:

```bash
mkdir -p /var/tmp/rex-migration/empty-attach
```

Then run merges (optionally add `--report <path>` for validation):

```bash
# agent-spaces project
wrkqadm merge --source /Users/lherron/projects/agent-spaces/.wrkq/wrkq.db \
  --dest <canonical.db> --project inbox --path-prefix agent-spaces/inbox \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

# dnd-friends project
wrkqadm merge --source /Users/lherron/projects/dnd-friends/.wrkq/wrkq.db \
  --dest <canonical.db> --project inbox --path-prefix dnd-friends/inbox \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

# webwrkq project (merge both roots into inbox)
wrkqadm merge --source /Users/lherron/projects/webwrkq/.wrkq/wrkq.db \
  --dest <canonical.db> --project inbox --path-prefix webwrkq/inbox \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

wrkqadm merge --source /Users/lherron/projects/webwrkq/.wrkq/wrkq.db \
  --dest <canonical.db> --project webwrkq --path-prefix webwrkq/inbox/webwrkq \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

# wrkq project (ignore patch-mode)
wrkqadm merge --source /Users/lherron/projects/wrkq/.wrkq/wrkq.db \
  --dest <canonical.db> --project inbox --path-prefix wrkq/inbox \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

# rex project (inbox -> rex/inbox, rex root -> rex)
wrkqadm merge --source /Users/lherron/projects/rex/.wrkq/wrkq.db \
  --dest <canonical.db> --project inbox --path-prefix rex/inbox \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

wrkqadm merge --source /Users/lherron/projects/rex/.wrkq/wrkq.db \
  --dest <canonical.db> --project rex --path-prefix rex \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

# rex subtrees -> agent-spaces project
wrkqadm merge --source /Users/lherron/projects/rex/.wrkq/wrkq.db \
  --dest <canonical.db> --project agent-spaces --path-prefix agent-spaces/agent-spaces \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

wrkqadm merge --source /Users/lherron/projects/rex/.wrkq/wrkq.db \
  --dest <canonical.db> --project spaces-ui --path-prefix agent-spaces/spaces-ui \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent

# rex/wrkq subtree -> wrkq project
wrkqadm merge --source /Users/lherron/projects/rex/.wrkq/wrkq.db \
  --dest <canonical.db> --project wrkq --path-prefix wrkq/wrkq \
  --source-attach-dir /var/tmp/rex-migration/empty-attach \
  --dest-attach-dir /var/tmp/rex-migration/empty-attach --as codex-agent
```
