# Clawdis Architecture Overview

This document describes Clawdis’s architecture, separation of concerns, and how it integrates with **Pi** (the bundled coding agent) via **RPC mode**.

Clawdis is best understood as:
- A **messaging gateway** (WhatsApp Web + Telegram) with an always-on **WebSocket control plane** (“Gateway”)
- An **auto-reply / orchestration layer** that turns inbound messages into agent prompts + outbound replies
- A thin **agent host** that runs **Pi as an external process** and streams tool/assistant events back to clients

---

## System Overview

### Data Plane (messages + media)

```
WhatsApp Web (Baileys) ─┐
                        ├─► Providers ─► Inbound normalize ─► Auto-reply ─► (Pi RPC) ─► Outbound send
Telegram Bot (grammy) ──┘                                          │
                                                                   └─► Media pipeline (store/transform)
```

### Control Plane (state + remote control)

```
                     ┌──────────────────────────────────────────────┐
macOS app / WebChat ─┤ Gateway WS (methods + events + snapshots)     │
iOS nodes (Iris) ────┤ Bridge TCP (pairing + invoke + subscriptions) │
                     └──────────────────────────────────────────────┘
                               │
                               └─► calls into Providers / Auto-reply / Cron / Browser helpers
```

Key distinction:
- **Providers** own “talk to WhatsApp/Telegram”.
- **Gateway** owns “expose methods/events + keep global state”.
- **Auto-reply** owns “turn inbound text/media into prompts + replies”.
- **Pi** owns “LLM + tool execution loop”.

---

## Runtime topology (processes and ports)

Clawdis intentionally separates **loopback-only control** (Gateway WS) from **LAN/tailnet node connectivity** (Bridge).

### Default endpoints

| Component | Default | Bind | Purpose |
|----------|---------|------|---------|
| Gateway WS | `ws://127.0.0.1:18789` | loopback | Control plane: methods (`health`, `send`, `agent`, …) + events (`presence`, `agent`, …). |
| WebChat HTTP | `http://127.0.0.1:18788/` | loopback | Static assets only; the UI talks to Gateway WS for data. |
| Bridge TCP (optional) | `tcp://0.0.0.0:18790` | LAN/tailnet | Node transport (pairing + invoke + subscriptions); advertised via Bonjour when enabled. |
| Browser control HTTP | `http://127.0.0.1:18791` | loopback | Local “clawd browser” control API (tabs/screenshot/snapshot/click). |
| Browser CDP | `127.0.0.1:18792` | loopback | Chrome DevTools Protocol port used by the browser server. |

The Gateway process starts the loopback WebChat and Browser servers in-process; **Pi is spawned as a child process per run** (with a long-lived RPC process per `(cwd, argv)`).

### Common remote topologies

1. Operator remote control (macOS app / CLI / WebChat): forward Gateway WS (and optionally WebChat HTTP) over SSH, or use a VPN/tailnet.  
2. Nodes (Iris): discover via Bonjour on LAN and connect directly to the Bridge after pairing.

---

## Invariants and boundaries

These are the rules that keep Clawdis predictable:

1. **One Gateway per host**: the Gateway is the only process that should own a WhatsApp Web (Baileys) session.
2. **Loopback-first control plane**: Gateway WS binds to loopback by default; LAN access is via Bridge or SSH/VPN.
3. **Gateway is the source of truth for state**: clients do not read local session files; they query the Gateway for sessions/health/presence.
4. **Direct chats share one canonical session**: by default all direct chats collapse into a single session key (`main`); groups remain isolated (`group:<jid>`).
5. **Agent runtime is external**: Clawdis orchestrates prompt/session/delivery; Pi executes the LLM + tool loop.
6. **Command-based agent runs are serialized** (main lane): inbound + main heartbeats run through an in-process queue to avoid concurrent agent/tool collisions.

---

## Module Map (Separation of Concerns)

### CLI (user-facing wiring)

**Location:** `src/cli/`, `src/commands/`, `src/index.ts`

**Purpose:** A CLI entry point for local operator actions (login, send, status), and for controlling the always-on Gateway.

**Key responsibilities**

| Area | Description |
|------|-------------|
| Command UX | Defines subcommands and flags (Commander-based). |
| Operator actions | Login/logout; send messages; print status/health; sessions listing. |
| Gateway control | Start/stop the Gateway and call Gateway methods via RPC. |
| Browser helpers | Convenience commands for a dedicated “clawd” browser instance. |

**Key files**
- `src/cli/program.ts` (top-level CLI surface)
- `src/commands/send.ts`, `src/commands/status.ts`, `src/commands/agent.ts`
- `src/index.ts` (entry; exports reusable helpers for programmatic use)

---

### Gateway (WebSocket control plane)

**Location:** `src/gateway/`

**Purpose:** An always-on daemon that:
- starts/monitors providers (WhatsApp Web + Telegram)
- exposes a local WS API (methods) and event streams (presence/health/agent/etc.)
- is the **source of truth** for sessions, health snapshots, and in-flight runs

**Key responsibilities**

| Area | Description |
|------|-------------|
| WS protocol | Typed request/response frames + event frames; versioned schemas. |
| State snapshots | Presence + health snapshots with stateVersion counters. |
| Agent streaming | Broadcasts tool/assistant/job events produced during agent runs. |
| Routing | `send` and `agent` methods route to the right provider and session. |
| Daemon orchestration | Starts WebChat server, browser control server, providers, cron. |

**Implementation notes**
- Mandatory handshake: first frame must be `connect`; validated against TypeBox/JSON Schema (AJV).
- Side-effecting methods (`send`, `agent`, …) require **idempotency keys** and are de-duped for safe retries.
- Agent streaming is fan-out: a single agent run can stream to WebChat and the macOS app simultaneously via `event:"agent"`.

**Key files**
- `src/gateway/server.ts` (Gateway runtime + method handling)
- `src/gateway/protocol/schema.ts` (TypeBox protocol schemas)
- `src/gateway/protocol/index.ts` (AJV validators)

---

### WebChat (loopback UI)

**Location:** `src/webchat/` (static host) + Gateway protocol `chat.*`

**Purpose:** A loopback-only UI for chatting with the Gateway. The HTTP server serves static assets; all data is via the Gateway WS.

**Key responsibilities**
- Serve bundled WebChat assets from disk (`/` and `/webchat/*`)
- Browser UI connects to Gateway WS and uses:
  - methods: `chat.history`, `chat.send`
  - events: `chat`, `presence`, `tick`, `health`

**Key files**
- `src/webchat/server.ts` (loopback-only static host)
- `src/gateway/protocol/schema.ts` (`ChatHistoryParams`, `ChatSendParams`, `ChatEvent`)

---

### Bridge transport (optional LAN/tailnet endpoint for nodes)

**Location:** `src/infra/bridge/server.ts` + `src/infra/node-pairing.ts`

**Purpose:** A LAN/tailnet-facing transport for nodes (e.g. Iris) so the Gateway WS can remain loopback-only.

**Key responsibilities**
- Authenticate nodes via Gateway-owned pairing tokens (`~/.clawdis/nodes/paired.json`)
- Accept node events and map them into Gateway flows (e.g. `agent.request`, `voice.transcript`)
- Allow the Gateway to invoke node commands (`node.invoke`) over the same authenticated channel

---

### Providers (WhatsApp Web + Telegram)

Providers speak to external services; they should not contain agent logic.

#### WhatsApp Web provider (Baileys)

**Location:** `src/web/` (barrel: `src/provider-web.ts`)

**Key responsibilities**

| Area | Description |
|------|-------------|
| Connection/session | Creates Baileys socket; manages auth creds; reconnect loops. |
| Inbound | Normalizes messages (DM vs group), extracts mentions and media, ack/read. |
| Outbound | Sends text + optional media; handles media loading and codec quirks. |
| Heartbeats | Periodic “agent heartbeat” runs + suppressing `HEARTBEAT_OK`. |

**Key files**
- `src/web/session.ts`, `src/web/inbound.ts`, `src/web/outbound.ts`, `src/web/auto-reply.ts`

#### Telegram provider (grammy)

**Location:** `src/telegram/`

**Key responsibilities**
- Long-polling or webhook-based bot operation
- Inbound filtering (allowlists/mention requirements)
- Outbound send + optional proxy support

**Key files**
- `src/telegram/bot.ts`, `src/telegram/monitor.ts`, `src/telegram/send.ts`, `src/telegram/webhook.ts`

---

### Auto-reply (message → prompt → reply)

**Location:** `src/auto-reply/`

**Purpose:** Convert inbound messages into an agent run (usually Pi), parse outputs, and decide whether/how to deliver responses.

**Key responsibilities**

| Area | Description |
|------|-------------|
| Prompt shaping | Adds identity/session intro, applies templates, strips group noise. |
| Session rules | `/new` reset triggers, idle expiry, session “main” key semantics. |
| Agent invocation | Runs the configured reply command (default: Pi RPC). |
| Output parsing | Splits text vs media directives; aggregates tool results (optional). |
| Streaming | Emits partial tool/assistant updates to Gateway clients during runs. |

**Key files**
- `src/auto-reply/reply.ts` (top-level reply orchestration + defaults)
- `src/auto-reply/command-reply.ts` (run command; parse/stream RPC output)
- `src/auto-reply/templating.ts`, `src/auto-reply/thinking.ts`, `src/auto-reply/transcription.ts`

---

### Sessions and config state

**Location:** `src/config/config.ts`, `src/config/sessions.ts`

**Purpose:** Centralize session identity and cross-surface state (token counts, last route, thinking/verbose toggles).

**Key responsibilities**
- Session key derivation (`main` vs `group:<jid>`), idle expiry, and reset triggers
- Persist per-session metadata in a single store file (map `sessionKey → SessionEntry`)
- Track “last route” for delivery (`lastChannel`, `lastTo`) so voice wake / webchat can deliver without explicit `--to`

---

### Process execution (queue + timeouts)

**Location:** `src/process/`

**Purpose:** Safely run expensive external work (Pi, tools, cron runs) without interleaving stdin/logs or creating runaway processes.

**Key responsibilities**
- Serialize command-mode runs via an in-process FIFO (`enqueueCommand` / lanes)
- Run external processes with timeouts and capture stdout/stderr (`runCommandWithTimeout`)
- Drive Pi/Tau in RPC mode over stdin/stdout with lifecycle handling (`tau-rpc.ts`)

**Key files**
- `src/process/command-queue.ts`, `src/process/exec.ts`, `src/process/tau-rpc.ts`

---

### Agent integration (Pi as an external runtime)

**Location:** `src/agents/` + `src/process/tau-rpc.ts`

**Purpose:** Keep Clawdis agent-agnostic at the orchestration level, while currently supporting a single agent kind: **Pi**.

**Key responsibilities**

| Area | Description |
|------|-------------|
| Default agent config | Default provider/model/context metadata. |
| Argument injection | Adds `--provider`/`--model`, print/json flags when relevant. |
| Output parsing | Extracts assistant text + tool results from Pi’s JSON/RPC output. |
| RPC transport | Spawns Pi in `--mode rpc` and communicates over stdin/stdout. |

**Key files**
- `src/agents/pi.ts`, `src/agents/pi-path.ts`, `src/agents/types.ts`
- `src/process/tau-rpc.ts`

---

### Media pipeline (attachments in/out)

**Location:** `src/media/` + provider media helpers in `src/web/media.ts`

**Key responsibilities**
- Save inbound media buffers to local disk with stable paths
- Parse agent output for `MEDIA:<path-or-url>` directives and attach in outbound sends
- Normalize/resize images to provider-friendly constraints (where applicable)

**Key files**
- `src/media/store.ts`, `src/media/parse.ts`, `src/media/mime.ts`

---

### Browser control (optional “clawd browser”)

**Location:** `src/browser/`

**Purpose:** Provide a dedicated, isolated Chrome/Chromium profile controlled via a loopback server so the agent can “browse” safely without interfering with the user’s daily browser.

**Key responsibilities**
- Start/stop Chrome, discover tabs, take screenshots
- Produce snapshots (`aria`, `domSnapshot`, and Playwright “AI snapshot”)
- Provide primitive actions (click by ref, JS eval, query selector)

**Key files**
- `src/browser/server.ts` (HTTP control server; started by Gateway)
- `src/browser/cdp.ts`, `src/browser/pw-ai.ts`, `src/browser/chrome.ts`

---

### Cron + wakeups (Gateway-owned scheduler)

**Location:** `src/cron/` + docs in `docs/cron.md`

**Purpose:** Persistent scheduling owned by the Gateway:
- main-session wakeups (enqueue `System:` events, trigger heartbeat)
- isolated runs (separate session key per job, optional delivery)

---

### Infra (OS/network glue)

**Location:** `src/infra/`

**Purpose:** Cross-cutting utilities and integrations that shouldn’t live in the core logic: Bonjour beacons, Tailscale helpers, port ownership checks, runtime guardrails, restart triggers, bridge transport, etc.

---

## Persistence (What lives where)

All durable state is under `~/.clawdis/` on the Gateway host:

- Config: `~/.clawdis/clawdis.json` (JSON5)
- Sessions (store): `~/.clawdis/sessions/sessions.json` (map `sessionKey → {sessionId,...}`)
- Sessions (transcripts): `~/.clawdis/sessions/<SessionId>.jsonl` (Pi-written conversation log)
- Web provider creds: `~/.clawdis/credentials/` (web provider)
- Media cache: `~/.clawdis/media/` (inbound + downloaded outbound media)
- Node pairing: `~/.clawdis/nodes/pending.json` + `~/.clawdis/nodes/paired.json`
- Global settings: `~/.clawdis/settings/…` (e.g. `voicewake.json`)
- Cron store/logs: `~/.clawdis/cron/…`

Operational logs default to `/tmp/clawdis/…`.

---

## Core flows (end-to-end)

### Flow A: WhatsApp inbound → agent → WhatsApp outbound

1. `src/web/inbound.ts`: normalize Baileys inbound (`messages.upsert`), ack read, extract text/mentions, optionally download media into `~/.clawdis/media/inbound`, expose `sendComposing/reply/sendMedia`.
2. `src/web/auto-reply.ts`: enforce allowlist (DMs) + mention gating (groups), batch group history, update last route (`sessions.json`), call `getReplyFromConfig(..., { onReplyStart: sendComposing })`.
3. `src/auto-reply/reply.ts`: resolve `sessionKey/sessionId` (`/new` + idle expiry), apply templates/directives/system events, run command reply (default Pi RPC), persist usage/model/context back to the store.
4. `src/auto-reply/command-reply.ts` → `src/process/tau-rpc.ts`: run Pi in RPC mode via stdin/stdout, parse tool/assistant outputs into `ReplyPayload[]`.
5. `src/web/auto-reply.ts`: apply `inbound.responsePrefix`, chunk text (~4k), load media URLs and send with retries (`src/web/outbound.ts`).

### Flow B: Telegram inbound → agent → Telegram outbound

Telegram follows the same `getReplyFromConfig()` path; `src/telegram/bot.ts` handles the surface glue (allowlist/mention gating, download attachments via Bot API, send text/media; retry without Markdown on parse errors).

### Flow C: WebChat/macOS client → Gateway WS → agent run + streaming

1. Client `connect` handshake, then `agent` request with `{ message, sessionKey?, channel?, to?, deliver?, idempotencyKey }`.
2. Gateway resolves `sessionId`, “deliver on last” routing (`sessions.json`), and delivery policy; responds `accepted` immediately.
3. Gateway runs `agentCommand`, streams `event:"agent"`, then sends a final `res` (`ok/error`, same request id) so clients can await completion.

### Flow D: Heartbeat + wakeups (main session)

Heartbeats are owned by `src/web/auto-reply.ts`: periodic `HEARTBEAT /think:high` in the main session, skipped while the main queue is busy; exact `HEARTBEAT_OK` suppresses delivery (unless media). Wakeups enqueue `System:` events (`src/infra/system-events.ts`) and can request an immediate heartbeat via `src/web/reply-heartbeat-wake.ts`.

---

## Sessions: sessionKey vs sessionId vs transcript

Clawdis keeps two related forms of “session state”:

- **Session metadata store** (`~/.clawdis/sessions/sessions.json`): map `sessionKey → SessionEntry` with `sessionId`, timestamps, thinking/verbose levels, token counts, and last-route (`lastChannel/lastTo`).
- **Agent transcript file** (`~/.clawdis/sessions/<SessionId>.jsonl`): Pi-written conversation log when invoked with `--session <path>`; UIs should not parse JSONL to “fix up” totals.

### Session keys (routing buckets)

- Direct chats collapse into one canonical key by default: `main` (`inbound.reply.session.mainKey` can rename it).
- Group chats stay isolated as `group:<jid>` (WhatsApp) or `group:<chatId>` (Telegram).

This design intentionally lets multiple transports (WhatsApp DM, Telegram DM, WebChat) share the same “primary conversation”.

---

## Clawdis ↔ Pi RPC Interaction (Deep Dive)

Clawdis runs Pi as an external process and treats it as the **agent runtime**. Clawdis does not implement LLM/tool logic itself; it orchestrates sessions, prompts, timeouts, streaming, and delivery.

### Why RPC mode

Clawdis forces Pi to run in `--mode rpc` so that:
- Pi can stream tool execution + assistant output as structured events
- Pi can perform auto-compaction server-side while maintaining a stable process
- Clawdis can forward “live” updates to WebChat/macOS/iOS clients via the Gateway

Implementation entry point: `src/auto-reply/command-reply.ts`.

### Pi binary and defaults

Clawdis prefers the bundled Pi binary from the `@mariozechner/pi-coding-agent` dependency (`src/agents/pi-path.ts`) and falls back to `pi` on `PATH`. If `inbound.reply` is omitted, `src/auto-reply/reply.ts` synthesizes a default command-mode reply that runs Pi in RPC mode with a per-sender session file under `~/.clawdis/sessions/`.

### Command + prompt assembly (Clawdis-side)

For Pi invocations, `runCommandReply()` treats `reply.command[]` as a *launcher* and sends the actual prompt over stdin:

- Templating: expands placeholders in `reply.command[]` and extracts a single body string (works even if the command omitted `{{Body}}`/`{{BodyStripped}}`).
- Sessions: injects session args (default `--session ~/.clawdis/sessions/{{SessionId}}.jsonl`) and adds `--continue` on resume so Pi reloads prior turns.
- Model/thinking: injects `--provider/--model` (unless already present) and `--thinking` (if enabled and not already present).
- RPC forcing: forces `--mode rpc`, removes the body argument from argv, and sends the final prompt via the RPC `prompt` command on stdin.

This indirection keeps prompts out of process argv/logs and makes streaming/auto-compaction happen inside the RPC session.

### Transport: stdin/stdout NDJSON

Clawdis uses `src/process/tau-rpc.ts`:
- spawns `pi` (or `tau`) as a child process
- writes a single-line JSON request to stdin per prompt (Clawdis does not currently set a request `id`):

```json
{"type":"prompt","message":"<prompt text>"}
```

Pi first emits a `type:"response"` for the `prompt` command, then streams newline-delimited JSON events (NDJSON) on stdout. Clawdis listens line-by-line and:
- treats `success:false` prompt responses as fatal (kills the child and fails the run)
- auto-cancels `hook_ui_request` events (non-interactive surfaces)
- waits for a complete agent lifecycle before resolving (see below)

### Completion, compaction, and timeouts

RPC runs end when Pi emits `agent_end` *and* no auto-compaction retry is still in-flight (Clawdis tracks `auto_compaction_start/auto_compaction_end` and pending retries). Clawdis also enforces an inactivity watchdog (hard cap ≤ 5 minutes, reset on every stdout line) to avoid wedged runs; on timeout it `SIGKILL`s the child.

### Process lifetime and reuse

`runPiRpc()` keeps a singleton RPC client per `(cwd, argv)` key:
- multiple prompts can reuse the same long-lived Pi RPC process
- on timeout or failures, Clawdis kills the process (`SIGKILL`) and recreates it for the next run

All command-mode agent runs are additionally serialized through the in-process command queue (main lane) to prevent concurrent tool execution collisions in the shared workspace.

### Key event types and how Clawdis uses them

Clawdis is intentionally conservative: it forwards only the events needed for UX and uses Pi’s completed `message_end` frames as the source of truth for final content.

**Tool lifecycle**
- `tool_execution_start` → forwarded immediately to the Gateway agent event stream
- tool result messages (role `tool_result`/`toolResult`) → parsed into `{ toolName, meta, text }`

Clawdis uses small heuristics to generate human-friendly tool “meta”:
- `read`: file path + optional offset/limit
- `bash`: command string
- `edit`: shows a summary like `→ insert+replace @ path | <first added line>`

**Assistant output**
- `message_end` with `role: "assistant"` is treated as “final text for that assistant message”
- Clawdis can also read incremental deltas (best-effort) to support partial streaming

**Noise filtering**
Pi RPC mode can emit many intermediate frames. Before parsing final outputs, Clawdis removes scaffolding frames (e.g. delta spam) to avoid false fallbacks (`stripRpcNoise()`).

### Output parsing + usage accounting

After the run completes, Clawdis parses the NDJSON log with `piSpec.parseOutput()` (assistant texts + tool results) and applies a “prompt echo” guard (if the agent produced no content, Clawdis will not send the user’s prompt back as the reply). If Pi reports usage/model metadata, Clawdis normalizes it and persists token counts + context window info into the session store.

### Hook UI requests are auto-cancelled

Pi supports hook-driven UI prompts. On non-interactive surfaces (WhatsApp/Telegram), Clawdis auto-cancels these to prevent deadlocks:
- receives `hook_ui_request`
- replies on stdin with `{"type":"hook_ui_response","id":"...","cancelled":true}`

### Bridging Pi RPC events into the Gateway

Clawdis uses an in-process agent event bus (`src/infra/agent-events.ts`):
- `src/commands/agent.ts` emits `job` lifecycle events (`started`/`done`/`error`) and forwards tool/assistant events from `command-reply` under the same `runId` (typically the `sessionId`).
- `src/gateway/server.ts` subscribes, stamps monotonic `seq` per `runId`, and broadcasts them as Gateway `event:"agent"` frames; seq gaps cause an error event so clients can refresh.
- For WebChat `sessionKey` runs, the Gateway maps `agent` events into `chat` events (buffering assistant text until `job:done` / `job:error`) so the browser can await a single final message.

---

## Design Principles (What to keep true)

1. **Keep providers dumb**: providers shouldn’t know about agent sessions or prompts.
2. **Keep the Gateway authoritative**: clients should query the Gateway, not read local files.
3. **Treat Pi as the agent runtime**: Clawdis orchestrates; Pi decides tool usage and produces content.
4. **Prefer structured streams**: use RPC events for real-time UX; fall back to text only as a last resort.
5. **Make sessions explicit and inspectable**: the session store + JSONL transcripts are the debugging ground truth.

---

## Related docs (more depth)

- Gateway protocol + runbook: `docs/architecture.md`, `docs/gateway.md`
- Sessions: `docs/session.md`
- Agent integration (Pi defaults + browser helpers): `docs/agents.md`
- Discovery + transports (Bonjour / Bridge / SSH): `docs/discovery.md`, `docs/bonjour.md`, `docs/remote.md`
- WebChat: `docs/webchat.md`
- Cron + wakeups: `docs/cron.md`
