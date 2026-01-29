# WorkItem System Overview

<!--
UPDATE INSTRUCTIONS:
When asked to update this document, use the following prompt:

"Update docs/WORKITEM_OVERVIEW.md by exploring the current state of the WorkItem system:
1. Read the current document to understand structure
2. Explore packages/control-plane/src/work-items/ for coordinator, roles, lock-manager, event-hub
3. Check packages/control-plane/src/admin-router/work-items.ts for API endpoints
4. Review packages/control-plane/src/db/migrations/ for schema changes (016-018)
5. Search for WorkItem consumers: taskboard, agent-spaces, throne
6. Update dependency graph, role definitions, API surface, and schema as needed
7. Preserve the document structure and update instructions"
-->

## What is WorkItem?

**WorkItem** is a multi-agent coordination layer in control-plane that enables multiple specialized agents to collaborate on a single WRKQ task. It solves the limitation that WRKQ tasks have scalar fields (`cp_run_id`, `cp_session_id`) that can't represent multiple parallel agents working simultaneously.

### Key Capabilities
- **Role-based access control** - 5 specialized roles with distinct permissions
- **Lock coordination** - Prevents concurrent modification conflicts
- **State transition validation** - Enforces valid task workflow
- **Event streaming** - Real-time SSE for monitoring and coordination
- **Blackboard pattern** - Shared state between agents

---

## Dependency Graph

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                        WORKITEM ECOSYSTEM DEPENDENCY GRAPH                      │
└─────────────────────────────────────────────────────────────────────────────────┘

                              ┌──────────────────┐
                              │   WRKQ Task      │
                              │  (Source Data)   │
                              │  T-00123         │
                              └────────┬─────────┘
                                       │ cp_work_item_id
                                       ▼
                    ┌──────────────────────────────────────┐
                    │           CONTROL-PLANE              │
                    │                                      │
                    │  ┌────────────────────────────────┐  │
                    │  │         WorkItem               │  │
                    │  │  ┌──────────────────────────┐  │  │
                    │  │  │ WorkItemCoordinator      │  │  │
                    │  │  │  - Role validation       │  │  │
                    │  │  │  - Lock management       │  │  │
                    │  │  │  - State transitions     │  │  │
                    │  │  └──────────────────────────┘  │  │
                    │  │  ┌──────────────────────────┐  │  │
                    │  │  │ WorkItemLockManager      │  │  │
                    │  │  │  - wrkq_task_write       │  │  │
                    │  │  │  - repo_write/read       │  │  │
                    │  │  └──────────────────────────┘  │  │
                    │  │  ┌──────────────────────────┐  │  │
                    │  │  │ WorkItemEventHub (SSE)   │  │  │
                    │  │  │  - Real-time streaming   │  │  │
                    │  │  └──────────────────────────┘  │  │
                    │  └────────────────────────────────┘  │
                    └───────────────┬──────────────────────┘
                                    │
         ┌──────────────────────────┼──────────────────────────┐
         │                          │                          │
         ▼                          ▼                          ▼
┌─────────────────┐      ┌─────────────────┐      ┌─────────────────┐
│   taskboard     │      │  agent-spaces   │      │     throne      │
│   (webwrkq)     │      │                 │      │  (rex-bootstrap)│
│                 │      │                 │      │                 │
│ • Kanban UI     │      │ • CP_WORK_      │      │ • Documentation │
│ • Run status    │      │   ITEM_ID env   │      │ • API reference │
│ • SSE updates   │      │ • Event         │      │ • curl examples │
│                 │      │   correlation   │      │                 │
└─────────────────┘      └─────────────────┘      └─────────────────┘
```

---

## Role-Based Coordination

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                            ROLE-BASED COORDINATION                              │
├─────────────────────────────────────────────────────────────────────────────────┤
│                                                                                 │
│   ┌─────────────┐                                                               │
│   │ COORDINATOR │ ──────► Spawns other roles, comment_only                      │
│   │  (sonnet)   │         No locks required                                     │
│   └──────┬──────┘                                                               │
│          │                                                                      │
│          ├─────────────────────────────────────────────────────────┐            │
│          │                          │                              │            │
│          ▼                          ▼                              ▼            │
│   ┌─────────────┐           ┌─────────────┐               ┌─────────────┐       │
│   │   TRIAGER   │           │ IMPLEMENTER │               │  REVIEWER   │       │
│   │  (sonnet)   │           │   (opus)    │               │  (sonnet)   │       │
│   ├─────────────┤           ├─────────────┤               ├─────────────┤       │
│   │draft→open   │           │open→in_prog │               │comment_only │       │
│   │draft→cancel │           │in_prog→done │               │repo_read    │       │
│   │wrkq_write   │           │repo_write   │               │  (shared)   │       │
│   │ (exclusive) │           │ (exclusive) │               └─────────────┘       │
│   └─────────────┘           └─────────────┘                      │              │
│                                                                  │              │
│                                                           ┌──────┴──────┐       │
│                                                           │   TESTER    │       │
│                                                           │  (sonnet)   │       │
│                                                           ├─────────────┤       │
│                                                           │comment_only │       │
│                                                           │repo_read    │       │
│                                                           │  (shared)   │       │
│                                                           └─────────────┘       │
│                                                                                 │
└─────────────────────────────────────────────────────────────────────────────────┘
```

### Role Definitions

| Role | Model | Lock Requirement | WRKQ Mutations | Allowed State Transitions |
|------|-------|------------------|----------------|---------------------------|
| **coordinator** | sonnet | none | comment_only | none |
| **triager** | sonnet | wrkq_task_write (exclusive) | state_transitions | draft→open, draft→cancelled |
| **implementer** | opus | repo_write (exclusive) | state_transitions | open→in_progress, in_progress→completed, open/in_progress→blocked |
| **reviewer** | sonnet | repo_read (shared) | comment_only | none |
| **tester** | sonnet | repo_read (shared) | comment_only | none |

### WRKQ Mutation Levels

- **none** - Cannot make any changes
- **comment_only** - Can only add comments (coordinator, reviewer, tester)
- **labels** - Can modify comments, labels, meta
- **state_transitions** - Can modify state within allowed transitions (triager, implementer)
- **full** - Can modify all fields (not used by default roles)

---

## Data Flow

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                              DATA FLOW                                          │
├─────────────────────────────────────────────────────────────────────────────────┤
│                                                                                 │
│   WRKQ Task                 WorkItem                        Consumer            │
│   ─────────                 ────────                        ────────            │
│                                                                                 │
│   ┌───────────┐   creates   ┌───────────┐   HTTP API    ┌───────────┐          │
│   │ T-00123   │────────────►│ WorkItem  │──────────────►│ taskboard │          │
│   │           │             │ wi-xxx    │               │ (React)   │          │
│   │ state:    │   updates   │           │               └───────────┘          │
│   │  open     │◄────────────│ Roles:    │                                      │
│   │           │             │  triager  │   Env vars    ┌───────────┐          │
│   │ cp_work_  │             │  impl     │──────────────►│ agent-    │          │
│   │ item_id   │────────────►│  review   │CP_WORK_ITEM_ID│ spaces    │          │
│   └───────────┘   binding   │  tester   │               └───────────┘          │
│                             │           │                                      │
│                             │ Locks:    │   SSE stream  ┌───────────┐          │
│                             │  active   │──────────────►│ monitors  │          │
│                             │           │               └───────────┘          │
│                             │ Events:   │                                      │
│                             │  log      │                                      │
│                             └───────────┘                                      │
│                                                                                 │
└─────────────────────────────────────────────────────────────────────────────────┘
```

---

## Database Schema

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                        WORKITEM DATABASE SCHEMA                                 │
│                        (Migrations 016-018)                                     │
├─────────────────────────────────────────────────────────────────────────────────┤
│                                                                                 │
│   work_items                        work_item_roles                             │
│   ──────────                        ───────────────                             │
│   work_item_id (PK)         ┌──────►work_item_id (FK)                          │
│   project_id (FK)           │       role_name                                   │
│   source_kind = 'wrkq'      │       enabled                                     │
│   source_ref_json ──────────┤       max_parallel                                │
│   task_state_cache          │       role_overrides_json                         │
│   task_etag_cache           │                                                   │
│   policy_json               │       work_item_locks                             │
│   blackboard_json           │       ────────────────                            │
│   coordinator_run_id        ├──────►work_item_id (FK)                          │
│   created_at                │       lock_id (PK)                                │
│   updated_at                │       resource (wrkq_task_write|repo_write|...)   │
│   last_activity_at          │       mode (exclusive|shared)                     │
│   archived_at               │       holder_run_id                               │
│                             │       expires_at                                  │
│                             │                                                   │
│                             │       work_item_events                            │
│                             │       ─────────────────                           │
│                             └──────►work_item_id (FK)                          │
│                                     event_id (PK)                               │
│                                     run_id                                      │
│                                     type                                        │
│                                     payload_json                                │
│                                     created_at                                  │
│                                                                                 │
│   Extended Tables (runs, sessions)                                              │
│   ────────────────────────────────                                              │
│   runs.work_item_id (FK)    - Links run to WorkItem                            │
│   runs.role_name            - Role that started the run                        │
│   runs.kind                 - Run kind (triage, implement, etc.)               │
│   sessions.work_item_id (FK)- Links session to WorkItem                        │
│   sessions.role_name        - Role the session is bound to                     │
│                                                                                 │
└─────────────────────────────────────────────────────────────────────────────────┘
```

### Key Tables

| Table | Purpose | Key Fields |
|-------|---------|------------|
| `work_items` | Coordination hub | workItemId, sourceRef, blackboard, policy |
| `work_item_roles` | Role bindings per WorkItem | roleName, enabled, maxParallel |
| `work_item_locks` | Resource locking | resource, mode, holderRunId, expiresAt |
| `work_item_events` | Append-only event log | type, payload, runId |

---

## Dependency Matrix

| Project | Role | Integration Method | Key Components |
|---------|------|-------------------|----------------|
| **control-plane** | Provider | Core implementation | WorkItemCoordinator, LockManager, EventHub |
| **taskboard** | Consumer | HTTP API + SSE | Kanban UI, WorkItemsView, RunCard |
| **agent-spaces** | Consumer | Environment vars | CP context (CP_WORK_ITEM_ID, CP_RUN_ID) |
| **throne** | Documentation | Reference docs | cp-api skill, AGENTS.md |

---

## API Reference

### Work Item CRUD

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/admin/work-items/by-wrkq` | Create WorkItem from WRKQ task (idempotent) |
| GET | `/admin/work-items` | List work items with filters |
| GET | `/admin/work-items/:id` | Get work item with roles and derived status |
| PATCH | `/admin/work-items/:id` | Update blackboard, policy, or archive |

### Task Mutations

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/admin/work-items/:id/apply` | Apply WRKQ task patch with role validation |

### Runs

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/admin/work-items/:id/runs` | Start run with role and kind |
| GET | `/admin/work-items/:id/runs` | List runs for work item |

### Sessions

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/admin/work-items/:id/sessions` | Create session bound to role |
| GET | `/admin/work-items/:id/sessions` | List sessions |
| GET | `/admin/work-items/:id/sessions/by-role/:role` | Get sessions for role |
| POST | `/admin/work-items/:id/sessions/:sessionId/bind` | Bind existing session |

### Locks

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/admin/work-items/:id/locks` | Acquire lock |
| GET | `/admin/work-items/:id/locks` | List active locks |
| POST | `/admin/work-items/:id/locks/:lockId/renew` | Extend lock TTL |
| POST | `/admin/work-items/:id/locks/:lockId/release` | Release lock |

### Events

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/admin/work-items/:id/events` | Append event |
| GET | `/admin/work-items/:id/events` | List events (JSON) |
| GET | `/admin/work-items/:id/events?stream=true` | Stream events (SSE) |

### Roles

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | `/admin/work-items/:id/roles` | List role bindings |

---

## Key Concepts

### 1. WorkItem vs WRKQ Task

- **WRKQ Task**: The underlying task record (T-00123) with scalar fields
- **WorkItem**: Coordination hub that enables multiple agents to work on one task
- **Binding**: `cp_work_item_id` on WRKQ task links to WorkItem

### 2. Blackboard Pattern

The `blackboard` JSON field serves as shared memory between agents:
- Coordinator writes implementation plan
- Implementer reads plan and executes
- Cross-run context persistence
- Updated via `PATCH /admin/work-items/:id`

### 3. Lock Coordination

Prevents concurrent modification conflicts:
- **exclusive**: Only one holder (implementer writing code)
- **shared**: Multiple holders allowed (reviewers reading)
- TTL-based expiration (default 5 minutes)
- Automatic cleanup on access

### 4. Event Streaming

SSE endpoint for real-time monitoring:
- System events: `work_item_created`, `run_started`, `task_patch_applied`
- Custom events for agent coordination
- Keepalive every 30 seconds

### 5. Derived Status

WorkItem status is computed, not stored:
```typescript
{
  phase: {
    primary: 'implement',      // Most important active run
    secondary: ['review'],     // Other active runs
    activeKinds: ['implement', 'review']
  },
  alerts: {
    needsAttention: false,     // Run awaiting permission
    stalled: false,            // No heartbeat >5 minutes
    lockConflict: false        // Conflicting locks
  }
}
```

---

## Example Workflow

```bash
# 1. Create WorkItem from WRKQ task
curl -X POST 'http://127.0.0.1:18420/admin/work-items/by-wrkq' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{
    "projectId": "control-plane",
    "sourceRef": {"dbPath": "/path/wrkq.db", "taskUuid": "uuid-123"},
    "allowedRoles": ["coordinator", "triager", "implementer", "reviewer"]
  }'

# 2. Start triager run to shape the task
curl -X POST 'http://127.0.0.1:18420/admin/work-items/<workItemId>/runs' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{
    "roleName": "triager",
    "kind": "triage",
    "prompt": "Analyze and shape this task",
    "session": {"policy": "new", "model": "sonnet", "aspTargetName": "triager"}
  }'

# 3. Apply state transition (draft → open)
curl -X POST 'http://127.0.0.1:18420/admin/work-items/<workItemId>/apply' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{
    "roleName": "triager",
    "runId": "<runId>",
    "actorSlug": "triager-agent",
    "patch": {"state": "open", "comment": "Task is ready for implementation"}
  }'

# 4. Start implementer run
curl -X POST 'http://127.0.0.1:18420/admin/work-items/<workItemId>/runs' \
  -H 'x-cp-token: dev' -H 'Content-Type: application/json' \
  -d '{
    "roleName": "implementer",
    "kind": "implement",
    "prompt": "Implement the feature",
    "session": {"policy": "new", "model": "opus", "aspTargetName": "implementer"}
  }'

# 5. Monitor events
curl -N 'http://127.0.0.1:18420/admin/work-items/<workItemId>/events?stream=true' \
  -H 'x-cp-token: dev'
```

---

## Source Files

### Core Implementation
- `packages/control-plane/src/work-items/coordinator.ts` - Main orchestrator
- `packages/control-plane/src/work-items/roles.ts` - Role definitions
- `packages/control-plane/src/work-items/lock-manager.ts` - Lock coordination
- `packages/control-plane/src/work-items/event-hub.ts` - Event streaming
- `packages/control-plane/src/work-items/status.ts` - Status derivation

### API Layer
- `packages/control-plane/src/admin-router/work-items.ts` - HTTP endpoints

### Database
- `packages/control-plane/src/db/migrations/016-work-items.sql` - Core schema
- `packages/control-plane/src/db/migrations/017-runs-work-item.sql` - Run extensions
- `packages/control-plane/src/db/migrations/018-sessions-work-item.sql` - Session extensions
- `packages/control-plane/src/db/repositories/work-item-*.ts` - Repository implementations

### Schemas
- `packages/shared/src/schemas/admin.ts` - WorkItem Zod schemas

### Tests
- `packages/control-plane/src/tests/work-item-coordinator.test.ts` - Unit tests

### Documentation
- `docs/ARCH-WORKITEM.md` - Architecture design
- `docs/work-item-smoke-test-runbook.md` - Manual test runbook

---

## Related Documentation

- [ARCH-WORKITEM.md](./ARCH-WORKITEM.md) - Original architecture design
- [work-item-smoke-test-runbook.md](./work-item-smoke-test-runbook.md) - Testing procedures
- WRKQ integration via `cp_work_item_id` field on tasks
