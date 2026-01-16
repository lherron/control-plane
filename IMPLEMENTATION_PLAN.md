# Implementation Plan

- [x] WorkItem schema + shared types (control-plane DB + shared)
	- [x] Add migrations for work_items, work_item_roles, work_item_locks, work_item_events, run_outputs; extend runs with work_item_id/kind/role_name/agent_id/parent_run_id/workspace_id/required_locks_json/last_heartbeat_at
	- [x] Add repository interfaces + SQLite repositories for work-items, locks, events, run-outputs; wire into packages/control-plane/src/db/index.ts
	- [x] Extend @lherron/shared types + zod schemas for WorkItem, RoleDefinition, WorkItemRoleBinding, Lock, Run extensions, RunOutput, and admin API payloads

- [x] WorkItem coordinator + lock manager (shared workspace MVP)
	- [x] Implement hard-coded role catalog (coordinator/triager/implementer/reviewer/tester) with allowed run kinds, lock requirements, allowed WRKQ transitions, and concurrency limits
	- [x] Implement WorkItem creation/binding from WRKQ task (policy_json + work_item_roles + blackboard snapshot)
	- [x] Implement lock acquire/renew/release with shared/exclusive compatibility, TTL expiry, and write-queue integration for WRKQ patches
	- [x] Implement WorkItemCoordinator run start (assign workspace_id, record run metadata, emit events, enforce role/kind rules)
	- [x] Implement apply-task patch path enforcing role transition rules + WRKQ etag

- [x] WorkItem/run APIs + event streaming
	- [x] Add admin routes for work-items (create/by-wrkq, list/get) and work-item runs (start/list)
	- [x] Add lock endpoints and work-item events append + SSE stream (WorkItemEventHub implemented)
	- [x] Add derived WorkItem phase/alerts (active kinds, stalled/needsAttention/lock_conflict) to API responses

- [x] Integrate runs with work items + outputs (COMPLETE)
	- [x] Extend RunManager/RunStore/RunHistoryRepository to persist work_item_id/kind/role_name/agent_id/parent_run_id/workspace_id/last_heartbeat_at and expose in summaries
	- [x] Wire RunOutputsRepository into control-plane index.ts and pass to RunManager/RunCompleter
	- [x] Plumb CP context (work_item_id/run_id/role/kind/trace) through session backends (SessionBackend.sendUserPrompt opts extended, RunStarter passes context)
	- [x] Add run_outputs indexing for transcripts in RunCompleter (registers transcript path on run completion)
	- [x] Wire WorkItem repositories + coordinator in index.ts and pass to admin router and wrkq router
	- [x] Update wrkq triage routes to create WorkItem + run via coordinator (triager/triage role); includes cp_work_item_id in task updates
	- [x] Update containers batch triage routes to use coordinator
	- [x] Update terminal launches and detached runs to pass work-item/run role metadata when applicable
	- [x] Add events.jsonl and diff output registration in RunCompleter when runs complete (via hook-provided paths or session events path)

- [ ] WRKQ integration updates (control-plane + wrkq)
	- [x] Update wrkq triage routes to create WorkItem + run via coordinator; treat cp_run_id/run_status as legacy pointers only (done in control-plane)
	- [x] Update wrkq containers batch triage routes to use coordinator
	- [x] Add cp_work_item_id to control-plane API schemas (triageWrkqResponseSchema, taskListItemSchema, taskDetailSchema, createTaskRequestSchema, updateTaskRequestSchema, WrkqFindEntry, WrkqCatTask, AsyncTriageTaskFields, updateTaskFieldsWithRetry)
	- [ ] (wrkq repo) Add optional cp_work_item_id column + CLI/display support (--cp-work-item-id flag) and v_task_paths updates

- [ ] Agent-spaces runtime contract for multi-agent runs (../../agents/spaces)
	- [ ] Emit structured JSONL run events (job_started/session_started/message/tool_call/tool_result/heartbeat/job_completed) in spaces-execution harness adapters
	- [ ] Accept CP context env vars (CP_WORK_ITEM_ID, CP_RUN_ID, CP_ROLE, CP_KIND, CP_TRACE_ID) and include in emitted events
	- [ ] Provide deterministic per-run artifact directories or output-path options for CP indexing

- [x] Tests + docs
	- [x] Add integration test template for work-item creation, role/transition enforcement, lock conflicts, and event streaming (tests/integration/work-items.test.js - requires full WRKQ database setup similar to wrkq-facade.test.js)
	- [x] Add unit tests for WorkItemCoordinator role/lock enforcement (packages/control-plane/src/tests/work-item-coordinator.test.ts)
	- [x] Update tests that assert WRKQ cp_run_id/run_status updates to reflect work-item model (No tests directly assert WRKQ cp_run_id/run_status updates; existing cp_run_id tests in hooks-bin.test.js and terminal-launch.test.js test run-hook linkage which remains valid for backward compatibility)
	- [x] Update docs/architecture diagrams and specs to add WorkItem + multi-run and mark cp_run_id/cp_session_id as legacy pointers (docs/ARCHITECTURE.md updated with WorkItem Coordination Model section, component diagrams, and extended Run type)

- [x] Agent-spaces reorg compatibility audit
	- [x] Confirm control-plane and runtime packages import spaces-config/spaces-execution (no legacy package imports found)
	- [x] Remove unused @lherron/agent-spaces dependency from packages/control-plane/package.json (the package provides the CLI but was NOT directly imported in TypeScript source; actual imports use spaces-config and spaces-execution from root package.json)

## Notes

- `bun run test` integration suite fails in this environment with `listen EPERM` on `127.0.0.1` for server-based tests.
- `bun test` unit tests fail with `better-sqlite3` ABI mismatch errors; use `node --test dist/tests/*.test.js` after building to run tests correctly.
- `npm rebuild better-sqlite3` may help with native module issues.

## Post-MVP (deferred)

- [ ] Parallel writer workspaces
	- [ ] Add per-run git worktrees + integration lock (merge/apply patch gate)
	- [ ] Record workspace baseline commit + patch artifacts for merge flows

- [ ] External role definitions
	- [ ] Add role catalog file in agent-spaces (asp-roles.toml or roles section in asp-targets.toml)
	- [ ] Load role definitions into control-plane at startup (override hard-coded defaults)

- [ ] Admin UI updates
	- [ ] Extend ObjectGraph/WorkItem views to show WorkItem -> Run -> WRKQ task links and active roles/locks
