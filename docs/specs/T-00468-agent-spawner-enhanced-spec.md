# T-00468 - Enhanced Spec: Rex CLI Agent Spawner

Status: Proposal (enhanced spec for review/implementation)
Date: 2026-01-06

This document is self-contained. It includes all relevant project context and a refined, non-naive
specification for turning the `rex` CLI into a scriptable agent spawner with optional terminal
attachment and live streaming.

---

## 1) Context You Need (Project Architecture + Existing APIs)

### Repository context
- Repo: `~/projects/rex`
- Role: Control-plane + gateway + admin UI + CLI for the Rex agent system.
- CLI: `packages/cli` (`rex` command) uses `commander` and hits CP `/admin` APIs via `fetch`
  (`packages/cli/src/http.ts`).
- Control Plane (CP) HTTP API: `packages/control-plane/src/admin-router.ts`.
- Session/run types and events: `packages/shared/src/types.ts`, `packages/shared/src/events.ts`.
- Session event streaming (SSE): `packages/control-plane/src/session-events-sse.ts`.
- Ghostty terminal proxy API (CP): `packages/control-plane/src/terminal-router.ts` (mounted at
  `/api/terminal` in `packages/control-plane/src/index.ts`).

### CLI HTTP client behavior
File: `packages/cli/src/http.ts`
- Base URL: `CP_URL` env var or `http://127.0.0.1:18420` (dev default).
- Auth: `x-cp-token` header from `CP_TOKEN` env var.
- Errors: non-2xx throws with body text.

### CP detached/batch runs API (already implemented)
File: `packages/control-plane/src/admin-router.ts`
- `POST /admin/runs` creates a detached/batch run.
- Request schema (simplified, see `PostRunSchema` in `admin-router.ts`):
  ```json
  {
    "projectId": "rex-control-plane",
    "prompt": "...",
    "mode": "detached",
    "session": {
      "policy": "new" | "resume",
      "sessionId": "S-...",
      "backendKind": "agent-sdk-session",
      "model": "haiku" | "sonnet" | "opus" | "opus-4-5"
    },
    "maxTurns": 1,
    "metadata": { "origin": "batch", "...": "..." },
    "attachments": []
  }
  ```
- Response (immediate):
  ```json
  { "runId": "R-...", "sessionId": "S-...", "status": "queued" }
  ```
- Important: `metadata` values are strings only (z.record(z.string())).
- Detached runs bypass permission gating (auto-allow tools).
- Default backend for detached runs is `agent-sdk-session` (session-scoped Agent SDK backend).

### Run/session model and concurrency
Files: `packages/control-plane/src/run-manager.ts`, `packages/shared/src/types.ts`
- Runs are queued per session, not per project. The key is `(projectId, sessionId)`.
- Multiple sessions can run concurrently (parallel runs are possible if each run has its own session).
- `agent-sdk-session` backend creates one Agent SDK session per CP session.

### Run status + details
File: `packages/shared/src/types.ts`
- `RunStatus`: `queued | injecting | running | awaiting_permission | completed | failed | cancelled`.
- `GET /admin/runs/:runId` returns `RunDetail` (status, response, tool history, etc).

### Session event stream (SSE)
File: `packages/control-plane/src/session-events-sse.ts`
- Endpoint: `GET /admin/sessions/:sessionId/events/stream`
- Query params:
  - `mode=watch|attach` (default watch)
  - `runId=R-...` (for attach mode)
  - `token=...` (or `x-cp-token` header)
- SSE protocol:
  - First response: `event: ack` with `ControlPlaneSessionSubscribeAck` JSON.
  - Subsequent `data: { ... }` lines emit `ControlPlaneSessionEvent`.
  - Keepalive lines: `: keepalive`
- Event payloads and types: `packages/shared/src/events.ts` and `packages/shared/src/schemas/session-events.ts`.
  - Lifecycle: `run_queued`, `run_started`, `run_completed`, `run_failed`, `run_cancelled`
  - Streaming: `message_start`, `message_update` (text delta), `message_end`
  - Agent: `agent_start`, `agent_end`
  - Tool: `tool_execution_*`
  - Permission: `permission_*` (for detached runs these should not block)

### SDK session ID (for CLI resume)
Files: `packages/control-plane/src/run-manager.ts`, `packages/session-agent-sdk/src/*`
- Agent SDK emits SDK session ID; CP records it on session backend info.
- The `agent_end` event includes `sdkSessionId` when available.
- `GET /admin/sessions/:sessionId` returns `SessionRecord` with `backend.sessionId` (SDK session id).
- Useful for `clod --resume <sdkSessionId>` when attaching interactively.

### Ghostty terminal API (through CP)
File: `packages/control-plane/src/terminal-router.ts` (mounted at `/api/terminal`)
- `POST /api/terminal/new`: create window/tab.
- `POST /api/terminal/launch`: preferred; launches a terminal with a command preset.
- `POST /api/terminal/launch` request supports:
  - `projectId`, `cwd`, `location` (`window` or `tab`)
  - `tool.kind`: `clod | codex | shell`
  - `tool.command` when `shell`
  - `tool.resume`: `{ policy: "auto" | "force", sdkSessionId?: string }`
  - `prompt`, `keepOpen`, `title`, `statusbar`, `env`, etc.

### Project resolution
File: `packages/control-plane/src/admin-router.ts`
- `GET /admin/projects` returns project list with `projectId` and `rootDir`.
- CLI can map `--dir` to project by matching rootDir (best longest-prefix match).

---

## 2) Why the "Naive" Spec Is Insufficient

The original shaped approach (from T-00468) proposed:
- `rex spawn` calling `/admin/runs` with optional `--watch` opening Ghostty tabs.
- `rex watch` polling runs and streaming output.

Key issues:
1. Polling for watch is wasteful and loses streaming detail. CP already exposes SSE streams with
   structured events; polling only sees coarse run state and final output.
2. Ghostty integration is better via CP `/api/terminal/launch`. Direct tab creation ignores
   existing CP presets/statusbar handling and makes auth/permissions inconsistent.
3. No concurrency control or spawn grouping. For "tmux-style" orchestration you need grouping,
   throttling, and plan-driven runs, not just `--count`.
4. No path to project resolution strategy. The spec assumes `--project` always; real workflows use
   directories (`stackctl promote` scenario).
5. No durable mapping to SDK session IDs. Without capturing sdkSessionId, "attach interactive"
   becomes guessy or impossible.
6. No standardized output format for scripting. You want deterministic JSON/NDJSON outputs that
   include runId + sessionId + projectId + groupId.

---

## 3) Enhanced Design - Overview

Goal: Make `rex` a scriptable agent spawner that can:
- Spawn many detached runs (parallel) using CP `/admin/runs`.
- Group runs into a "batch" (group id).
- Optionally watch output (via SSE) or attach terminals (via Ghostty).
- Provide robust JSON outputs and machine-friendly semantics.

### High-level features
1. `rex spawn` creates one or many runs based on:
   - CLI options (`--project`, `--dir`, `--count`)
   - A plan file (JSON/YAML) describing multiple runs.
2. `rex watch` streams run events via SSE and renders output.
3. `rex attach` opens Ghostty tabs and runs `rex watch` (or optionally `clod --resume`).
4. Optional `--wait` to block until completion, with SSE or polling fallback.

---

## 4) CLI UX (Proposed)

### 4.1 `rex spawn`
```
rex spawn --project <id> --prompt "fix lint"
rex spawn --project <id> --prompt-file ./prompt.txt
rex spawn --project <id> --prompt "fix lint" --count 4
rex spawn --dir ~/projects/rex --prompt "commit and push"
rex spawn --dirs ~/projects/rex,~/projects/wrkq --prompt "commit and push"
rex spawn --plan ./spawn.json
rex spawn --plan ./spawn.json --watch        # watch in current terminal
rex spawn --plan ./spawn.json --attach       # open Ghostty tabs
rex spawn --plan ./spawn.json --wait --json  # block + JSON output
```

Key options (recommended):
- `--project <id>`: CP project id
- `--dir <path>` / `--dirs <a,b,c>`: project root(s) resolved via `/admin/projects`
- `--prompt <text>` / `--prompt-file <path>` / stdin (`-`)
- `--count <n>`: fan-out identical runs
- `--model <haiku|sonnet|opus|opus-4-5>` (per run)
- `--max-turns <n>`
- `--metadata <k=v,...>` (string values; auto-add `spawn_group_id`)
- `--plan <file>`: JSON/YAML manifest of runs (see below)
- `--watch`: stream output in current terminal (SSE)
- `--attach`: open Ghostty tabs (each running `rex watch <runId>`)
- `--interactive`: open `clod --resume` after sdkSessionId available
- `--wait`: block until all runs are in terminal state
- `--json` / `--ndjson`: structured output
- `--concurrency <n>`: throttles POST /admin/runs (client-side)

### 4.2 `rex watch`
```
rex watch <runId>
rex watch <runId> --json
rex watch <runId> --format=plain|json|ndjson
rex watch <runId> --attach        # open Ghostty tab running this watch
```
Behavior:
1. Resolve `runId` -> `sessionId` via `GET /admin/runs/:runId`.
2. Stream SSE at `/admin/sessions/:sessionId/events/stream?mode=attach&runId=<runId>`.
3. Render events:
   - `message_update` text deltas stream to stdout.
   - `tool_execution_*` optionally summarized.
4. Emit final status and exit code.

### 4.3 `rex attach`
```
rex attach <runId>
rex attach <runId> --interactive
```
`rex attach` is a convenience wrapper that calls `/api/terminal/launch` with a `shell` command
(`rex watch <runId>`) or, if `--interactive`, waits for sdkSessionId and launches `clod --resume`.

---

## 5) Spawn Plan File (Structured Input)

Allow a plan file so `stackctl promote` and other scripts can pass multiple runs precisely.

### Schema (JSON/YAML)
```json
{
  "groupId": "auto-or-user-specified",
  "defaults": {
    "model": "opus",
    "maxTurns": 1,
    "metadata": { "origin": "spawn" }
  },
  "runs": [
    {
      "projectId": "rex-control-plane",
      "prompt": "commit and push"
    },
    {
      "dir": "~/projects/wrkq",
      "promptFile": "./prompts/commit.txt"
    }
  ]
}
```

Rules:
- `projectId` or `dir` required per run.
- `prompt` or `promptFile` required per run.
- `defaults` merge into each run (CLI can also merge global flags).
- CLI should auto-generate `groupId` if missing and include in metadata:
  - `metadata.spawn_group_id = <groupId>`
  - `metadata.spawn_index = <0..n>`
- Metadata values must be strings.

---

## 6) Execution Flow (Detailed)

### 6.1 Resolve target runs
1. Read CLI args / plan file.
2. If `dir` specified:
   - Call `GET /admin/projects` to map path -> project.
   - Resolve realpath; match longest prefix of project.rootDir.
   - If no match: error or optionally `--auto-add` (future).
3. Expand `--count` -> N run entries (clone prompt).

### 6.2 Spawn runs
For each resolved run (respect `--concurrency`):
```json
POST /admin/runs
{
  "projectId": "...",
  "prompt": "...",
  "mode": "detached",
  "session": { "policy": "new", "model": "opus" },
  "maxTurns": 1,
  "metadata": {
    "origin": "spawn",
    "spawn_group_id": "<groupId>",
    "spawn_index": "0",
    "caller": "rex-cli"
  }
}
```
Capture per-run result:
```json
{
  "runId": "R-...",
  "sessionId": "S-...",
  "projectId": "...",
  "status": "queued"
}
```

### 6.3 Watch / attach
If `--watch`:
- For each run, call `rex watch <runId>` in current process (or multiplex).
- If multiple runs, prefix output lines with `[projectId/runId]` for clarity.

If `--attach`:
- For each run, call:
  ```json
  POST /api/terminal/launch
  {
    "projectId": "<projectId>",
    "location": "tab",
    "tool": { "kind": "shell", "command": "rex watch <runId>" },
    "title": { "mode": "custom", "text": "rex watch <shortRunId>" },
    "env": {
      "CP_URL": "...",
      "CP_TOKEN": "..."
    }
  }
  ```
- CP handles Ghostty tab creation; if Ghostty unavailable, return 503 and CLI should fall back to
  plain watch or print instructions.

If `--interactive`:
- Wait for sdkSessionId:
  - Listen for `agent_end` event which includes `sdkSessionId`, or
  - Poll `GET /admin/sessions/:sessionId` until `backend.sessionId` is present.
- Launch:
  ```json
  POST /api/terminal/launch
  {
    "projectId": "<projectId>",
    "location": "tab",
    "tool": {
      "kind": "clod",
      "resume": { "policy": "force", "sdkSessionId": "<sdkSessionId>" }
    },
    "title": { "mode": "custom", "text": "clod --resume <shortId>" }
  }
  ```

### 6.4 Wait semantics
If `--wait`:
- Use SSE to detect terminal events, or
- Fallback to polling `GET /admin/runs/:runId` (exponential backoff).
- Exit non-zero if any run ends `failed` or `cancelled` (unless `--ignore-fail`).

---

## 7) `rex watch` Output Formats

### Default (human)
Minimal terminal renderer:
- On `run_queued`: `queued (position N)`
- On `run_started`: `started`
- On `message_update`: stream text deltas (no extra newline)
- On `message_end`: newline
- On `tool_execution_start`: `> tool: <toolName> ...`
- On `run_completed`: summary + final output length

### JSON (`--json`)
Emit a single JSON object at end:
```json
{
  "runId": "R-...",
  "projectId": "...",
  "sessionId": "S-...",
  "status": "completed",
  "sdkSessionId": "sdk-...",
  "finalOutput": "..."
}
```

### NDJSON (`--ndjson`)
Stream events as one JSON per line:
```json
{"type":"event","runId":"R-...","event":{"type":"run_started",...}}
{"type":"message_delta","runId":"R-...","text":"..."}
{"type":"done","runId":"R-...","status":"completed"}
```

---

## 8) Implementation Notes (Where to Change)

### CLI files
- `packages/cli/src/index.ts`
  - Add commands: `spawn`, `watch`, `attach`.
  - Wire options -> handlers.
- New files:
  - `packages/cli/src/spawn.ts`
  - `packages/cli/src/watch.ts`
  - `packages/cli/src/attach.ts`
  - `packages/cli/src/sse.ts` (simple SSE parser)
  - `packages/cli/src/plan.ts` (plan file parsing + validation)

### SSE parsing approach (no new dependency)
Use `fetch` + readable stream:
1. `const res = await fetch(url, { headers: { 'x-cp-token': token } })`
2. Read stream chunks, split by `\n\n` boundaries.
3. Ignore `: keepalive` lines.
4. Parse `event:` and `data:` lines; JSON.parse data.

### Project resolution
- `GET /admin/projects` returns list with `rootDir`.
- Resolve `dir` to realpath; choose project with the longest matching rootDir prefix.

### Metadata constraints
- `POST /admin/runs` only allows string values in `metadata`.
- Convert non-string metadata values to JSON strings if necessary.

---

## 9) Testing Plan

### Unit tests
- Plan file parsing (JSON + YAML).
- Project resolution: multiple rootDirs, longest-prefix match.
- SSE parser: ack event, keepalive, data event parsing.

### Integration tests
- Spawn 2 runs against a local CP:
  - Assert `runId` + `sessionId` returned.
  - Assert runs appear in `GET /admin/runs`.
- Watch a run:
  - Subscribe to SSE and verify `run_started` and `run_completed` events arrive.
- Attach (optional/manual):
  - `POST /api/terminal/launch` returns `{ success: true }` when Ghostty is running.

---

## 10) Open Questions / Decisions

1. Should `rex spawn` support auto-creating projects from `--dir` (`rex space add`) if not found?
2. Should `--interactive` attach immediately or only after completion?
3. How should multiple watches render in a single terminal?
   - Prefix lines vs. a simple TUI.
4. Do we want to expose `session.policy=resume` in CLI now or later?

---

## 11) Summary of the Enhanced Approach

- Use existing CP APIs (`/admin/runs` + SSE session events) instead of polling.
- Use Ghostty via CP `/api/terminal/launch` (consistent auth/config) for attachments.
- Provide structured, scriptable outputs and plan file support.
- Respect session-based concurrency and surface `sdkSessionId` for interactive resume.

This design delivers a "tmux for agent execution" experience without adding new backend endpoints,
and aligns tightly with current Rex control-plane capabilities.
