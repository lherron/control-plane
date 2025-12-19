# LOGGING_PLAN.md — Unified Logging for tmux + Agents SDK backends

This repo currently has three “logging-ish” streams:

1) **Control Plane console logs** (`console.log` scattered)
2) **In-memory ledger** (`Ledger.append(...)`), visible via `/debug/ledger`
3) **Claude Code hook log** (`REX_LOG_DIR/hooks.log`) written by `packages/hooks-bin`

With the new **Agents SDK** session backend, we should make logging **backend-agnostic**, so tmux
hooks and agents-sdk hooks produce the same event taxonomy, correlation fields, and retention story.

---

## 1) Goals

- **One structured log schema** across CP, gateways, hooks, and session backends.
- **Easy correlation** by `projectId`, `runId`, `sessionId`, `toolUseId`, and permission `requestId`.
- **Two tiers of detail**:
  - **Ledger**: short summaries (safe for UI/debug pages)
  - **JSONL logs**: high fidelity (tool input/output, SDK message stream), with truncation/redaction
- **Safe-by-default**: redact sensitive data unless explicitly enabled.
- **No breaking changes** to Gateway ↔ CP protocol; logging is internal.

Non-goals (initially):
- Centralized log aggregation/ELK; keep it local JSONL + stdout
- Full transcript persistence (Claude Code already writes transcripts)

---

## 2) Proposed log event schema

All structured logs (stdout and/or JSONL files) share this shape:

```ts
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEvent {
	ts: number; // epoch ms
	level: LogLevel;
	component:
		| 'control-plane'
		| 'gateway-discord'
		| 'hooks-bin'
		| 'hooks-runtime'
		| 'session-tmux-claude'
		| 'session-agents-sdk'
		| 'sidecar'
		| 'cli';

	event: string; // stable event key, e.g. "run.state", "perm.request"
	message?: string; // short human summary (optional)

	trace?: {
		projectId?: string;
		runId?: string;
		gatewayId?: string;
		uiId?: string;
		sessionId?: string; // Claude Code session_id
		toolUseId?: string; // Claude tool_use_id
		hookEventName?: string; // PreToolUse/PostToolUse/PermissionRequest/...
		requestId?: string; // PermissionManager short request id
	};

	data?: Record<string, unknown>; // structured payload (already redacted/truncated)
	err?: { name?: string; message: string; stack?: string };
}
```

Rules:
- `event` values are **stable** keys used for searching/alerts.
- `message` is for humans; `data` is for machines.
- `data` must be **safe** under the default redaction policy.

---

## 3) Event taxonomy (what we log)

### 3.1 Control Plane core

- `cp.start` / `cp.listening` / `cp.health`
- `run.enqueue` (gateway input accepted)
- `run.state` (queued → injecting → running → awaiting_permission → completed/failed/cancelled)
- `run.complete` (with stop reason + duration)
- `session.start` / `session.restart` / `session.status`
- `perm.request` / `perm.decision` / `perm.timeout`

### 3.2 Gateway adapter (Discord)

- `gw.connect` / `gw.disconnect`
- `gw.input` (message → NormalizedInput)
- `gw.action` (button clicks)
- `gw.render` / `gw.delete` (render frames and cleanup)

### 3.3 Hook ingestion (tmux backend path)

- `hook.event` (PreToolUse/PostToolUse/Notification/Stop/SessionStart/SessionEnd/SubagentStop)
- `hook.permission.request` / `hook.permission.decision`

These are currently represented in the ledger; the plan is to also emit them as structured logs.

### 3.4 Agents SDK backend path

Agents SDK gives two streams:

- **SDK messages**:
  - `sdk.message.system`
  - `sdk.message.assistant` (optionally: delta vs final if available)
  - `sdk.message.result` (duration/cost)
- **SDK hooks** mapped into the same hook taxonomy:
  - `hook.event` with `hookEventName=PreToolUse|PostToolUse|...`
  - `hook.permission.request` / `hook.permission.decision`

Key design choice:
- Normalize agents-sdk hook callbacks into the **same “hook payload shape”** we already process in
  `RunManager.onHookEvent()` and `PermissionManager.requestDecision()` so the CP stays consistent.

---

## 4) Sinks (where logs go)

We should support multiple sinks concurrently.

### 4.1 In-memory ledger (existing)

- Purpose: power `/debug/ledger` + UI troubleshooting.
- Keep it **small** and **summary-only** (no large tool outputs).
- Continue using `Ledger.append(...)` as the canonical “user-facing audit trail”.

### 4.2 Structured logs to stdout

- Purpose: local dev visibility, systemd/docker capture.
- Format: one JSON object per line (JSONL) using the `LogEvent` schema.
- Optionally add a “pretty” formatter for humans, but JSON should be the default for automation.

### 4.3 File sink (new)

Write JSONL to `REX_LOG_DIR` (default `~/.rex/logs`), partitioned by component and project:

```
~/.rex/logs/
  control-plane/2025-12-18.jsonl
  gateway-discord/discord-main/2025-12-18.jsonl
  hooks/2025-12-18.jsonl
  session-agents-sdk/<projectId>/2025-12-18.jsonl
```

Rotation & retention:
- Rotate daily (simple, no external deps).
- Retain `REX_LOG_RETENTION_DAYS` (default 7).

---

## 5) Redaction, truncation, and privacy

Logging must be safe-by-default because tool inputs/outputs can contain:
- file contents
- API keys
- tokens
- private user text from Discord/Slack

### 5.1 Default behavior (recommended)

- `REX_LOG_SENSITIVE=0` (default)
  - prompts and tool input/output are **summarized** and **truncated**
  - secrets are redacted using a conservative heuristic
- `REX_LOG_MAX_CHARS=2000` (default) for any single string field inside `data`

### 5.2 Opt-in sensitive logging

- `REX_LOG_SENSITIVE=1`
  - log full prompt/tool payloads (still size-limited to avoid runaway files)
  - intended for short-lived local debugging only

### 5.3 Redaction strategy

- Always redact:
  - `REX_TOKEN`, `DISCORD_TOKEN`, `ANTHROPIC_API_KEY`, any `Authorization` header, etc.
- Apply a “best effort” scrubber to any string payload:
  - replace obvious key patterns (`sk-...`, `xoxb-...`, `Bearer ...`, etc.) with `[REDACTED]`
- Never log raw file contents unless `REX_LOG_SENSITIVE=1`.

---

## 6) Correlation model (how to stitch events)

Required correlation fields by source:

- **Gateway input → Run**
  - `trace.projectId`
  - `trace.runId` (generated by RunManager)
  - `trace.gatewayId`, `trace.uiId`
- **Hook/tool lifecycle**
  - `trace.sessionId` (Claude Code `session_id`)
  - `trace.toolUseId` (Claude Code `tool_use_id`)
  - `trace.hookEventName`
- **Permission lifecycle**
  - `trace.requestId` (PermissionManager short id)
  - plus `toolUseId` if available

Agents SDK note:
- Prefer to capture `session_id` from SDK hook inputs and store it in `SessionObserver` just like
  the tmux hook path does today.

---

## 7) Implementation plan (code changes)

### 7.1 Add a small logging module

Create `packages/shared/src/logging.ts` (or a new `@rex/logging` package) with:

- `createLogger({ component, logDir, level, sinks })`
- `logger.log(event: LogEvent)`
- helper utilities:
  - `asError(error: unknown) -> LogEvent['err']`
  - `truncate(value, maxChars)`
  - `redactDeep(value)`

### 7.2 Emit logs from CP using the new logger

In `@rex/control-plane`:
- replace ad-hoc `console.log` with `logger.info({ event: ..., ... })`
- log key state transitions (`run.state`, `perm.*`, `session.*`)
- keep `Ledger.append(...)` unchanged, but align ledger keys with the same taxonomy

### 7.3 Update hooks-bin to use the same schema

In `packages/hooks-bin/src/index.ts`:
- keep the ability to write to file, but write `LogEvent` JSONL rather than bespoke objects
- include `trace` fields (`sessionId`, `toolUseId`, `hookEventName`, best projectId if resolvable)

### 7.4 Agents SDK backend logging

In `@rex/session-agents-sdk` (new package):
- log SDK messages (`sdk.message.*`) with truncation
- log hooks mapped into the same hook taxonomy (`hook.event`, `hook.permission.*`)
- log subprocess lifecycle (`session.start`, `session.restart`, `session.exit`)

---

## 8) Configuration (env vars)

Global:
- `REX_LOG_LEVEL=debug|info|warn|error` (default: `info`)
- `REX_LOG_DIR=~/.rex/logs` (default if unset)
- `REX_LOG_RETENTION_DAYS=7`
- `REX_LOG_MAX_CHARS=2000`
- `REX_LOG_SENSITIVE=0|1` (default: `0`)

Per-component overrides (optional):
- `REX_CP_LOG_LEVEL=...`
- `REX_GW_LOG_LEVEL=...`
- `REX_HOOK_LOG_LEVEL=...`

---

## 9) Verification checklist

- Logs are emitted for:
  - enqueue → running → tool events → completion
  - permission request → approve/deny
  - restart/status commands
- Logs contain correlation keys (`projectId`, `runId`, `sessionId`, `toolUseId`) when available.
- Default mode does not leak secrets or large file contents.
- File sink rotates daily and respects retention.

