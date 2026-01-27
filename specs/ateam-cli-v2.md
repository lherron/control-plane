# ateam CLI v2 Specification

- **Slug:** ateam-cli-v2
- **Version:** 0.1.0
- **Rev:** 33

## Overview

Complete specification for the ateam CLI surface - a command-line interface for orchestrating AI agent teams via the Control Plane.

## Command Tree

```text
ateam
  status                         # connectivity + server metadata
  ctx                            # manage default project context

  project
    list                         # discover all projects
    get [<projectId>]            # fetch project details
    integrity [<projectId>]      # sanity check for orchestration

  roster
    list                         # list members (summary view)
    get <personaName>            # fetch member details
    set <personaName>            # create or update member (upsert)
    delete <personaName>         # remove member
    clear-session <personaName>  # start fresh session
    pause <personaName>          # pause member
    resume <personaName>         # resume member
    export                       # export roster spec
    apply                        # apply roster spec

  run
    turn <personaName>           # execute prompt (new or continue)
    list                         # list runs
    get <runId>                  # fetch run details
    status <runId>               # minimal polling payload
    check <runId>                # liveness + recent outputs
    wait <runId>                 # block until complete
    cancel <runId>               # interrupt run
    output <runId>               # extract final result
    follow <runId>               # stream events (JSONL)
    events <runId>               # snapshot of events

  outputs
    list                         # list outputs/artifacts
    get <outputId>               # fetch output metadata
    cat <outputId>               # stream output content

  chat
    sync                         # sync roster to agentchat
    agents                       # list reachable agents
    send                         # send message to persona
    history                      # fetch chat history
    watch                        # stream messages (JSONL)

  claim
    list                         # list active claims
    acquire                      # acquire coordination lock
    release                      # release coordination lock

  debug
    ledger                       # tail event ledger
    config                       # show resolved config

  api
    request                      # raw API escape hatch
```

## Defaults and Scoping

By default, all project-scoped commands operate on `CP_PROJECT_ID` (environment variable). Resolution order:
1. explicit `--project/-p`
2. `CP_PROJECT_ID`
3. persisted CLI context (optional; see `ateam ctx`)
4. error (`projectId required`)

Commands that are inherently cross-project (e.g., `project list`) ignore `CP_PROJECT_ID` unless a filter is explicitly requested.

Output should remain **JSON by default** (stable keys, deterministic ordering). Streaming surfaces should emit **JSONL**.

## Entity Model

A roster "member" is keyed by **`personaName`** (unique within a project). A member also has a **`roleName`** attribute, and **multiple personas may share the same `roleName`**. All CRUD and addressing uses `personaName`; grouping/filtering can use `roleName`.

Runs are executed **against a `personaName`**, not a `roleName`.

## Goals (goals)

- **[draft]** Unified CLI for Control Plane orchestration
  Provide a single `ateam` command for all orchestration tasks: status, projects, roster management, runs, outputs, chat, claims, and debugging.

- **[draft]** Progressive disclosure design
  Surface simple commands first, reveal complexity only when needed:
  - Roster: `roster list` (summary) → `roster get --view full` → `roster clear-session/pause/resume`
  - Runs: `run ask/turn` → `run status` (cheap polling) → `run check` (liveness + recent outputs) → `run follow` / `run events` (deep dive) → `outputs list/cat` (artifacts) → `run cancel` (control)

- **[draft]** Consistent JSON-first output
  Default to JSON output with stable keys and deterministic ordering. Streaming surfaces emit JSONL. Support `--format <json|jsonl|text|table>` for flexibility.

- **[draft]** PersonaName as primary key for roster operations
  Use `personaName` (unique within project) as the primary key for all roster CRUD and addressing. `roleName` is an attribute for grouping/filtering.

## Non-Goals (non-goals)

_No items._

## Features (features)

- **[draft]** Global flags for all commands
  All commands support:
  - `--help` (show command usage and options)
  - `--url <baseUrl>` (default `CP_URL`)
  - `--token <token>` (default `CP_TOKEN`)
  - `--project, -p <projectId>` (overrides `CP_PROJECT_ID`)
  - `--actor <actor>` (audit attribution; default `ATEAM_ACTOR` or `hannibbal`)
  - `--format <json|jsonl|text|table>` (default `json`)
  - `--view <summary|full>` (default `summary`; "full" only where supported)
  - `--data <json|@file|->` (escape hatch; forward-compatible)
  - `--quiet`, `--fail-with-body`

- **[draft]** Core: ateam status
  **Route:** `GET /admin/status`
  
  Connectivity + minimal server metadata.
  
  Usage: `ateam status`
  
  Returns:
  ```json
  { "ok": true, "serverTime": "...", "version": "...", "uptime": ... }
  ```

- **[draft]** Core: ateam ctx (context management)
  **Route:** None (local CLI state)
  
  Context is stored locally in `~/.ateam/context.json`, not via API.
  
  Commands:
  - `ateam ctx show` - Show current context: resolved projectId, source (env/persisted/none), CP_URL, token presence (redacted), actor
  - `ateam ctx use <projectId>` - Set default project (persists to ~/.ateam/context.json)
  - `ateam ctx clear` - Clear saved context

- **[draft]** Project commands
  **Route:** `GET /admin/projects`
  
  Unscoped project discovery and inspection.
  
  Commands:
  - `ateam project list` - Unscoped discovery. Returns: projectId, title, createdAt, memberCount, activeRunCount
  - `ateam project get [<projectId>]` - `GET /admin/projects/:projectId`. Returns full project config including roster summary, session counts, run stats
  - `ateam project integrity [<projectId>]` - `GET /admin/projects/:projectId/integrity`. Validates: roster member configs, harness availability, backend connectivity

- **[draft]** Roster: list and get
  **Route:** `GET /admin/projects/:projectId/roster`
  
  **`ateam roster list`** - Default: summary view optimized for orchestration triage.
  - `ateam roster list`
  - `ateam roster list --role oracle`
  - `ateam roster list --state active`
  - `ateam roster list --view full`
  
  Return (summary shape):
  ```json
  {
    "projectId": "rex",
    "members": [
      {
        "personaName": "oracle-main",
        "roleName": "oracle",
        "memberId": "rm-...",
        "state": "active",
        "session": { "activeSessionId": "...", "status": "active", "lastActivityAt": 173... },
        "run": { "activeRunId": "...", "status": "running", "lastHeartbeatAt": 173... }
      }
    ]
  }
  ```
  
  **`ateam roster get <personaName>`**
  - `ateam roster get oracle-main`
  - `ateam roster get oracle-main --view full`

- **[draft]** Roster: set (idempotent upsert)
  **Route:** `PUT /admin/projects/:projectId/roster/roles/:roleName`
  
  Creates/updates by `personaName`. Because multiple personas can share role, **`--role` is required on create**, optional on update.
  
  Examples:
  - `ateam roster set oracle-main --role oracle --model <modelId> --state active`
  - `ateam roster set oracle-debug --role oracle --persona-file @oracle_debug.md`
  - `ateam roster set implementer-a --state paused`
  - `ateam roster set reviewer-1 --data @reviewer.json`
  
  Recommended typed flags (keep small; everything else via `--data`):
  - `--role <roleName>`
  - `--model <modelId>`
  - `--backend <asp|mock|playback>`
  - `--harness <harnessId>`
  - `--state <active|paused|retired>`
  - `--persona-file <@file|->` (or `--persona-text <string>` if you want both)
  
  Return:
  ```json
  { "created": true, "member": { "personaName": "oracle-main", "roleName": "oracle", "state": "active" } }
  ```

- **[draft]** Roster: delete, clear-session, pause, resume
  **Routes:**
  - Delete: `DELETE /admin/projects/:projectId/roster/roles/:roleName`
  - Clear session: `DELETE /admin/projects/:projectId/roster/roles/:roleName/session`
  - Pause/Resume: `PUT /admin/projects/:projectId/roster/roles/:roleName` (with `state` field)
  
  **`ateam roster delete <personaName>`**
  - `ateam roster delete oracle-debug --yes`
  
  **`ateam roster clear-session <personaName>`** - Starts a new session for the persona; does not delete history, just ensures the next run begins fresh.
  - `ateam roster clear-session oracle-main --yes`
  
  **`ateam roster pause|resume <personaName>`**
  - `ateam roster pause implementer-a`
  - `ateam roster resume implementer-a`

- **[draft]** Roster: export and apply
  **Route:** `GET /admin/projects/:projectId/roster` (export), no direct apply route (client-side diffing)
  
  **`ateam roster export`** - Exports a normalized roster spec for backup/replication.
  - `ateam roster export --out roster.rex.json`
  - `ateam roster export` (stdout)
  
  **`ateam roster apply`** - Applies an exported spec (with a strict dry-run mode). CLI performs diffing and issues individual PUT/DELETE calls.
  - `ateam roster apply --file roster.rex.json --dry-run`
  - `ateam roster apply --file roster.rex.json`
  - optional: `--prune` (delete personas not present in file; off by default)

- **[draft]** Run: turn (primary run command)
  **Route:** `POST /admin/projects/:projectId/roster/roles/:roleName/turn`
  
  **`ateam run turn`** is the primary command for executing prompts against a persona. Supports both new sessions and continuing existing ones.
  
  Examples:
  - `ateam run turn oracle-main --prompt "..." --wait`
  - `ateam run turn oracle-main --prompt "..." --session-policy new` (force new session)
  - `ateam run turn implementer-a --prompt "Continue from prior context..." --wait`
  - `ateam run turn oracle-main --prompt "..." --timeout-ms 60000`
  
  Key options:
  - `--prompt <text>` (required)
  - `--kind <string>` (default `turn`)
  - `--session-policy <new|resume-or-new>` (default `resume-or-new`)
  - `--meta k=v` (repeatable)
  - `--env k=v` (repeatable)
  - `--attach-file <path>` / `--attach-url <url>` (repeatable)
  - `--wait`, `--timeout-ms <n>`
  
  Return (non-wait):
  ```json
  { "runId": "...", "status": "queued", "projectId": "rex", "personaName": "oracle-main", "sessionId": "..." }
  ```

- **[draft]** Run: list and get
  **Route:** `GET /admin/runs`
  
  **`ateam run list`** - Default: scoped to `CP_PROJECT_ID`. Provide explicit cross-project only as opt-in.
  - `ateam run list`
  - `ateam run list --status running --limit 20`
  - `ateam run list --persona oracle-main`
  - `ateam run list --all-projects --status running` (explicit; avoids accidental fanout)
  
  Query params: `status`, `projectId`, `sessionId`, `parentRunId`, `limit`
  
  **`ateam run get <runId>`** - `GET /admin/runs/:runId`
  - `ateam run get <runId>`
  - `ateam run get <runId> --view full`

- **[draft]** Run: status (minimal polling)
  **Route:** `GET /admin/runs/:runId`
  
  Ultra-minimal polling payload for tight loops.
  
  Usage: `ateam run status <runId>`
  
  Returns only:
  - `runId`
  - `status` (queued/running/completed/failed/cancelled)
  - `updatedAt`
  
  No executor info, no outputs, no events. Use `run check` for liveness details.

- **[draft]** Run: check (liveness + recent outputs)
  **Route:** `GET /admin/runs/:runId` (with additional output fetching)
  
  Purpose: "give me confidence it is alive" + "show me recent outputs".
  
  Checks:
  - **Run status**: authoritative state (queued/running/completed/failed/cancelled)
  - **Executor liveness**: `lastHeartbeatAt` timestamp from run record, time since last heartbeat, whether heartbeat is stale (>30s)
  - **Process health**: whether the executor process is responsive
  - **Recent outputs**: last X output summaries (default X=5) via `GET /admin/session-outputs?sessionId=...&limit=5`
  
  Examples:
  - `ateam run check <runId>`
  - `ateam run check <runId> --last 20`
  
  Return shape:
  ```json
  {
    "runId": "...",
    "status": "running",
    "executor": {
      "executorId": "exec-...",
      "alive": true,
      "lastHeartbeatAt": 1731234567890,
      "heartbeatAgeMs": 1234,
      "stale": false
    },
    "recentOutputs": [
      { "outputId": "out-1", "kind": "message", "createdAt": 173..., "summary": "..." }
    ]
  }
  ```

- **[draft]** Run: wait, cancel, output
  **Routes:**
  - Wait: `GET /admin/runs/:runId/wait`
  - Cancel: `POST /admin/runs/:runId/cancel`
  - Output: `GET /admin/session-outputs/:outputId`
  
  **`ateam run wait <runId>`**
  - `ateam run wait <runId> --timeout-ms 60000`
  - Server supports up to 300s timeout via `?timeoutMs=` query param
  
  **`ateam run cancel <runId>`** - Interrupt/stop.
  - `ateam run cancel <runId> --yes`
  
  **`ateam run output <runId>`** - Convenience "final result extractor".
  - `ateam run output <runId>` (JSON summary)
  - `ateam run output <runId> --format text` (prints final output only)

- **[draft]** Run: follow and events (streaming/snapshots)
  **Routes:**
  - Follow: `GET /admin/sessions/:sessionId/events/stream` (SSE)
  - Events: `GET /admin/runs/:runId/events`
  
  **`ateam run follow <runId>`** (stream; JSONL) - Connects to SSE stream for real-time events.
  - `ateam run follow <runId>`
  - `ateam run follow <runId> --render messages` (optional reduced stream)
  
  **`ateam run events <runId>`** - Non-stream snapshot of events with bounded limit.
  - `ateam run events <runId> --limit 200`
  - `ateam run events <runId> --types run_started,message_end,tool_end`
  
  Query params: `types` (comma-separated), `limit` (default 100, max 1000), `offset`
  
  **Note:** `run approve/deny` removed for now (future enhancement, not in current surface).

- **[draft]** Outputs commands (artifacts/results)
  **Route:** `GET /admin/session-outputs`
  
  Outputs are artifacts produced during runs: tool results, generated files, structured data, etc. They are stored in the Control Plane session-outputs store (keyed by outputId) and associated with a session.
  
  **`ateam outputs list`** - Scoped to project; filter by run/session/persona.
  - `ateam outputs list --run <runId> --limit 50`
  - `ateam outputs list --persona oracle-main --since <cursor>`
  
  Query params: `sessionId`, `kind`, `limit`
  Returns: outputId, kind, createdAt, size, mimeType
  
  **`ateam outputs get <outputId>`** - `GET /admin/session-outputs/:outputId`. Fetch output metadata (not content).
  - `ateam outputs get out-...`
  
  Returns: full metadata including storage location, checksums
  
  **`ateam outputs cat <outputId>`** - `GET /admin/session-outputs/:outputId/content`. Stream output content from storage.
  - `ateam outputs cat out-... --out ./artifact.bin`
  - `ateam outputs cat out-...` (stdout if text)

- **[draft]** Chat commands (agentchat integration)
  **Route:** `GET/POST /admin/projects/:projectId/agentchat/*`
  
  This is explicitly an **agentchat** surface; the CLI treats agentchat as the transport and exposes only what orchestration needs.
  
  **`ateam chat sync`** - `POST /admin/projects/:projectId/agentchat/sync`. Ensure roster personas are registered/linked in agentchat (idempotent).
  - `ateam chat sync`
  
  **`ateam chat agents`** - `GET /admin/projects/:projectId/agentchat/agents`. List reachable agents/personas for the current project.
  - `ateam chat agents`
  
  **`ateam chat send`** - `POST /admin/projects/:projectId/agentchat/messages`. Send a message to a persona.
  - `ateam chat send oracle-main --content "..."`
  - `ateam chat send implementer-a --content "..." --trigger-turn` (optional; if supported)
  
  Body: `{ content, kind?, toAgent?, fromAgent?, toPersona?, fromPersona?, triggerTurn?, meta? }`
  
  **`ateam chat history`** - `GET /admin/projects/:projectId/agentchat/messages`. Fetch bounded history with cursor.
  - `ateam chat history oracle-main --limit 50`
  - `ateam chat history oracle-main --since <cursor>`
  
  Query params: `limit`, `after`, `kind`
  
  **`ateam chat watch`** - No dedicated SSE endpoint currently; may need to poll or use session events stream.
  - `ateam chat watch`
  - `ateam chat watch --since <cursor>`

- **[draft]** Claim commands (coordination primitive)
  **Route:** `GET/POST/DELETE /admin/projects/:projectId/agentchat/claims`
  
  **`ateam claim acquire`** - `POST /admin/projects/:projectId/agentchat/claims`
  - `ateam claim acquire --key "repo:rex:/src/foo" --reason "implementing X" --ttl <seconds>` (ttl required)
  - optional: `--wait` (wait until acquired or timeout)
  
  Body: `{ path, scope: "file"|"directory", agentId, ttl (ms), note?, force? }`
  
  **`ateam claim release`** - `DELETE /admin/projects/:projectId/agentchat/claims?path=...`
  - `ateam claim release --key "repo:rex:/src/foo"`
  
  **`ateam claim list`** - `GET /admin/projects/:projectId/agentchat/claims`
  - `ateam claim list`
  
  Returns: `{ claims: [...], channel, count }` (filters out expired claims)

- **[draft]** Debug commands (advanced, intentionally cordoned)
  **Routes:**
  - Ledger: `GET /debug/ledger`
  - Config: None (CLI-side aggregation)
  
  **`ateam debug ledger`** - `GET /debug/ledger?tail=N`
  - `ateam debug ledger tail --tail 200`
  - `ateam debug ledger tail --run <runId> --tail 200` (client-side filtering)
  - `ateam debug ledger tail --persona oracle-main --tail 200` (client-side filtering)
  
  **`ateam debug config show`** - Shows resolved config (url/token presence redacted, project resolution, defaults). Aggregates from:
  - Local context (~/.ateam/context.json)
  - Environment variables (CP_URL, CP_TOKEN, CP_PROJECT_ID, ATEAM_ACTOR)
  - `GET /admin/status` for server info
  
  - `ateam debug config show`

- **[draft]** API escape hatch
  **Route:** Any `/admin/*` endpoint
  
  **`ateam api request <METHOD> <PATH>`** - Forward-compatible "raw" request tool; keep it intentionally verbose/explicit.
  - `ateam api request GET /admin/projects/$CP_PROJECT_ID/roster`
  - `ateam api request POST /admin/runs --data @payload.json`
  
  Supports all HTTP methods. Path is relative to base URL. Use `--data` for request body.

## Constraints (constraints)

- **[draft]** JSON default output with deterministic ordering
  Output should remain JSON by default with stable keys and deterministic ordering. Only streaming surfaces (follow, watch) emit JSONL.

- **[draft]** Project scoping via CP_PROJECT_ID environment variable
  Resolution order must be:
  1. explicit `--project/-p`
  2. `CP_PROJECT_ID`
  3. persisted CLI context (optional; see `ateam ctx`)
  4. error (`projectId required`)

- **[draft]** Cross-project commands must be explicit
  Commands that are inherently cross-project (e.g., `project list`) ignore `CP_PROJECT_ID` unless a filter is explicitly requested. Cross-project run listing requires explicit `--all-projects` flag to avoid accidental fanout.

- **[draft]** Minimal typed flags for roster set
  Keep typed flags small for `roster set`; everything else via `--data`:
  - `--role <roleName>`
  - `--model <modelId>`
  - `--backend <asp|mock|playback>`
  - `--harness <harnessId>`
  - `--state <active|paused|retired>`
  - `--persona-file <@file|->`

## Open Questions (open-questions)

_No items._
