# WorkItem Coordination Model

WorkItem is a **coordination hub** that enables multi-agent collaboration on WRKQ tasks. It bridges the WRKQ task management system with the control plane's run lifecycle.

**Related Documentation:**
- [ARCH-ARCHITECTURE.md](./ARCH-ARCHITECTURE.md) - System overview and C4 diagrams
- [ARCH-PROTOCOLS.md](./ARCH-PROTOCOLS.md) - Protocol specifications
- [ARCH-OPERATIONS.md](./ARCH-OPERATIONS.md) - State management and deployment

---

## Table of Contents

1. [Conceptual Architecture](#conceptual-architecture)
2. [Why WorkItem?](#why-workitem)
3. [Legacy Field Status](#legacy-field-status)
4. [Role System](#role-system)
5. [Lock Management](#lock-management)
6. [Extended Run Model](#extended-run-model)
7. [WorkItem Event Stream](#workitem-event-stream)
8. [API Endpoints](#api-endpoints)

---

## Conceptual Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        WORKITEM COORDINATION MODEL                           │
└─────────────────────────────────────────────────────────────────────────────┘

                              ┌─────────────────┐
                              │   WRKQ Task     │
                              │   (Node-at-rest)│
                              │                 │
                              │  Canonical      │
                              │  workflow state │
                              └────────┬────────┘
                                       │ cp_work_item_id
                                       ▼
                         ┌─────────────────────────────┐
                         │        WORK ITEM            │
                         │   (Coordination Hub)        │
                         │                             │
                         │  ┌─────────────────────┐   │
                         │  │     Blackboard      │   │
                         │  │  (Shared context)   │   │
                         │  └─────────────────────┘   │
                         │                             │
                         │  ┌─────────────────────┐   │
                         │  │   Role Bindings     │   │
                         │  │  (Allowed roles)    │   │
                         │  └─────────────────────┘   │
                         │                             │
                         │  ┌─────────────────────┐   │
                         │  │      Locks          │   │
                         │  │  (Concurrency)      │   │
                         │  └─────────────────────┘   │
                         └─────────────┬───────────────┘
                                       │
              ┌────────────────────────┼────────────────────────┐
              │                        │                        │
              ▼                        ▼                        ▼
      ┌──────────────┐        ┌──────────────┐        ┌──────────────┐
      │    Run 1     │        │    Run 2     │        │    Run N     │
      │  (Triager)   │        │(Implementer) │        │  (Reviewer)  │
      │              │        │              │        │              │
      │  kind:triage │        │ kind:impl    │        │ kind:review  │
      └──────────────┘        └──────────────┘        └──────────────┘
```

---

## Why WorkItem?

The WRKQ system uses scalar fields (`cp_run_id`, `cp_session_id`, `run_status`) to track which run is working on a task. This model breaks with parallel execution:

- **Single run**: Scalar `cp_run_id` = OK
- **Multiple parallel runs**: Scalar `cp_run_id` cannot represent reality

WorkItem solves this by:
1. Being a **stable pointer** (`cp_work_item_id`) on the WRKQ task that doesn't change
2. Supporting **multiple runs** per WorkItem with role-based coordination
3. Providing **locks** for concurrency control over shared resources
4. Offering a **blackboard** for runs to share context

---

## Legacy Field Status

The following WRKQ task fields are **deprecated as canonical sources**:

| Field | Status | Notes |
|-------|--------|-------|
| `cp_run_id` | Legacy | Last-run pointer for UI compatibility only |
| `cp_session_id` | Legacy | Last-session pointer for UI compatibility only |
| `run_status` | Legacy | Derived from run state, not authoritative |
| `cp_work_item_id` | **Current** | Stable pointer to WorkItem coordination hub |

---

## Role System

WorkItem uses a role-based coordination model:

```typescript
type WorkItemRoleName = string;  // 'coordinator' | 'triager' | 'implementer' | 'reviewer' | 'tester'
type RunKind = string;           // 'coord' | 'triage' | 'investigate' | 'implement' | 'fix' | 'refactor' | 'review' | 'test'

interface RoleDefinition {
  roleName: WorkItemRoleName;
  description?: string;
  allowedRunKinds: RunKind[];              // What run kinds this role can perform
  lockRequirements?: WorkItemLockRequest[]; // Locks needed for this role
  capabilities?: {
    repoAccess?: 'none' | 'read' | 'write';
    wrkqMutations?: 'none' | 'comment_only' | 'labels' | 'state_transitions' | 'full';
    canSpawnRoles?: boolean;
  };
  allowedWrkqTransitions?: Array<{ from: TaskState; to: TaskState }>;
  maxParallelPerWorkItem?: number;          // Max concurrent runs for this role
}
```

**Role → Kind mapping** (MVP hard-coded in `packages/control-plane/src/work-items/roles.ts`):

| Role | Allowed Kinds | Required Locks |
|------|---------------|----------------|
| coordinator | coord | (none) |
| triager | triage, investigate | wrkq_task_write (exclusive) |
| implementer | implement, fix, refactor | repo_write (exclusive) |
| reviewer | review | repo_read (shared) |
| tester | test | repo_read (shared) |

Note: The `integration` lock resource is defined but not currently used by any role.

---

## Lock Management

Locks prevent conflicting access to shared resources:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                            LOCK RESOURCES                                    │
└─────────────────────────────────────────────────────────────────────────────┘

    Resource          Mode      Purpose
    ─────────────────────────────────────────────────────────────────────
    wrkq_task_write   Exclusive  Modify WRKQ task state/meta
    repo_write        Exclusive  Write to repository (git changes)
    repo_read         Shared     Read repository (multiple readers OK)
    integration       Exclusive  Run integration tests (one at a time)
```

**Lock compatibility matrix:**

| | Shared | Exclusive |
|---|---|---|
| **Shared** | ✓ Compatible | ✗ Conflict |
| **Exclusive** | ✗ Conflict | ✗ Conflict |

---

## Extended Run Model

Runs attached to WorkItems include additional fields:

```typescript
interface WorkItemRun extends Run {
  workItemId: string;               // FK to WorkItem
  kind: RunKind;                    // What type of work
  roleName: WorkItemRoleName;       // Which role is performing
  parentRunId?: string;             // For hierarchical runs (coordinator → worker)
  workspaceId?: string;             // Which workspace/worktree
  lastHeartbeatAt?: number;         // For stalled run detection
}
```

---

## WorkItem Event Stream

WorkItems emit events for coordination:

```typescript
type WorkItemEvent =
  | { type: 'run_started'; runId: string; kind: RunKind }
  | { type: 'run_completed'; runId: string; result: 'success' | 'failure' }
  | { type: 'lock_acquired'; lockId: string; resource: string }
  | { type: 'lock_released'; lockId: string }
  | { type: 'blackboard_updated'; patch: object }
  | { type: 'note'; payload: object };
```

Events are streamed via SSE at `GET /admin/work-items/:id/events?stream=true`.

---

## API Endpoints

All WorkItem endpoints are under the `/admin` prefix and require `x-cp-token` authentication.

| Method | Path | Description |
|--------|------|-------------|
| POST | `/admin/work-items/by-wrkq` | Create/get WorkItem for WRKQ task |
| GET | `/admin/work-items` | List WorkItems |
| GET | `/admin/work-items/:workItemId` | Get WorkItem with derived status |
| PATCH | `/admin/work-items/:workItemId` | Update blackboard/archive |
| POST | `/admin/work-items/:workItemId/apply` | Apply WRKQ task patches |
| POST | `/admin/work-items/:workItemId/runs` | Start a run with role validation |
| GET | `/admin/work-items/:workItemId/runs` | List runs for WorkItem |
| GET | `/admin/work-items/:workItemId/roles` | List role bindings |
| POST | `/admin/work-items/:workItemId/locks` | Acquire lock |
| GET | `/admin/work-items/:workItemId/locks` | List active locks |
| POST | `/admin/work-items/:workItemId/locks/:lockId/renew` | Renew lock TTL |
| POST | `/admin/work-items/:workItemId/locks/:lockId/release` | Release lock |
| GET | `/admin/work-items/:workItemId/events` | List/stream events (SSE) |
| POST | `/admin/work-items/:workItemId/events` | Append event |

---

*See [ARCH-ARCHITECTURE.md](./ARCH-ARCHITECTURE.md) for system overview and how WorkItem fits into the broader architecture.*
