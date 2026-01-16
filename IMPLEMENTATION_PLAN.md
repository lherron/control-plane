# Implementation Plan

## Completed (control-plane)

- [x] WorkItem coordination model
	- [x] Database schema: work_items, work_item_roles, work_item_locks, work_item_events tables (migration 016)
	- [x] Extended runs table with work_item_id, kind, role_name, parent_run_id (migration 017)
	- [x] WorkItemCoordinator service
	- [x] LockManager for resource coordination
	- [x] Admin API routes for work-items CRUD, runs, roles, locks, events
	- [x] Integration with triage flows (cp_work_item_id set on WRKQ tasks)
	- [x] POST /work-items/:workItemId/apply endpoint for WRKQ task patches with role/lock validation
	- [x] 25 work-items integration tests passing

## Completed (external repos)

** ../../agents/wrkq **
- [x] WRKQ integration updates (wrkq repo: ~/projects/wrkq)
	- [x] Add optional cp_work_item_id column + CLI support (--cp-work-item-id flag) and v_task_paths updates
	- [x] Migration 000011: cp_work_item_id column with index, v_task_paths view updated
	- [x] domain/types.go: CPWorkItemID field in Task struct
	- [x] cli/set.go: --cp-work-item-id flag
	- [x] cli/ls.go, cli/cat.go: Include cp_work_item_id in output
	- [x] store/tasks.go: Include in GetByUUID query
	- [x] webhooks/webhooks.go: Include in webhook payload

** ../../agents/spaces **
- [x] Agent-spaces runtime contract for multi-agent runs (../../agents/spaces)
	- [x] Created packages/execution/src/events/ module with cp-context.ts and events.ts
	- [x] Added CpContext type to spaces-config harness types (HarnessRunOptions.cpContext, artifactDir, emitEvents)
	- [x] Emit structured JSONL run events (job_started, job_completed with cpContext)
	- [x] Accept CP context env vars (CP_WORK_ITEM_ID, CP_RUN_ID, CP_ROLE, CP_KIND, CP_TRACE_ID) and include in emitted events
	- [x] Pass CP context through to harness adapters and child process environment
	- [x] Provide deterministic per-run artifact directories based on CP_RUN_ID

## Notes

- `bun run test` integration suite fails in this environment with `listen EPERM` on `127.0.0.1` for server-based tests.
- `bun test` unit tests fail with `better-sqlite3` ABI mismatch errors; use `node --test dist/tests/*.test.js` after building to run tests correctly.
- `npm rebuild better-sqlite3` may help with native module issues.
- The `work-items.test.js` integration tests now properly initialize a WRKQ database using `wrkqadm` commands (similar to `wrkq-facade.test.js`).
- The `archivedAt` field in `UpdateWorkItemSchema` expects a Unix timestamp number, not an ISO date string.

## Post-MVP (deferred)

- [ ] Parallel writer workspaces
	- [ ] Add per-run git worktrees + integration lock (merge/apply patch gate)
	- [ ] Record workspace baseline commit + patch artifacts for merge flows

- [ ] External role definitions
	- [ ] Add role catalog file in agent-spaces (asp-roles.toml or roles section in asp-targets.toml)
	- [ ] Load role definitions into control-plane at startup (override hard-coded defaults)

- [ ] Admin UI updates
	- [ ] Extend ObjectGraph/WorkItem views to show WorkItem -> Run -> WRKQ task links and active roles/locks
