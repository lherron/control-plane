# Copying Todoist Tasks to WRKQ

This document explains how to copy tasks from Todoist into WRKQ projects using the Todoist MCP tools and the control-plane WRKQ API.

## Prerequisites

- Control plane running on `http://127.0.0.1:18420`
- `REX_TOKEN=dev` for authentication
- Todoist MCP tools available (`mcp__evaitools__*`)

## Step 1: Find Todoist Project and Section IDs

Get the Todoist project:

```
mcp__evaitools__get_project(name: "rex")
```

Returns project ID (e.g., `6QxrmcQ9cMH87wPc`).

List sections in the project:

```
mcp__evaitools__list_sections(project_id: "6QxrmcQ9cMH87wPc")
```

Example sections in #rex:
| Section | ID |
|---------|-----|
| Ideas | 6fWMvxMmpG5Fxghc |
| Rex | 6fcHPHxXcjchRwR6 |
| webwrkq | 6fWMvxJ33g2QggCc |
| wrkq | 6fc9hrrcWVXf8876 |
| Gateways | 6fc9hvcVqmwQX6J6 |

## Step 2: Get Tasks from Todoist Section

```
mcp__evaitools__list_tasks(
  project_id: "6QxrmcQ9cMH87wPc",
  section_id: "<section_id>"
)
```

Returns array of tasks with `content`, `description`, `labels`, etc.

## Step 3: Find WRKQ Project Container

Get the container tree for a WRKQ project:

```bash
curl -s -H "X-Rex-Token: dev" \
  http://127.0.0.1:18420/admin/wrkq/<project>/containers/tree \
  | jq '.containers[] | select(.slug == "inbox") | {id, slug}'
```

Common WRKQ projects: `rex`, `wrkq`, `webwrkq`

## Step 4: Create Tasks via WRKQ API

For each Todoist task, POST to the WRKQ API:

```bash
curl -s -X POST \
  -H "X-Rex-Token: dev" \
  -H "Content-Type: application/json" \
  http://127.0.0.1:18420/admin/wrkq/<project>/containers/<container_id>/tasks \
  -d '{
    "title": "<task content>",
    "description": "<task description>",
    "labels": ["label1", "label2"]
  }'
```

### Create Task Request Schema

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | Yes | Task title |
| slug | string | No | URL-friendly identifier (auto-generated from title if omitted) |
| description | string | No | Task description |
| priority | number | No | 1-4, default 3 |
| kind | string | No | `task` (default), `bug`, `feature`, `epic` |
| labels | string[] | No | Array of label strings |
| due_at | string | No | ISO 8601 date |
| start_at | string | No | ISO 8601 date |
| parent_task_uuid | string | No | UUID of parent task |
| assignee_actor_uuid | string | No | UUID of assignee |

### Response

```json
{
  "task": {
    "id": "T-00001",
    "uuid": "...",
    "title": "Task title",
    "state": "open",
    "priority": 3,
    ...
  }
}
```

## Complete Example

Copy tasks from Todoist `wrkq` section to WRKQ `wrkq` project inbox:

```python
# 1. Get Todoist tasks
tasks = mcp__evaitools__list_tasks(
    project_id="6QxrmcQ9cMH87wPc",
    section_id="6fc9hrrcWVXf8876"
)

# 2. Get WRKQ inbox container ID
# curl returns: {"id": "P-00001", "slug": "inbox"}

# 3. Create each task
for task in tasks:
    curl -s -X POST \
      -H "X-Rex-Token: dev" \
      -H "Content-Type: application/json" \
      http://127.0.0.1:18420/admin/wrkq/wrkq/containers/P-00001/tasks \
      -d "{\"title\": \"${task.content}\", \"labels\": ${task.labels}}"
```

## WRKQ API Endpoints Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/admin/wrkq/<project>/containers/tree` | List all containers |
| GET | `/admin/wrkq/<project>/tasks` | List all tasks |
| GET | `/admin/wrkq/<project>/tasks/<taskId>` | Get task detail |
| POST | `/admin/wrkq/<project>/containers/<containerId>/tasks` | Create task |
| PATCH | `/admin/wrkq/<project>/tasks/<taskId>` | Update task |
| POST | `/admin/wrkq/<project>/tasks/<taskId>/archive` | Archive task |
| POST | `/admin/wrkq/<project>/tasks/<taskId>/restore` | Restore task |

## Notes

- Task slugs must be unique within a container. If you get a `UNIQUE constraint failed` error, provide an explicit `slug` field.
- The WRKQ API uses `title` while Todoist uses `content` for the task name.
- Labels are preserved as-is between systems.
- There is no hard delete in the WRKQ API - use archive instead.
