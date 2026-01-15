# Control Plane REST API Guide

This guide documents the Rex Control Plane HTTP API endpoints.

## Overview

The Control Plane exposes a REST API for:
- Project and binding management
- Session and run control
- Hook event handling
- Task management (WRKQ)
- Terminal control (Ghostty)
- Debug and diagnostics

**Base URL:** `http://localhost:18420` (configurable via `CP_PORT`)

**Authentication:** All endpoints require the `x-cp-token` header matching `CP_TOKEN`.

```bash
curl -H "x-cp-token: dev" http://localhost:18420/admin/projects
```

---

## Health Check

### GET /health

Returns server health status.

**Response:**
```json
{ "ok": true }
```

---

## Admin API (`/admin`)

### Projects

#### GET /admin/projects

List all projects.

**Response:**
```json
[
  {
    "projectId": "rex",
    "rootDir": "/Users/demo/projects/rex",
    "sessionBackend": { "kind": "pi" },
    "sidecar": { "enabled": true, "mode": "hybrid" }
  }
]
```

Legacy note: `spaceId` may still appear in responses for backward compatibility, but `projectId` is the canonical field.

#### POST /admin/projects

Create or update a project.

**Request:**
```json
{
  "projectId": "my-project",
  "rootDir": "/path/to/project",
  "sessionBackend": { "kind": "pi" },
  "permissionPolicy": { "mode": "ask" },
  "sidecar": {
    "enabled": true,
    "mode": "hybrid"
  }
}
```

#### GET /admin/projects/:projectId

Get a single project by ID.

#### PATCH /admin/projects/:projectId

Update project configuration.

#### DELETE /admin/projects/:projectId

Remove a project.

---

### Bindings

#### GET /admin/bindings

List all gateway bindings.

**Response:**
```json
[
  {
    "bindingId": "abc-123",
    "gatewayId": "discord-main",
    "projectId": "rex",
    "conversation": {
      "kind": "discord",
      "channelId": "123456789"
    }
  }
]
```

#### POST /admin/bindings

Create a binding between a gateway conversation and a project.

**Request:**
```json
{
  "binding": {
    "gatewayId": "discord-main",
    "projectId": "rex",
    "conversation": {
      "kind": "discord",
      "channelId": "123456789"
    }
  }
}
```

#### DELETE /admin/bindings/:bindingId

Remove a binding.

---

### Sessions

#### GET /admin/sessions

List all sessions. Optionally filter by `?projectId=`.

#### GET /admin/sessions/:sessionId

Get a single session.

#### GET /admin/sessions/:sessionId/runs

Get runs for a session.

#### GET /admin/sessions/:sessionId/events

Get historical events for a session.

#### POST /admin/sessions/:sessionId/prompt/preview

Preview the composed prompt for a session.

**Request:**
```json
{
  "userPrompt": "Hello, what can you do?"
}
```

#### POST /admin/sessions/:sessionId/prompt/patch

Apply a runtime patch to the session prompt.

#### GET /admin/sessions/:sessionId/prompt/patches

List active prompt patches.

#### DELETE /admin/sessions/:sessionId/prompt/patches/:patchId

Remove a prompt patch.

---

### Injections

#### POST /admin/sessions/:sessionId/inject/skill

Inject a skill into a session.

**Request:**
```json
{
  "name": "my-skill",
  "description": "Does something useful",
  "markdown": "# Skill content...",
  "scope": "session",
  "reason": "User requested",
  "actor": "system"
}
```

#### POST /admin/sessions/:sessionId/inject/hook

Inject a hook into a session.

#### POST /admin/sessions/:sessionId/inject/tool

Inject a tool into a session.

#### GET /admin/sessions/:sessionId/injections

List all injections for a session.

#### DELETE /admin/sessions/:sessionId/injections/:injectionId

Remove an injection.

---

### Runs

#### GET /admin/runs

List runs. Supports query params: `?status=`, `?projectId=`, `?sessionId=`, `?limit=`.

#### GET /admin/runs/:runId

Get run details.

#### POST /admin/runs/:runId/cancel

Cancel a running or queued run.

---

### Gateways

#### GET /admin/gateways

List connected gateways.

**Response:**
```json
{
  "gateways": [
    {
      "gatewayId": "discord-main",
      "kind": "discord",
      "status": "online"
    }
  ]
}
```

---

### Status

#### GET /admin/status

Get overall system status.

---

### Send Message

#### POST /admin/send

Send a message through a gateway.

**Request:**
```json
{
  "gatewayId": "discord-main",
  "channelId": "123456789",
  "content": "Hello from the API!"
}
```

---

### Project Code

#### GET /admin/projects/:projectId/code

List code items (skills, hooks, tools) for a project.

#### POST /admin/projects/:projectId/code

Create a code item.

#### GET /admin/projects/:projectId/code/:codeId

Get a specific code item.

#### PUT /admin/projects/:projectId/code/:codeId

Update a code item.

#### DELETE /admin/projects/:projectId/code/:codeId

Delete a code item.

#### POST /admin/projects/:projectId/code/:codeId/enable

Enable a code item.

#### POST /admin/projects/:projectId/code/:codeId/disable

Disable a code item.

---

### Materialization

#### POST /admin/projects/:projectId/materialize

Export project code to filesystem.

#### POST /admin/projects/:projectId/dematerialize

Import project code from filesystem.

---

## Hooks API (`/hooks`)

### POST /hooks/event

Submit a hook event (non-blocking). Used by external hook processes.

**Request:**
```json
{
  "meta": {
    "hookRunId": "hook-123",
    "pid": 12345,
    "ts": 1234567890,
    "host": "localhost"
  },
  "hook": {
    "event": "tool_start",
    "tool_name": "Bash",
    "cwd": "/path/to/project"
  }
}
```

**Response:** `204 No Content`

---

### POST /hooks/permission

Request permission for a tool use (blocking). Returns when user approves/denies.

**Request:**
```json
{
  "meta": { ... },
  "hook": {
    "event": "tool_use",
    "tool_name": "Bash",
    "tool_input": { "command": "rm -rf /" }
  }
}
```

**Response:**
```json
{
  "decision": "allow"
}
```

Or:
```json
{
  "decision": "deny",
  "reason": "User denied"
}
```

---

## Debug API (`/debug`)

### GET /debug/ledger

Get recent ledger entries. Supports `?tail=N` (default 200).

### POST /debug/ledger/dump

Dump ledger to a JSONL file.

### GET /debug/recordings

List active recordings.

### POST /debug/recordings/start

Start a recording.

**Request:**
```json
{
  "projectId": "rex",
  "name": "my-recording"
}
```

### POST /debug/recordings/stop

Stop a recording.

### POST /debug/inject-run

Inject a test run (for e2e testing).

---

## Terminal API (`/api/terminal`)

Control Ghostty terminal emulator via its v2 REST API.

**Configuration:**
- `GHOSTTY_API_PORT` - Ghostty API port (default: 19999)
- `GHOSTTY_API_HOST` - Ghostty API host (default: 127.0.0.1)

### POST /api/terminal/new

Create a new terminal window or tab.

**Request:**
```json
{
  "location": "tab",
  "working_directory": "/path/to/dir",
  "command": "npm run dev",
  "env": { "NODE_ENV": "development" },
  "parent": "UUID-of-parent-terminal"
}
```

| Field | Type | Description |
|-------|------|-------------|
| `location` | string | `"window"` (default) or `"tab"` |
| `working_directory` | string | Initial working directory |
| `command` | string | Command to run after shell init |
| `env` | object | Environment variables |
| `parent` | string | Parent terminal UUID (auto-resolved for tabs) |

**Response:**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "title": "zsh",
  "kind": "normal",
  "focused": true
}
```

---

### GET /api/terminal/list

List all terminals.

**Response:**
```json
{
  "terminals": [
    {
      "id": "550e8400-...",
      "title": "/Users/demo",
      "working_directory": "/Users/demo",
      "kind": "normal",
      "focused": true,
      "columns": 120,
      "rows": 40
    }
  ]
}
```

---

### GET /api/terminal/focused

Get the currently focused terminal.

---

### GET /api/terminal/status

Check if Ghostty API is available.

**Response:**
```json
{ "available": true }
```

---

### GET /api/terminal/screen/:id

Capture full screen contents including scrollback (like `tmux capture-pane -p`).

**Response:**
```json
{
  "id": "550e8400-...",
  "contents": "user@host:~$ ls\nfile1.txt  file2.txt\nuser@host:~$ "
}
```

---

### GET /api/terminal/visible/:id

Capture only the visible screen (without scrollback).

**Response:**
```json
{
  "contents": "user@host:~$ "
}
```

---

### GET /api/terminal/selection/:id

Get the current text selection.

**Response:**
```json
{
  "selection": "selected text here"
}
```

Or if no selection:
```json
{
  "selection": null
}
```

---

## WRKQ API (`/admin/wrkq`)

Task management API. Requires `x-cp-token` header.

### Containers

#### GET /admin/wrkq/:projectId/containers/tree

Get container tree for a project.

#### GET /admin/wrkq/containers/tree

Get container tree across all WRKQ-enabled projects.

---

### Tasks

#### GET /admin/wrkq/:projectId/tasks

List tasks for a project.

**Query params:**
- `filter[]` - Filter by state: `idea`, `draft`, `open`, `in_progress`, `blocked`, `completed`, `archived`, `deleted`
- `sort` - Sort by: `updated`, `priority`, `due`
- `direction` - `asc` or `desc`
- `limit` - Max results (default 100)

#### GET /admin/wrkq/tasks

List tasks across all projects.

#### GET /admin/wrkq/inbox

List inbox tasks across all projects.

#### GET /admin/wrkq/:projectId/tasks/:taskId

Get task details.

#### POST /admin/wrkq/:projectId/containers/:containerId/tasks

Create a task in a container.

**Request:**
```json
{
  "title": "Fix the bug",
  "description": "It's broken",
  "priority": 2,
  "kind": "task",
  "labels": ["bug", "urgent"]
}
```

#### PATCH /admin/wrkq/:projectId/tasks/:taskId

Update a task.

#### POST /admin/wrkq/:projectId/tasks/:taskId/archive

Archive a task.

#### POST /admin/wrkq/:projectId/tasks/:taskId/restore

Restore an archived/deleted task.

#### DELETE /admin/wrkq/:projectId/tasks/:taskId

Permanently delete a task.

---

### Comments

#### GET /admin/wrkq/:projectId/tasks/:taskId/comments

List comments on a task.

#### POST /admin/wrkq/:projectId/tasks/:taskId/comments

Add a comment.

**Request:**
```json
{
  "body": "This is my comment"
}
```

---

### Relations

#### GET /admin/wrkq/:projectId/tasks/:taskId/relations

List task relations.

#### POST /admin/wrkq/:projectId/tasks/:taskId/relations

Create a relation.

**Request:**
```json
{
  "kind": "blocks",
  "to_task_uuid": "target-task-uuid"
}
```

#### DELETE /admin/wrkq/:projectId/tasks/:taskId/relations/:toTaskId/:kind

Remove a relation.

---

### Cross-Project Operations

#### POST /admin/wrkq/tasks/:globalTaskId/move

Move a task to another project.

**globalTaskId format:** `projectId:taskId` (e.g., `rex:T-00001`)

**Request:**
```json
{
  "toProjectId": "other-project",
  "toContainerPath": "inbox",
  "preserveAssignee": true
}
```

#### POST /admin/wrkq/tasks/:globalTaskId/copy

Copy a task to another project.

---

### Actors

#### GET /admin/wrkq/actors

List global actors.

#### POST /admin/wrkq/actors

Create an actor.

#### PATCH /admin/wrkq/actors/:actorId

Update an actor.

---

### Metrics

#### GET /admin/wrkq/metrics

Get WRKQ health metrics.

---

## Error Responses

All endpoints return JSON errors:

```json
{
  "error": "Error message here"
}
```

**Status codes:**
- `400` - Bad request / validation error
- `401` - Unauthorized (missing or invalid token)
- `404` - Resource not found
- `409` - Conflict (e.g., etag mismatch)
- `500` - Internal server error
- `501` - Not supported
- `503` - Service unavailable (e.g., Ghostty not running)
