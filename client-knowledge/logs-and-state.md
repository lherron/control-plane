# Logs, State, and Log-Related Config

This is the authoritative list of log outputs, log dirs, and state dirs used by
**Control Plane (CP)** and the **pi backend** in this repo.

## 1) Control Plane (CP) logging

### Where logs go
- **STDOUT** by default (JSON lines or pretty text).
- **File logs** only if `REX_LOG_DIR` is set.
  - Files are JSONL with daily rotation: `REX_LOG_DIR/<component>/YYYY-MM-DD.jsonl`.
  - Components include: `control-plane`, `gateway-core`, `gateway-discord`, `hooks-bin`,
    `hooks-runtime`, `session-agent-sdk`, `sidecar`, `cli`.
  - If you want the default path, set `REX_LOG_DIR=~/.rex/logs` explicitly.

### Log-related env vars
- `REX_LOG_DIR` -- enable file logs (see above).
- `REX_LOG_LEVEL` -- `debug|info|warn|error` (default: `info`).
- `REX_LOG_PRETTY=1` -- pretty stdout logs (file logs stay JSONL).
- `REX_LOG_SENSITIVE=1` -- log full payloads (still redacts secrets).
- `REX_LOG_MAX_CHARS` -- truncation limit for string fields (default 2000).
- `REX_LOG_RETENTION_DAYS` -- JSONL retention for file sink (default 7).

### CP auth + host
- `REX_CP_HOST` / `REX_CP_PORT` -- CP bind host/port (defaults `127.0.0.1:7420`).
- `REX_TOKEN` -- auth token for WS + REST (header `x-rex-token`).

### In-memory ledger (recent activity)
- Ring buffer of recent events (`REX_LEDGER_SIZE`, default 2000).
- Read via `GET /debug/ledger?tail=200` or `rex tail-ledger`.
- Dump to file via `POST /debug/ledger/dump` -> writes `REX_STATE_DIR/ledger-<ts>.jsonl`.

## 2) Control Plane state directory

`REX_STATE_DIR` default: `~/.rex/state`

Files/subdirs used today:
- `projects.json` -- project configs.
- `bindings.json` -- gateway bindings.
- `runs/index.json` + `runs/<runId>.json` -- run history (only if enabled).
- `recordings/index.json` + `recordings/<recordingId>/{meta.json,events.jsonl}` -- hook recordings.
- `media/<id>.bin` + `media/<id>.json` -- stored media blobs.

Notes:
- **Run history** can be disabled: `REX_RUN_HISTORY_ENABLED=0`.
- `REX_RUN_HISTORY_MAX_RUNS` caps persisted runs (default 5000).
- Session metadata is persisted in `sessions/index.json`.
  - A per-session `events.jsonl` is **not currently written** by CP.

## 3) hooks-bin logging

`hooks-bin` must not write to stdout (stdout is reserved for decision output).
It writes file logs **only if** one of these is set:
- `REX_LOG_DIR` or `REX_HOOK_LOG_DIR`.

## 4) pi backend persistence + logs

### pi session JSONL files
pi runs **in-process** inside CP, but uses the pi-coding-agent SessionManager for
session persistence when `persistSessions` is true.

Default locations (pi-coding-agent):
- Agent dir: `~/.pi/agent` (override via `PI_CODING_AGENT_DIR`).
- Sessions: `<agentDir>/sessions/--<cwd-sanitized>--/<timestamp>_<sessionId>.jsonl`.

How CP influences pi session file paths:
- When CP has a `SessionRecord`, it passes a **custom session path**:
  `REX_STATE_DIR/pi/<projectId>/<sessionId>`.
- That path is used as the **"cwd" key** by SessionManager (not as a direct file path),
  so the JSONL file still lands under `<agentDir>/sessions/--...--/`.

If `persistSessions=false`, no JSONL session files are created.

### pi debug log (if enabled by pi)
- pi-coding-agent defines a debug log file path:
  `<agentDir>/<app>-debug.log` (usually `~/.pi/agent/pi-debug.log`).
- This file exists only if the pi runtime writes to it; CP itself does not.
