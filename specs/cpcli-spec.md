Below is a route-shaped CLI spec that covers **every HTTP endpoint** exposed by the control-plane server in this repo, with a subcommand tree that mirrors the path hierarchy. It’s written so an implementation can be a thin wrapper around HTTP requests while still being ergonomic.

## CLI identity + globals

**Binary name:** `rex` (matches the existing CLI package name; this spec is a superset / vNext surface).

**Auth + base URL**
- Default base URL: from `CP_URL`, else `http://127.0.0.1:18420` (matches existing CLI behavior).
- Auth token: from `CP_TOKEN` (sent as header `x-cp-token: <token>`).
- WRKQ actor identity: from `WRKQ_ACTOR` (sent as header `x-wrkq-actor: <actor>` where relevant; safe to send always).

**Global options (available on all commands)**
- `--url <baseUrl>`: override `CP_URL`.
- `--token <token>`: override `CP_TOKEN`.
- `--actor <actor>`: override `WRKQ_ACTOR` (maps to `x-wrkq-actor`).
- `--header <k:v>` (repeatable): add arbitrary headers (escape hatch).
- `--query <k=v>` (repeatable): add arbitrary query params (escape hatch).
- `--data <json|@file|->`: request body; supports:
  - inline JSON (`'{"a":1}'`)
  - `@path/to/file.json`
  - `-` to read from stdin
- `--out <path>`: write response body to file (for download/content endpoints). If omitted, print to stdout.
- `--format <json|jsonl|raw>`: output formatting (defaults to pretty JSON when response is JSON; `raw` for bytes/streams).
- `--quiet`: suppress non-payload logs.
- `--fail-with-body`: on non-2xx, print response body to stderr and exit nonzero.

**Streaming conventions**
- Commands that map to SSE or NDJSON endpoints support:
  - `--follow` (keep reading until interrupted)
  - `--since <cursor>` (only if endpoint supports; otherwise ignored/not accepted)
- For SSE endpoints that also accept auth via query token, support:
  - `--auth-in-query` (adds `?token=<CP_TOKEN>` instead of header; useful if your SSE client can’t set headers).

**Optimistic concurrency**
- Commands that require `If-Match` support:
  - `--if-match <etagOrRev>` (implementation should pass through verbatim; if user provides a bare number, you may wrap as `"${n}"` only if the server expects quotes—see per-command notes below).

---

## Command tree overview (mirrors route prefixes)

```
rex
  health
  sessions events stream <sessionId>

  hooks event
  hooks permission

  media get <mediaId>

  browser status
  browser connect
  browser tabs
  browser navigate
  browser snapshot
  browser screenshot
  browser act
  browser evaluate
  browser close

  terminal new
  terminal launch
  terminal list
  terminal focused
  terminal status
  terminal screen <terminalId>
  terminal visible <terminalId>
  terminal selection <terminalId>
  terminal statusbar <terminalId>

  debug ledger tail
  debug ledger dump
  debug recordings list
  debug recordings start
  debug recordings stop
  debug inject-run

  admin status
  admin send

  admin projects ...
  admin spaces ...

  admin bindings ...
  admin gateways list

  admin harness-capabilities
  admin asp resolve
  admin asp describe

  admin runs ...
  admin sessions ...
  admin recordings ...
  admin session-outputs ...
  admin media ...
  admin work-items ...

  admin wrkq ...        (full WRKQ surface)
  admin tasks ...       (alias of `admin wrkq`, same endpoints)
```

---

## Route ↔ CLI mapping

### Health
| HTTP | Route | CLI |
|---|---|---|
| GET | `/health` | `rex health` |

---

### Session events stream (non-admin)
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET (SSE) | `/sessions/:sessionId/events/stream` | `rex sessions events stream <sessionId>` | Supports query `mode=watch|attach` and optional `runId`. |

**`rex sessions events stream <sessionId>` options**
- `--mode <watch|attach>` (default server-side; pass through)
- `--run-id <runId>`
- `--follow` (default behavior for SSE is already “follow”; included for consistency)
- `--auth-in-query` (see globals)

---

### Hooks
| HTTP | Route | CLI |
|---|---|---|
| POST | `/hooks/event` | `rex hooks event --data <...>` |
| POST | `/hooks/permission` | `rex hooks permission --data <...>` |

(These are primarily for testing hook ingestion/permission flows; the CLI just forwards JSON.)

---

### Media (direct download)
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/media/:id` | `rex media get <mediaId> [--out path]` | Raw bytes; if `--out` omitted, stream to stdout. |

---

### Browser automation
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/browser/status` | `rex browser status` | |
| POST | `/browser/connect` | `rex browser connect --data <...>` | |
| GET | `/browser/tabs` | `rex browser tabs` | |
| POST | `/browser/navigate` | `rex browser navigate --data <...>` | |
| GET | `/browser/snapshot` | `rex browser snapshot [--include-screenshot]` | Uses query `includeScreenshot=true`. |
| POST | `/browser/screenshot` | `rex browser screenshot --data <...> [--out path]` | If response is base64/JSON, implementation may optionally decode to file when `--out` is provided. |
| POST | `/browser/act` | `rex browser act --data <...>` | Generic action dispatcher; CLI should not over-opinionate—just forward JSON. |
| POST | `/browser/evaluate` | `rex browser evaluate --data <...>` | |
| POST | `/browser/close` | `rex browser close --data <...>` | |

**`rex browser snapshot` options**
- `--include-screenshot` ⇒ adds `?includeScreenshot=true`

---

### Terminal (Ghostty integration via `/api/terminal`)
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| POST | `/api/terminal/new` | `rex terminal new --data <...>` | Creates a terminal surface. |
| POST | `/api/terminal/launch` | `rex terminal launch --data <...>` | Higher-level launch (presets etc). |
| GET | `/api/terminal/list` | `rex terminal list` | |
| GET | `/api/terminal/focused` | `rex terminal focused` | |
| GET | `/api/terminal/status` | `rex terminal status` | |
| GET | `/api/terminal/screen/:id` | `rex terminal screen <terminalId> [--out path]` | If large, `--out` recommended. |
| GET | `/api/terminal/visible/:id` | `rex terminal visible <terminalId>` | |
| GET | `/api/terminal/selection/:id` | `rex terminal selection <terminalId>` | |
| POST | `/api/terminal/statusbar/:id` | `rex terminal statusbar <terminalId> --data <...>` | Set programmable status bar. |

---

### Debug
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/debug/ledger` | `rex debug ledger tail [--tail N]` | query `tail` (default 200 server-side). |
| POST | `/debug/ledger/dump` | `rex debug ledger dump` | returns `{ path }`. |
| GET | `/debug/recordings` | `rex debug recordings list` | |
| POST | `/debug/recordings/start` | `rex debug recordings start --project <projectId> --name <name>` | Body `{projectId,name}`. |
| POST | `/debug/recordings/stop` | `rex debug recordings stop [--project <projectId> | --recording <recordingId>]` | Body supports either. |
| POST | `/debug/inject-run` | `rex debug inject-run --data <...>` | Requires `{projectId,gatewayId,channelId,content?}`. |

---

## Admin surface (`/admin/...`)

### Admin status + send
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/status` | `rex admin status` |
| POST | `/admin/send` | `rex admin send --gateway <gatewayId> --channel <channelId> [--thread <threadId>] --content <text>` |

(`admin send` is a typed wrapper over the JSON body; still allow `--data` as an override.)

---

### Admin projects and spaces

These are both present in the API. `spaces` is largely an alias of “project configuration with `spaceId` compatibility.” The CLI should expose both (and can offer convenience aliases like `rex space ...` if you want).

#### Projects
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/projects` | `rex admin projects list` |
| POST | `/admin/projects` | `rex admin projects create --data <...>` |
| GET | `/admin/projects/:projectId` | `rex admin projects get <projectId>` |
| PATCH | `/admin/projects/:projectId` | `rex admin projects update <projectId> --data <...>` |
| DELETE | `/admin/projects/:projectId` | `rex admin projects delete <projectId>` |
| GET | `/admin/projects/:projectId/integrity` | `rex admin projects integrity <projectId>` |
| GET | `/admin/projects/wrkq` | `rex admin projects wrkq` |

#### Spaces
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/spaces` | `rex admin spaces list` |
| POST | `/admin/spaces` | `rex admin spaces create --data <...>` |
| GET | `/admin/spaces/:spaceId` | `rex admin spaces get <spaceId>` |
| PATCH | `/admin/spaces/:spaceId` | `rex admin spaces update <spaceId> --data <...>` |
| DELETE | `/admin/spaces/:spaceId` | `rex admin spaces delete <spaceId>` |

---

### Admin project roster + ask (`/admin/projects/:projectId/...`)
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/projects/:projectId/roster` | `rex admin projects roster get <projectId>` |
| PUT | `/admin/projects/:projectId/roster/roles/:roleName` | `rex admin projects roster roles set <projectId> <roleName> --data <...>` |
| DELETE | `/admin/projects/:projectId/roster/roles/:roleName` | `rex admin projects roster roles delete <projectId> <roleName>` |
| DELETE | `/admin/projects/:projectId/roster/roles/:roleName/session` | `rex admin projects roster roles clear-session <projectId> <roleName>` |
| POST | `/admin/projects/:projectId/roster/roles/:roleName/turn` | `rex admin projects roster roles turn <projectId> <roleName> --data <...>` |
| POST | `/admin/projects/:projectId/ask` | `rex admin projects ask <projectId> --data <...>` |

Notes:
- `turn` and `ask` enqueue runs; prefer supporting `--prompt <text>` convenience, but always allow full JSON via `--data`.

---

### Admin project specs (`/admin/projects/:projectId/specs...`)
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/admin/projects/:projectId/specs` | `rex admin projects specs list <projectId>` | |
| POST | `/admin/projects/:projectId/specs` | `rex admin projects specs create <projectId> --data <...>` | |
| GET | `/admin/projects/:projectId/specs/:specSlug` | `rex admin projects specs get <projectId> <specSlug>` | Response includes `ETag`. |
| PUT | `/admin/projects/:projectId/specs/:specSlug` | `rex admin projects specs update <projectId> <specSlug> --if-match <etagOrRev> --data <...>` | Requires `If-Match`. |
| DELETE | `/admin/projects/:projectId/specs/:specSlug` | `rex admin projects specs delete <projectId> <specSlug>` | |

Implementation detail: the server expects `If-Match` to contain a revision number; it parses quotes away. Passing either `123` or `"123"` should work; safest is to pass exactly what the user supplies.

---

### Admin project code (`/admin/projects/:projectId/code...`)
| HTTP | Route | CLI |
|---|---|---|
| POST | `/admin/projects/:projectId/code` | `rex admin projects code create <projectId> --data <...>` |
| GET | `/admin/projects/:projectId/code` | `rex admin projects code list <projectId>` |
| GET | `/admin/projects/:projectId/code/:codeId` | `rex admin projects code get <projectId> <codeId>` |
| PUT | `/admin/projects/:projectId/code/:codeId` | `rex admin projects code update <projectId> <codeId> --data <...>` |
| DELETE | `/admin/projects/:projectId/code/:codeId` | `rex admin projects code delete <projectId> <codeId>` |
| POST | `/admin/projects/:projectId/code/:codeId/enable` | `rex admin projects code enable <projectId> <codeId>` |
| POST | `/admin/projects/:projectId/code/:codeId/disable` | `rex admin projects code disable <projectId> <codeId>` |

---

### Admin project materialization
| HTTP | Route | CLI |
|---|---|---|
| POST | `/admin/projects/:projectId/materialize` | `rex admin projects materialize <projectId> --data <...>` |
| POST | `/admin/projects/:projectId/dematerialize` | `rex admin projects dematerialize <projectId> --data <...>` |

---

### Admin bindings + gateways
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/bindings` | `rex admin bindings list` |
| POST | `/admin/bindings` | `rex admin bindings create --data <...>` |
| DELETE | `/admin/bindings/:bindingId` | `rex admin bindings delete <bindingId>` |
| GET | `/admin/gateways` | `rex admin gateways list` |

---

### Admin ASP helpers
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/harness-capabilities` | `rex admin harness-capabilities` |
| POST | `/admin/asp/resolve` | `rex admin asp resolve --data <...>` |
| POST | `/admin/asp/describe` | `rex admin asp describe --data <...>` |

---

### Admin runs
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| POST | `/admin/runs` | `rex admin runs create --data <...>` | Requires at least `projectId` + `prompt` in body. |
| GET | `/admin/runs` | `rex admin runs list [--status <s>] [--project <id>] [--session <id>] [--limit N]` | Query passthrough. |
| GET | `/admin/runs/:runId` | `rex admin runs get <runId>` | |
| GET | `/admin/runs/:runId/events` | `rex admin runs events <runId> [--types a,b] [--limit N] [--offset N]` | Stored run events (if enabled). |
| GET | `/admin/runs/:runId/wait` | `rex admin runs wait <runId> [--timeout-ms N]` | Blocks until terminal state or timeout. |
| POST | `/admin/runs/:runId/cancel` | `rex admin runs cancel <runId>` | |

---

### Admin sessions
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/admin/sessions` | `rex admin sessions list [--project <projectId>]` | |
| GET | `/admin/sessions/:sessionId` | `rex admin sessions get <sessionId>` | |
| GET | `/admin/sessions/:sessionId/runs` | `rex admin sessions runs <sessionId>` | |
| GET | `/admin/sessions/:sessionId/events` | `rex admin sessions events <sessionId>` | Non-streaming event snapshot. |
| GET (SSE) | `/admin/sessions/:sessionId/events/stream` | `rex admin sessions events stream <sessionId> [--mode watch|attach] [--run-id <runId>]` | SSE. |
| POST | `/admin/sessions/:sessionId/prompt/preview` | `rex admin sessions prompt preview <sessionId> --data <...>` | |
| POST | `/admin/sessions/:sessionId/prompt/patch` | `rex admin sessions prompt patch <sessionId> --data <...>` | |
| GET | `/admin/sessions/:sessionId/prompt/patches` | `rex admin sessions prompt patches list <sessionId>` | |
| DELETE | `/admin/sessions/:sessionId/prompt/patches/:patchId` | `rex admin sessions prompt patches delete <sessionId> <patchId>` | |

---

### Admin recordings
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/admin/recordings` | `rex admin recordings list` | |
| GET | `/admin/recordings/:recordingId` | `rex admin recordings get <recordingId>` | |
| GET (NDJSON) | `/admin/recordings/:recordingId/events` | `rex admin recordings events <recordingId> [--out path] [--follow]` | Default: stream to stdout. |

---

### Admin session outputs
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/session-outputs` | `rex admin session-outputs list [--session <id>] [--kind <kind>] [--limit N]` |
| GET | `/admin/session-outputs/:outputId` | `rex admin session-outputs get <outputId>` |
| GET | `/admin/session-outputs/:outputId/content` | `rex admin session-outputs content <outputId> [--out path]` |

---

### Admin media (index + content)
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/media` | `rex admin media list [--project <id>] [--run <runId>] [--limit N]` |
| GET | `/admin/media/:mediaId` | `rex admin media get <mediaId>` |
| GET | `/admin/media/:mediaId/content` | `rex admin media content <mediaId> [--out path]` |

---

### Admin work items
This is the largest surface; commands below map 1:1 to endpoints and keep the same nouns (`work-items`, `runs`, `sessions`, `roster`, `roles`, `locks`, `events`).

| HTTP | Route | CLI | Notes |
|---|---|---|---|
| POST | `/admin/work-items/by-wrkq` | `rex admin work-items ensure-by-wrkq --data <...>` | Create/ensure work item exists for WRKQ task. |
| GET | `/admin/work-items` | `rex admin work-items list [--query k=v ...]` | Many query filters; expose via `--query` passthrough. |
| GET | `/admin/work-items/:workItemId` | `rex admin work-items get <workItemId>` | |
| PATCH | `/admin/work-items/:workItemId` | `rex admin work-items update <workItemId> --data <...>` | |
| POST | `/admin/work-items/:workItemId/apply` | `rex admin work-items apply <workItemId> --data <...>` | Applies a WRKQ task patch with role + lock validation. |

**Runs (scoped to a work item)**
| HTTP | Route | CLI |
|---|---|---|
| POST | `/admin/work-items/:workItemId/runs` | `rex admin work-items runs create <workItemId> --data <...>` |
| GET | `/admin/work-items/:workItemId/runs` | `rex admin work-items runs list <workItemId>` |

**Sessions (scoped to a work item)**
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/work-items/:workItemId/sessions` | `rex admin work-items sessions list <workItemId>` |
| POST | `/admin/work-items/:workItemId/sessions` | `rex admin work-items sessions create <workItemId> --data <...>` |
| GET | `/admin/work-items/:workItemId/sessions/by-role/:roleName` | `rex admin work-items sessions by-role <workItemId> <roleName>` |
| POST | `/admin/work-items/:workItemId/sessions/:sessionId/bind` | `rex admin work-items sessions bind <workItemId> <sessionId> --data <...>` |

**Roster**
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/work-items/:workItemId/roster` | `rex admin work-items roster get <workItemId>` |
| POST | `/admin/work-items/:workItemId/roster/ensure-coordinator` | `rex admin work-items roster ensure-coordinator <workItemId> --data <...>` |
| POST | `/admin/work-items/:workItemId/roster/members` | `rex admin work-items roster members add <workItemId> --data <...>` |
| POST | `/admin/work-items/:workItemId/roster/members/:memberId/turn` | `rex admin work-items roster members turn <workItemId> <memberId> --data <...>` |

**Roles**
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/work-items/:workItemId/roles` | `rex admin work-items roles <workItemId>` |

**Locks**
| HTTP | Route | CLI |
|---|---|---|
| POST | `/admin/work-items/:workItemId/locks` | `rex admin work-items locks create <workItemId> --data <...>` |
| GET | `/admin/work-items/:workItemId/locks` | `rex admin work-items locks list <workItemId>` |
| POST | `/admin/work-items/:workItemId/locks/:lockId/renew` | `rex admin work-items locks renew <workItemId> <lockId>` |
| POST | `/admin/work-items/:workItemId/locks/:lockId/release` | `rex admin work-items locks release <workItemId> <lockId>` |

**Events**
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| POST | `/admin/work-items/:workItemId/events` | `rex admin work-items events append <workItemId> --data <...>` | |
| GET | `/admin/work-items/:workItemId/events` | `rex admin work-items events list <workItemId> [--run-id <runId>] [--limit N]` | |
| GET (SSE) | `/admin/work-items/:workItemId/events?stream=true` | `rex admin work-items events stream <workItemId> [--run-id <runId>] [--limit N]` | CLI sets `stream=true`; supports `--follow`. |

---

### Admin agentchat (`/admin/projects/:projectId/agentchat/...`)
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| POST | `/admin/projects/:projectId/agentchat/messages` | `rex admin projects agentchat messages send <projectId> --data <...>` | Broadcast or DM. |
| GET | `/admin/projects/:projectId/agentchat/messages` | `rex admin projects agentchat messages list <projectId>` | |
| GET | `/admin/projects/:projectId/agentchat/agents` | `rex admin projects agentchat agents list <projectId>` | |
| GET | `/admin/projects/:projectId/agentchat/claims` | `rex admin projects agentchat claims list <projectId>` | |
| POST | `/admin/projects/:projectId/agentchat/claims` | `rex admin projects agentchat claims create <projectId> --data <...>` | |
| DELETE | `/admin/projects/:projectId/agentchat/claims` | `rex admin projects agentchat claims release <projectId> --path <p> [--agent <id>] [--force]` | Uses query params. |
| POST | `/admin/projects/:projectId/agentchat/sync` | `rex admin projects agentchat sync <projectId>` | Manual sync/retry. |
| GET | `/admin/projects/:projectId/agentchat/tools` | `rex admin projects agentchat tools list <projectId>` | |
| POST | `/admin/projects/:projectId/agentchat/tools/execute` | `rex admin projects agentchat tools execute <projectId> --data <...>` | |

---

## Admin WRKQ (`/admin/wrkq/...`) + alias `/admin/tasks/...`

The server mounts the same router at both prefixes:
- `/admin/wrkq/*`
- `/admin/tasks/*`

**CLI requirement:** implement both as aliases:
- `rex admin wrkq ...` (canonical)
- `rex admin tasks ...` (alias)

### WRKQ projects/workspaces
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/wrkq/projects` | `rex admin wrkq projects list` |

### Containers
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/admin/wrkq/:projectId/containers/tree` | `rex admin wrkq containers tree <projectId>` | |
| GET | `/admin/wrkq/containers/tree` | `rex admin wrkq containers tree` | Cross-project. |
| POST | `/admin/wrkq/:projectId/containers` | `rex admin wrkq containers create <projectId> --data <...>` | |
| POST | `/admin/wrkq/:projectId/containers/:containerId/containers` | `rex admin wrkq containers create-child <projectId> <containerId> --data <...>` | |
| POST | `/admin/wrkq/:projectId/containers/:containerId/triage` | `rex admin wrkq containers triage <projectId> <containerId> --data <...>` | Batch triage. |

### Tasks
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/admin/wrkq/:projectId/tasks` | `rex admin wrkq tasks list <projectId>` | |
| GET | `/admin/wrkq/tasks` | `rex admin wrkq tasks list` | Cross-project. |
| GET | `/admin/wrkq/inbox` | `rex admin wrkq inbox` | |
| GET | `/admin/wrkq/:projectId/tasks/:taskId` | `rex admin wrkq tasks get <projectId> <taskId>` | |
| POST | `/admin/wrkq/:projectId/containers/:containerId/tasks` | `rex admin wrkq tasks create <projectId> <containerId> --data <...>` | |
| PATCH | `/admin/wrkq/:projectId/tasks/:taskId` | `rex admin wrkq tasks update <projectId> <taskId> --if-match <etag> --data <...>` | WRKQ uses `If-Match` for concurrency. |
| POST | `/admin/wrkq/ack` | `rex admin wrkq ack <taskId...> [--force]` | Body is derived from args; still allow `--data`. |
| POST | `/admin/wrkq/:projectId/tasks/:taskId/archive` | `rex admin wrkq tasks archive <projectId> <taskId> --if-match <etag>` | |
| POST | `/admin/wrkq/:projectId/tasks/:taskId/restore` | `rex admin wrkq tasks restore <projectId> <taskId> --if-match <etag>` | |
| DELETE | `/admin/wrkq/:projectId/tasks/:taskId` | `rex admin wrkq tasks delete <projectId> <taskId>` | Purge. |

### Triage (single task)
| HTTP | Route | CLI |
|---|---|---|
| POST | `/admin/wrkq/:projectId/tasks/:taskId/triage_wrkq` | `rex admin wrkq triage wrkq <projectId> <taskId> --data <...>` |
| POST | `/admin/wrkq/:projectId/tasks/:taskId/triage_wrkq_gemini` | `rex admin wrkq triage gemini <projectId> <taskId> --data <...>` |

### Comments + (unsupported) sections
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| GET | `/admin/wrkq/:projectId/tasks/:taskId/comments` | `rex admin wrkq comments list <projectId> <taskId>` | |
| POST | `/admin/wrkq/:projectId/tasks/:taskId/comments` | `rex admin wrkq comments create <projectId> <taskId> --data <...>` | |
| GET | `/admin/wrkq/:projectId/containers/:containerId/sections` | `rex admin wrkq sections list <projectId> <containerId>` | Server returns 501. |
| POST | `/admin/wrkq/:projectId/containers/:containerId/sections` | `rex admin wrkq sections create <projectId> <containerId> --data <...>` | 501. |
| GET | `/admin/wrkq/:projectId/sections/:sectionId` | `rex admin wrkq sections get <projectId> <sectionId>` | 501. |
| PATCH | `/admin/wrkq/:projectId/sections/:sectionId` | `rex admin wrkq sections update <projectId> <sectionId> --data <...>` | 501. |

### Relations
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/wrkq/:projectId/tasks/:taskId/relations` | `rex admin wrkq relations list <projectId> <taskId>` |
| POST | `/admin/wrkq/:projectId/tasks/:taskId/relations` | `rex admin wrkq relations create <projectId> <taskId> --data <...>` |
| DELETE | `/admin/wrkq/:projectId/tasks/:taskId/relations/:toTaskId/:kind` | `rex admin wrkq relations delete <projectId> <taskId> <toTaskId> <kind>` |

### Actors
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/wrkq/actors` | `rex admin wrkq actors list` |
| POST | `/admin/wrkq/actors` | `rex admin wrkq actors create --data <...>` |
| PATCH | `/admin/wrkq/actors/:actorId` | `rex admin wrkq actors update <actorId> --data <...>` |

### Sync
| HTTP | Route | CLI | Notes |
|---|---|---|---|
| POST | `/admin/wrkq/sync/export` | `rex admin wrkq sync export --out <path.tgz> [--data <...>]` | Writes tar.gz. |
| POST | `/admin/wrkq/sync/import` | `rex admin wrkq sync import --file <path.tgz>` | Upload binary. |

### Metrics
| HTTP | Route | CLI |
|---|---|---|
| GET | `/admin/wrkq/metrics` | `rex admin wrkq metrics` |

### Cross-project copy/move
| HTTP | Route | CLI |
|---|---|---|
| POST | `/admin/wrkq/tasks/:globalTaskId/move` | `rex admin wrkq tasks move <globalTaskId> --data <...>` |
| POST | `/admin/wrkq/tasks/:globalTaskId/copy` | `rex admin wrkq tasks copy <globalTaskId> --data <...>` |

---

## Optional but strongly recommended: universal escape hatch

Even with full coverage, a thin “raw HTTP” command makes forward-compat and debugging trivial:

- `rex api <METHOD> <PATH> [--data ...] [--query ...] [--header ...] [--out ...]`

This is not required for coverage (the spec above already maps all current endpoints), but it prevents the CLI from becoming stale the moment a route is added.

---

## Two implementation notes that affect the CLI spec’s correctness

1) **Auth header is `x-cp-token`**, and the server allows query-token auth on several routers (notably `/admin/*` and SSE endpoints). The CLI should default to header auth and only use query auth with `--auth-in-query`.

2) **Some “update” routes require `If-Match`** (notably project specs update, WRKQ task patch/archive/restore). The CLI must expose `--if-match` and pass it through exactly.

If you want, I can also output this as a machine-readable command manifest (YAML/JSON) suitable for generating `commander`/`clap` scaffolding.