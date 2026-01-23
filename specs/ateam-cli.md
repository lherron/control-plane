## Defaults and scoping

Yes: **by default, all project-scoped commands operate on `CP_PROJECT_ID`** (environment variable). The resolution order should be:

1) explicit `--project/-p`  
2) `CP_PROJECT_ID`  
3) persisted CLI context (optional; see `ateam ctx`)  
4) error (`projectId required`)

Commands that are inherently cross-project (e.g., `project list`) ignore `CP_PROJECT_ID` unless a filter is explicitly requested.

Output should remain **JSON by default** (stable keys, deterministic ordering). Streaming surfaces should emit **JSONL**.

---

## Entity model (updated)

A roster “member” is keyed by **`personaName`** (unique within a project). A member also has a **`roleName`** attribute, and **multiple personas may share the same `roleName`**. All CRUD and addressing uses `personaName`; grouping/filtering can use `roleName`.

Runs are executed **against a `personaName`**, not a `roleName`.

---

# Proposed `ateam` CLI surface (updated)

## Command tree

```text
ateam
  status
  ctx

  project
    list
    get [<projectId>]
    integrity [<projectId>]

  roster
    list
    get <personaName>
    set <personaName>
    delete <personaName>
    clear-session <personaName>
    pause <personaName>
    resume <personaName>
    export
    apply

  run
    ask <personaName>
    turn <personaName>
    list
    get <runId>
    status <runId>
    check <runId>
    wait <runId>
    cancel <runId>
    output <runId>
    follow <runId>
    events <runId>

  outputs
    list
    get <outputId>
    cat <outputId>

  chat
    sync
    agents
    send
    history
    watch

  claim
    list
    acquire
    release

  debug
    ledger
    config

  api
    request
```

---

## Globals (apply to all commands)

- `--url <baseUrl>` (default `CP_URL`)
- `--token <token>` (default `CP_TOKEN`)
- `--project, -p <projectId>` (overrides `CP_PROJECT_ID`)
- `--actor <actor>` (audit attribution; default `ATEAM_ACTOR` or `hannibbal`)
- `--format <json|jsonl|text|table>` (default `json`)
- `--view <summary|full>` (default `summary`; “full” only where supported)
- `--data <json|@file|->` (escape hatch; forward-compatible)
- `--quiet`, `--fail-with-body`

---

# Core

## `ateam status`
Connectivity + minimal server metadata.

- `ateam status`

Returns:
```json
{ "ok": true, "serverTime": "...", "version": "..." }
```

## `ateam ctx` (optional but useful when `CP_PROJECT_ID` isn’t set)
- `ateam ctx show`
- `ateam ctx use <projectId>`
- `ateam ctx clear`

---

# Projects (no `--wrkq`)

## `ateam project list`
Unscoped discovery.
- `ateam project list`

## `ateam project get [<projectId>]`
Defaults to `CP_PROJECT_ID` if omitted.
- `ateam project get`
- `ateam project get rex`

## `ateam project integrity [<projectId>]`
Fast “is this project sane to orchestrate?” check.
- `ateam project integrity`

---

# Roster (personaName is primary key)

### `ateam roster list`
Default: **summary** view optimized for orchestration triage.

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

### `ateam roster get <personaName>`
- `ateam roster get oracle-main`
- `ateam roster get oracle-main --view full`

### `ateam roster set <personaName>` (idempotent upsert)
Creates/updates by `personaName`. Because multiple personas can share role, **`--role` is required on create**, optional on update.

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

### `ateam roster delete <personaName>`
- `ateam roster delete oracle-debug --yes`

### `ateam roster clear-session <personaName>`
This stays high-value for orchestration resets.
- `ateam roster clear-session oracle-main --yes`

### `ateam roster pause|resume <personaName>`
- `ateam roster pause implementer-a`
- `ateam roster resume implementer-a`

### `ateam roster export`
Exports a normalized roster spec for backup/replication.
- `ateam roster export --out roster.rex.json`
- `ateam roster export` (stdout)

### `ateam roster apply`
Applies an exported spec (with a strict dry-run mode).
- `ateam roster apply --file roster.rex.json --dry-run`
- `ateam roster apply --file roster.rex.json`
- optional: `--prune` (delete personas not present in file; off by default)

---

# Runs (persona-scoped)

## `ateam run ask <personaName>`
“Ask” is oriented toward a single prompt → result, optionally waiting.

- `ateam run ask oracle-main --prompt "..." --wait`
- `ateam run ask oracle-main --prompt "..." --timeout-ms 60000`

Key options:
- `--prompt <text>` (required)
- `--kind <string>` (default `ask`)
- `--session-policy <new|resume-or-new>` (default `new` for `ask`)
- `--meta k=v` (repeatable)
- `--env k=v` (repeatable)
- `--attach-file <path>` / `--attach-url <url>` (repeatable)
- `--wait`, `--timeout-ms <n>`

Return (non-wait):
```json
{ "runId": "...", "status": "queued", "projectId": "rex", "personaName": "oracle-main", "sessionId": "..." }
```

## `ateam run turn <personaName>`
“Turn” is oriented toward continuing the persona’s ongoing session by default.

- `ateam run turn implementer-a --prompt "Continue from prior context..." --wait`

Differences vs `ask` (defaults):
- `--session-policy` default: `resume-or-new`

## `ateam run list`
Default: scoped to `CP_PROJECT_ID`. Provide explicit cross-project only as opt-in.

- `ateam run list`
- `ateam run list --status running --limit 20`
- `ateam run list --persona oracle-main`
- `ateam run list --all-projects --status running` (explicit; avoids accidental fanout)

## `ateam run get <runId>`
- `ateam run get <runId>`
- `ateam run get <runId> --view full`

## `ateam run status <runId>`
Ultra-minimal polling payload.
- `ateam run status <runId>`

## `ateam run check <runId>` (new)
Purpose: “give me confidence it’s alive” + “show me recent outputs”. It should return:

- authoritative run status (`queued/running/...`)
- **executor liveness** (heartbeat / last-seen / worker identity if available)
- **last X outputs** (summaries), default `X=5`

- `ateam run check <runId>`
- `ateam run check <runId> --last 20`

Return shape:
```json
{
  "runId": "...",
  "status": "running",
  "process": { "alive": true, "lastHeartbeatAt": 173..., "executorId": "exec-..." },
  "recentOutputs": [
    { "outputId": "out-1", "kind": "message", "createdAt": 173..., "summary": "..." }
  ]
}
```

## `ateam run wait <runId>`
- `ateam run wait <runId> --timeout-ms 60000`

## `ateam run cancel <runId>`
Interrupt/stop.
- `ateam run cancel <runId> --yes`

## `ateam run output <runId>`
Convenience “final result extractor”.
- `ateam run output <runId>` (JSON summary)
- `ateam run output <runId> --format text` (prints final output only)

## `ateam run follow <runId>` (stream; JSONL)
- `ateam run follow <runId>`
- `ateam run follow <runId> --render messages` (optional reduced stream)

## `ateam run events <runId>`
Non-stream snapshot of events with bounded limit.
- `ateam run events <runId> --limit 200`
- `ateam run events <runId> --types run_started,message_end,tool_end`

**Removed for now:** `run approve/deny` (future enhancement, not in current surface).

---

# Outputs (artifacts / results beyond final text)

## `ateam outputs list`
Scoped to project; filter by run/session/persona.
- `ateam outputs list --run <runId> --limit 50`
- `ateam outputs list --persona oracle-main --since <cursor>`

## `ateam outputs get <outputId>`
- `ateam outputs get out-...`

## `ateam outputs cat <outputId>`
- `ateam outputs cat out-... --out ./artifact.bin`
- `ateam outputs cat out-...` (stdout if text)

---

# Chat (required; backed by agentchat)

This is explicitly an **agentchat** surface; the CLI should treat agentchat as the transport and expose only what orchestration needs.

## `ateam chat sync`
Ensure roster personas are registered/linked in agentchat (idempotent).
- `ateam chat sync`

## `ateam chat agents`
List reachable agents/personas for the current project.
- `ateam chat agents`

## `ateam chat send`
Send a message to a persona (optionally triggering a run via your integration rules).

- `ateam chat send oracle-main --content "..."`  
- `ateam chat send implementer-a --content "..." --trigger-turn` (optional; if supported)

## `ateam chat history`
Fetch bounded history with a cursor for progressive disclosure.
- `ateam chat history oracle-main --limit 50`
- `ateam chat history oracle-main --since <cursor>`

## `ateam chat watch` (JSONL stream)
- `ateam chat watch`
- `ateam chat watch --since <cursor>`

---

# Claims (coordination primitive)

## `ateam claim acquire`
- `ateam claim acquire --key "repo:rex:/src/foo" --reason "implementing X" --ttl 900`
- optional: `--wait` (wait until acquired or timeout)

## `ateam claim release`
- `ateam claim release --key "repo:rex:/src/foo"`

## `ateam claim list`
- `ateam claim list`

---

# Debug + API escape hatches (advanced, intentionally cordoned)

## `ateam debug ledger`
- `ateam debug ledger tail --tail 200`
- `ateam debug ledger tail --run <runId> --tail 200`
- `ateam debug ledger tail --persona oracle-main --tail 200`

## `ateam debug config show`
Shows resolved config (url/token presence redacted, project resolution, defaults).
- `ateam debug config show`

## `ateam api request <METHOD> <PATH>`
Forward-compatible “raw” request tool; keep it intentionally verbose/explicit.
- `ateam api request GET /v1/projects/$CP_PROJECT_ID/roster`
- `ateam api request POST /v1/runs --data @payload.json`

---

## Progressive disclosure, concretely

Roster: `roster list` (summary) → `roster get --view full` (only when needed) → `roster clear-session/pause/resume`.

Runs: `run ask/turn` → `run status` (cheap polling) → `run check` (liveness + recent outputs) → `run follow` / `run events` (deep dive) → `outputs list/cat` (artifacts) → `run cancel` (control).

If you want one additional “small but high-leverage” capability consistent with this philosophy, it would be `ateam roster list --stuck` (synthetic filter: awaiting output heartbeat / long-running without progress), but it’s optional given `run check` + `run list --status running`.
