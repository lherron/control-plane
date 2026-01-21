# Control-Plane API Endpoints

## Hooks (`/hooks`)

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/hooks/event` | Ingest hook events from Claude Code processes |
| POST | `/hooks/permission` | Permission request blocking/long-polling |

## Media (`/media`)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/media/:id` | Retrieve media file by ID |

## Debug (`/debug`)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/ledger` | Get ledger entries (optional tail limit) |
| POST | `/ledger/dump` | Dump ledger as JSONL file |
| GET | `/recordings` | List all recordings |
| POST | `/recordings/start` | Start a new recording |
| POST | `/recordings/stop` | Stop a recording |
| POST | `/inject-run` | Inject test run for E2E testing |

## Terminal (`/terminal`)

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/new` | Create new terminal window/tab |
| POST | `/launch` | High-level launch with presets |
| GET | `/list` | List all terminals |
| GET | `/focused` | Get focused terminal |
| GET | `/status` | Check Ghostty API availability |
| GET | `/screen/:id` | Capture full screen with scrollback |
| GET | `/visible/:id` | Capture visible screen only |
| GET | `/selection/:id` | Get text selection |
| POST | `/statusbar/:id` | Set programmable status bar |

## Browser (`/browser`)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/status` | Check browser connection |
| POST | `/connect` | Connect via CDP |
| GET | `/tabs` | List open tabs |
| POST | `/navigate` | Navigate to URL |
| GET | `/snapshot` | Get page snapshot for AI |
| POST | `/screenshot` | Capture screenshot (base64) |
| POST | `/act` | Perform action (click, type) |
| POST | `/evaluate` | Run JavaScript |
| POST | `/close` | Close a page |

## Admin (`/admin`)

Requires `x-cp-token` header for authentication.

### Projects/Spaces

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/projects` | List all projects |
| GET | `/projects/wrkq` | List WRKQ-enabled projects |
| POST | `/projects` | Create project |
| GET | `/projects/:projectId` | Get project details |
| PATCH | `/projects/:projectId` | Update project |
| DELETE | `/projects/:projectId` | Delete project |
| GET | `/projects/:projectId/integrity` | Check space integrity |
| GET | `/spaces` | List all spaces (alias for projects) |
| POST | `/spaces` | Create space |
| GET | `/spaces/:spaceId` | Get space details |
| PATCH | `/spaces/:spaceId` | Update space |
| DELETE | `/spaces/:spaceId` | Delete space |

### Project Roster + Ask

Why: project roster roles keep per-role session continuity and power the "ask project" run path.

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/projects/:projectId/roster` | Get project roster with derived view |
| PUT | `/projects/:projectId/roster/roles/:roleName` | Create or update a roster role member |
| DELETE | `/projects/:projectId/roster/roles/:roleName/session` | Clear a role's active session |
| POST | `/projects/:projectId/roster/roles/:roleName/turn` | Run a turn for a roster role |
| POST | `/projects/:projectId/ask` | Ask a project role (defaults to `oracle`) |

### Specs

Why: Spec documents are structured documents for planning and capturing requirements with optimistic concurrency control.

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/projects/:projectId/specs` | List specs (manifest only) |
| POST | `/projects/:projectId/specs` | Create new spec |
| GET | `/projects/:projectId/specs/:specSlug` | Get full spec by slug (includes ETag header) |
| PUT | `/projects/:projectId/specs/:specSlug` | Update spec (requires If-Match header) |
| DELETE | `/projects/:projectId/specs/:specSlug` | Delete spec |

**Optimistic Concurrency Control:**
- GET single spec returns `ETag` header with current revision (e.g., `"0"`)
- PUT requires `If-Match` header matching current revision
- PUT returns `409 Conflict` with `currentRev` and `providedRev` if stale

**Request Examples:**

```bash
# Create spec
curl -X POST "$BASE_URL/admin/projects/$PROJECT_ID/specs" \
  -H "x-cp-token: $TOKEN" \
  -H "content-type: application/json" \
  -d '{"title": "My Feature Spec", "overview": "Feature description"}'

# Get spec
curl "$BASE_URL/admin/projects/$PROJECT_ID/specs/my-feature-spec" \
  -H "x-cp-token: $TOKEN"

# Update spec (requires ETag from GET response)
curl -X PUT "$BASE_URL/admin/projects/$PROJECT_ID/specs/my-feature-spec" \
  -H "x-cp-token: $TOKEN" \
  -H "content-type: application/json" \
  -H "If-Match: \"0\"" \
  -d '{"title": "Updated Title", "overview": "Updated description"}'
```

### Project Code

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/projects/:projectId/code` | Create project code |
| GET | `/projects/:projectId/code` | List project code |
| GET | `/projects/:projectId/code/:codeId` | Get code details |
| PUT | `/projects/:projectId/code/:codeId` | Update code |
| DELETE | `/projects/:projectId/code/:codeId` | Delete code |
| POST | `/projects/:projectId/code/:codeId/enable` | Enable code |
| POST | `/projects/:projectId/code/:codeId/disable` | Disable code |

### Bindings

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/bindings` | List bindings |
| POST | `/bindings` | Create binding |
| DELETE | `/bindings/:bindingId` | Delete binding |

### Sessions

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/sessions` | List sessions (optional `projectId` query) |
| GET | `/sessions/:sessionId` | Get session details |
| POST | `/sessions/:sessionId/prompt/preview` | Preview composed prompt |
| POST | `/sessions/:sessionId/prompt/patch` | Apply prompt patch |
| GET | `/sessions/:sessionId/prompt/patches` | List patches |
| DELETE | `/sessions/:sessionId/prompt/patches/:patchId` | Delete patch |
| POST | `/sessions/:sessionId/inject/skill` | Inject skill |
| POST | `/sessions/:sessionId/inject/hook` | Inject hook |
| POST | `/sessions/:sessionId/inject/tool` | Inject tool |
| GET | `/sessions/:sessionId/injections` | List injections |
| GET | `/sessions/:sessionId/injections/:injectionId` | Get injection details |
| DELETE | `/sessions/:sessionId/injections/:injectionId` | Remove injection |
| GET | `/sessions/:sessionId/runs` | List runs for session |
| GET | `/sessions/:sessionId/events` | Get session events |
| GET | `/sessions/:sessionId/events/stream` | Stream session events (SSE) |

### Gateways

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/gateways` | List connected gateways |

### Runs

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/runs` | Start new run |
| GET | `/runs` | List runs (filters: status, projectId, sessionId, limit) |
| GET | `/runs/:runId` | Get run details |
| GET | `/runs/:runId/wait` | Wait for run completion (optional timeoutMs) |
| POST | `/runs/:runId/cancel` | Cancel a run |

### Status

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/status` | Get server status (uptime, version, projects) |
| POST | `/send` | Send message to gateway |

### Recordings

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/recordings` | List recordings |
| GET | `/recordings/:recordingId` | Get recording details |
| GET | `/recordings/:recordingId/events` | Stream recording events (NDJSON) |

### Session Outputs

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/session-outputs` | List outputs (filters: sessionId, kind, limit) |
| GET | `/session-outputs/:outputId` | Get output metadata |
| GET | `/session-outputs/:outputId/content` | Stream output content |

### Materializer

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/projects/:projectId/materialize` | Materialize project files |
| POST | `/projects/:projectId/dematerialize` | Dematerialize project files |

### Work Items

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/work-items/by-wrkq` | Create/ensure work item from WRKQ task |
| GET | `/work-items` | List work items |
| GET | `/work-items/:workItemId` | Get work item details |
| PATCH | `/work-items/:workItemId` | Update work item |
| POST | `/work-items/:workItemId/apply` | Apply WRKQ task patch with role validation |
| POST | `/work-items/:workItemId/runs` | Start run for work item |
| GET | `/work-items/:workItemId/runs` | List runs for work item |
| GET | `/work-items/:workItemId/roles` | List role bindings |
| POST | `/work-items/:workItemId/locks` | Acquire lock |
| GET | `/work-items/:workItemId/locks` | List locks |
| POST | `/work-items/:workItemId/locks/:lockId/renew` | Renew lock TTL |
| POST | `/work-items/:workItemId/locks/:lockId/release` | Release lock |
| POST | `/work-items/:workItemId/events` | Append event |
| GET | `/work-items/:workItemId/events` | List/stream events (SSE with ?stream=true) |

### Media

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/media` | List media (filters: projectId, runId, limit) |
| GET | `/media/:mediaId` | Get media metadata |
| GET | `/media/:mediaId/content` | Stream media content |

## WRKQ (`/admin/wrkq`)

Handles WRKQ task management.

### Projects

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/projects` | List WRKQ projects with metadata |

### Tasks

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/:projectId/tasks` | List tasks in project |
| GET | `/tasks` | List all tasks across projects |
| GET | `/inbox` | Get inbox tasks |
| GET | `/:projectId/tasks/:taskId` | Get task details |
| POST | `/:projectId/containers/:containerId/tasks` | Create task |
| PATCH | `/:projectId/tasks/:taskId` | Update task (set properties) |
| POST | `/ack` | Acknowledge tasks |
| POST | `/:projectId/tasks/:taskId/archive` | Archive task |
| POST | `/:projectId/tasks/:taskId/restore` | Restore archived task |
| DELETE | `/:projectId/tasks/:taskId` | Delete task permanently |

### Containers

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/:projectId/containers/tree` | Get container tree for project |
| GET | `/containers/tree` | Get containers tree across projects |
| POST | `/:projectId/containers` | Create root container |
| POST | `/:projectId/containers/:containerId/containers` | Create nested container |
| POST | `/:projectId/containers/:containerId/triage` | Batch triage tasks in container |

### Comments

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/:projectId/tasks/:taskId/comments` | Get task comments |
| POST | `/:projectId/tasks/:taskId/comments` | Add comment to task |

### Triage

| Method | Path | Purpose |
|--------|------|---------|
| POST | `/:projectId/tasks/:taskId/triage_wrkq` | Async triage with agent-sdk |
| POST | `/:projectId/tasks/:taskId/triage_wrkq_gemini` | Async triage with Gemini/PI |
