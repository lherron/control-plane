# Cross-Project Task Move

**Status:** Draft
**Depends on:** wrkq `deleted` state, `--force-uuid`, and `restore` command

## Problem Statement

When moving tasks between wrkq projects via the control-plane, round-trips fail:

1. Task `inbox/my-task` exists in Project A (uuid: `abc-123`)
2. Move to Project B → creates new task in B, archives original in A
3. Move back to Project A → **409 Conflict** (slug `my-task` still held by archived task)

Additionally, each move creates a new UUID, losing task identity.

## Solution

Use the task's UUID as stable identity across all projects:

1. **Same UUID everywhere**: When moving, create destination task with `--force-uuid` using source UUID
2. **Soft delete source**: Mark source as `deleted` (not archived) so it can be restored
3. **Detect returning tasks**: Before creating, check if UUID exists in destination (deleted state)
4. **Restore instead of create**: If UUID exists, use `wrkq restore` with field updates

## Prerequisites (wrkq changes)

See `wrkq/docs/DELETED-STATE-AND-RESTORE.md`:
- `deleted` state (distinct from `archived`)
- `wrkq touch --force-uuid <uuid>`
- `wrkq restore <task>` with field update flags
- `wrkq cat <uuid>` finds task regardless of state

## Updated Move Flow

### Move A → B (first time):

```
1. Fetch source task with subtasks
   source = wrkqCli.cat(taskId, { includeSubtasks: true })

2. For each task (parent + subtasks):
   a. Create in destination with same UUID
      wrkqCli.touch(destPath, { forceUuid: source.uuid, ... })

   b. Copy comments with provenance metadata

3. Mark source tasks as deleted (cascade)
   wrkqCli.set(taskId, { state: 'deleted' })
```

### Move B → A (returning):

```
1. Fetch source task with subtasks
   source = wrkqCli.cat(taskId, { includeSubtasks: true })

2. Check if UUID exists in destination
   existing = wrkqCli.cat(source.uuid)  // finds deleted tasks

3. If existing:
   a. Restore with updates from source
      wrkqCli.restore(source.uuid, {
        title: source.title,
        description: source.description,
        ...
        comment: `Restored from project ${sourceProjectId}`
      })

   b. Merge comments (skip duplicates by source_comment_id in meta)

4. If not existing:
   a. Create with force-uuid (same as first-time move)

5. Mark source as deleted
   wrkqCli.set(taskId, { state: 'deleted' })
```

## API Changes

### `POST /admin/wrkq/tasks/:globalTaskId/move`

Request body (unchanged):
```json
{
  "toProjectId": "project-b",
  "toContainerPath": "inbox/feature",
  "preserveAssignee": true,
  "archiveSource": true,
  "linkRelation": false
}
```

Response changes:
- `archiveSource` now sets `state: deleted` instead of `state: archived`

New behavior:
- Detects if destination UUID exists (deleted state)
- If exists → restore + merge instead of create
- Preserves UUID across all moves

### Subtask Handling

When parent is moved:
1. Fetch all subtasks recursively
2. Move each subtask with its original UUID
3. Preserve `parent_task_uuid` relationships in destination
4. On restore, cascade restore all subtasks

## Comment Merging

When restoring a task that has new comments from another project:

1. Fetch comments from source task
2. For each comment:
   - Check if `meta.source_comment_id` already exists in destination
   - If not, copy comment with provenance in meta:
     ```json
     {
       "source_project_id": "project-b",
       "source_task_id": "T-00042",
       "source_comment_id": "C-00123",
       "source_created_at": "2024-01-15T10:00:00Z",
       "copied_at": "2024-01-16T14:30:00Z"
     }
     ```

## Edge Cases

| Scenario | Behavior |
|----------|----------|
| UUID exists but not deleted | Error: "Task with this UUID already exists and is active" |
| UUID exists and deleted | Restore + merge |
| Subtask UUID collision | Same logic: restore if deleted, error if active |
| Source has more comments than dest | Copy new comments only |
| Circular move A→B→C→A | Works: each hop preserves UUID |

## Testing

```bash
# Setup
export REX_CP_URL=http://localhost:7420
export REX_TOKEN=dev

# Create task in project A
curl -X POST "$REX_CP_URL/admin/wrkq/project-a/containers/inbox/tasks" \
  -H "x-rex-token: $REX_TOKEN" \
  -d '{"title": "Test Task"}'
# Returns: { "task": { "uuid": "abc-123", "id": "T-00001", ... } }

# Move to project B
curl -X POST "$REX_CP_URL/admin/wrkq/tasks/project-a:T-00001/move" \
  -H "x-rex-token: $REX_TOKEN" \
  -d '{"toProjectId": "project-b", "toContainerPath": "inbox"}'
# Source: deleted, Destination: uuid=abc-123

# Verify UUID preserved
curl "$REX_CP_URL/admin/wrkq/project-b/tasks/abc-123" \
  -H "x-rex-token: $REX_TOKEN"
# Returns task with uuid=abc-123

# Move back to project A
curl -X POST "$REX_CP_URL/admin/wrkq/tasks/project-b:abc-123/move" \
  -H "x-rex-token: $REX_TOKEN" \
  -d '{"toProjectId": "project-a", "toContainerPath": "inbox"}'
# Source (B): deleted, Destination (A): restored with uuid=abc-123

# Verify original task restored
curl "$REX_CP_URL/admin/wrkq/project-a/tasks/abc-123" \
  -H "x-rex-token: $REX_TOKEN"
# Returns original task, now active, with "Restored from project-b" comment
```

## Implementation Checklist

1. [ ] Wait for wrkq changes (deleted state, force-uuid, restore)
2. [ ] Update `WrkqCli` to support new flags:
   - `touch --force-uuid`
   - `restore` command
   - `cat` finds deleted tasks
3. [ ] Modify move endpoint:
   - Check for existing UUID in destination
   - Branch: restore vs create
   - Use `deleted` instead of `archived` for source
4. [ ] Add subtask cascade logic
5. [ ] Add comment deduplication on merge
6. [ ] Update copy endpoint with same logic
7. [ ] Add integration tests
