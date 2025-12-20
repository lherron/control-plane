# Architecture + Integration Guide

This document explains the runtime layering and the data/event protocols between:

- `@mariozechner/pi-ai` (`packages/ai/`)
- `@mariozechner/pi-agent-core` (`packages/agent/`)
- `@mariozechner/pi-coding-agent` (`packages/coding-agent/`)

It also documents the **public integration surfaces** of `@mariozechner/pi-coding-agent` (TypeScript API + RPC mode), how the built-in interactive TUI is structured, and how **sessions are stored and managed**.

If anything here ever feels inconsistent, treat the following files as the source of truth:

- `packages/ai/src/agent/agent-loop.ts`
- `packages/agent/src/agent.ts`
- `packages/agent/src/transports/types.ts`
- `packages/agent/src/transports/ProviderTransport.ts`
- `packages/coding-agent/src/core/agent-session.ts`
- `packages/coding-agent/src/core/session-manager.ts`
- `packages/coding-agent/src/modes/rpc/rpc-mode.ts`
- `packages/coding-agent/src/modes/rpc/rpc-types.ts`
- `packages/coding-agent/src/modes/interactive/interactive-mode.ts`

---

## 1) Layering and responsibilities

The packages form a simple stack:

```
@mariozechner/pi-coding-agent  (CLI/TUI + tools + session persistence)
  └── @mariozechner/pi-agent-core  (stateful Agent + transport abstraction)
        └── @mariozechner/pi-ai  (provider/model abstraction + streaming + agentLoop)
```

### `@mariozechner/pi-ai` (`packages/ai/`)

Responsibilities:

- Provider + model abstraction (`Model`)
- Unified message model (`Message`, content blocks, tool calls/results)
- Streaming APIs (`stream`, `streamSimple`, etc.) that yield `AssistantMessageEvent`
- A reference “agent loop” (`agentLoop`, `agentLoopContinue`) that:
  - streams assistant responses
  - validates tool-call args against TypeBox schemas
  - executes tools
  - feeds tool results back into the model until no more tool calls remain

Key files:

- `packages/ai/src/types.ts` (messages, tools, models)
- `packages/ai/src/agent/types.ts` (AgentTool + AgentEvent contract)
- `packages/ai/src/agent/agent-loop.ts` (agentLoop implementation)

### `@mariozechner/pi-agent-core` (`packages/agent/`)

Responsibilities:

- A stateful `Agent` class wrapping pi-ai’s `agentLoop` concept into:
  - reactive state (`AgentState`)
  - a stable event stream for UIs (`AgentEvent`)
  - message-queue injection (queue messages while streaming)
  - attachment handling and “app message” extensibility (`AppMessage`)
- A transport interface (`AgentTransport`) so you can swap how LLM calls are performed:
  - direct provider calls (`ProviderTransport`)
  - proxy-through-server calls (`AppTransport`)

Key files:

- `packages/agent/src/agent.ts` (Agent state machine + message transformation)
- `packages/agent/src/transports/types.ts` (AgentTransport interface)
- `packages/agent/src/transports/ProviderTransport.ts` (direct pi-ai loop)
- `packages/agent/src/transports/AppTransport.ts` (HTTP proxy + SSE reconstruction)

### `@mariozechner/pi-coding-agent` (`packages/coding-agent/`)

Responsibilities:

- The user-facing “pi” CLI and interactive TUI
- Built-in coding tools (read/write/edit/bash/grep/find/ls)
- Hooks, skills, custom tool loading and UI integration
- Session management (JSONL persistence, resume/continue, branching)
- Multiple run modes:
  - interactive TUI
  - print mode (text or JSON event stream)
  - RPC mode (JSON stdin/stdout protocol)

Key files:

- `packages/coding-agent/src/main.ts` (wires everything together)
- `packages/coding-agent/src/core/agent-session.ts` (core session abstraction)
- `packages/coding-agent/src/core/session-manager.ts` (session persistence)
- `packages/coding-agent/src/modes/interactive/interactive-mode.ts` (TUI)
- `packages/coding-agent/src/modes/rpc/rpc-mode.ts` (RPC protocol handler)

---

## 2) Shared data model (“protocol”) between layers

### Message types (pi-ai)

The fundamental “wire format” across the stack is `@mariozechner/pi-ai`’s message model:

- `UserMessage` (`role: "user"`)
- `AssistantMessage` (`role: "assistant"`)
- `ToolResultMessage` (`role: "toolResult"`)

Messages have a `content` field that is typically an array of “content blocks”:

- `{ type: "text", text: string }`
- `{ type: "thinking", thinking: string }` (for reasoning models; may be empty/hidden)
- `{ type: "toolCall", id: string, name: string, arguments: object }`
- `{ type: "image", data: base64, mimeType }` (mostly used in user messages + tool results)

### Tools (pi-ai)

The key “interface boundary” for tool calling is:

- `Tool<TSchema>`: schema + name/description (callable by the LLM)
- `AgentTool<TSchema, TDetails>`: `Tool` plus an `execute()` implementation (callable by the agent loop)

`AgentTool` parameters are defined with TypeBox schemas, and the agent loop validates tool call arguments before calling `execute()`.

See:

- `packages/ai/src/agent/types.ts` (`AgentTool`)
- `packages/ai/src/agent/agent-loop.ts` (`validateToolArguments(...)` usage)

### Events (pi-ai → agent-core → coding-agent)

The “streaming protocol” between layers is the event stream.

At the lowest level, pi-ai streaming yields `AssistantMessageEvent` (start/delta/end for text/thinking/toolcalls).

At the agent-loop level, pi-ai yields `AgentEvent` (turn/message/tool execution lifecycle).

Agent-core and coding-agent forward these events rather than inventing new ones (coding-agent adds a few session-level events).

Core event categories:

- Agent lifecycle: `agent_start`, `agent_end`
- Turn lifecycle: `turn_start`, `turn_end`
- Message lifecycle: `message_start`, `message_update`, `message_end`
- Tool lifecycle: `tool_execution_start`, `tool_execution_update`, `tool_execution_end`

See:

- `packages/ai/src/agent/types.ts` (`AgentEvent`)
- `packages/agent/src/types.ts` (`AgentEvent` + `AppMessage` wrapper)
- `packages/coding-agent/src/core/agent-session.ts` (`AgentSessionEvent`)

---

## 3) pi-ai agentLoop: execution contract and semantics

pi-ai’s `agentLoop` is the reference implementation of an agentic “tool loop”.

Entry points:

- `agentLoop(prompt, context, config, signal?, streamFn?)`
- `agentLoopContinue(context, config, signal?, streamFn?)`

(`agentLoopContinue` requires the last message to be `role: "user"` or `role: "toolResult"`.)

### Turn structure

Each iteration is a **turn**:

1. Stream an assistant response (emits `message_start` + multiple `message_update` + `message_end`)
2. If the assistant message contains tool calls:
   - validate tool-call arguments (TypeBox schema)
   - execute tools (emits tool execution events)
   - emit tool result messages (`message_start`/`message_end` for each `toolResult`)
3. Emit `turn_end`
4. Repeat until the assistant returns no tool calls (and no queued messages remain)

### Tool validation + error behavior

During tool execution (`executeToolCalls` in `packages/ai/src/agent/agent-loop.ts`):

- Tool arguments are validated before `execute()` runs.
- Failures become a `toolResult` message marked `isError: true` with the error text content.
- The loop continues (the model can read the tool failure and try again).

### Queued messages

The loop optionally supports a message queue (`config.getQueuedMessages`):

- The agent can inject queued messages *between turns* (before the next assistant response).
- Each queued message has:
  - `original`: what UIs should display
  - `llm`: optional transformed message actually inserted into the model context

This is the mechanism behind “queue messages while streaming” in higher layers.

---

## 4) pi-agent-core: stateful Agent + transport abstraction

pi-agent-core wraps pi-ai’s loop into a UI-friendly state machine.

### `AgentState`

The `Agent` maintains:

- configuration: `systemPrompt`, `model`, `thinkingLevel`, `tools`
- conversation: `messages: AppMessage[]`
- streaming state: `isStreaming`, `streamMessage`, `pendingToolCalls`
- error state: `error?`

See: `packages/agent/src/types.ts`.

### `AppMessage` and message transformation

`AppMessage` is a union that includes:

- pi-ai messages (user/assistant/toolResult)
- user messages with `attachments`
- app-defined custom message types (via TypeScript declaration merging)

Before the transport runs, the `Agent` transforms `AppMessage[]` → pi-ai `Message[]` via a `messageTransformer`.

Default transformer behavior (see `packages/agent/src/agent.ts`):

- Filters to LLM-compatible roles (`user`, `assistant`, `toolResult`)
- Converts attachments into pi-ai content blocks:
  - images become `{ type: "image", ... }`
  - documents with `extractedText` become a `{ type: "text", isDocument: true, ... }` block

Apps can override this transformer to handle additional custom message types.

### `AgentTransport`

Transports define the boundary where “agent execution” talks to “LLM I/O”.

Interface: `packages/agent/src/transports/types.ts`

- `run(messages, userMessage, config, signal?) → AsyncIterable<AgentEvent>`
- `continue(messages, config, signal?) → AsyncIterable<AgentEvent>`

The events must match pi-ai’s `AgentEvent` contract (agent-core simply forwards them).

#### ProviderTransport (direct provider calls)

`ProviderTransport` delegates to pi-ai:

- builds an `AgentContext` from `systemPrompt/messages/tools`
- builds an `AgentLoopConfig` from `model/reasoning/apiKey/getQueuedMessages`
- calls `agentLoop(...)` or `agentLoopContinue(...)`

Notable behavior:

- Optional `corsProxyUrl` can rewrite `model.baseUrl` (browser use case).
- API key can be resolved *per assistant response* via `getApiKey(provider)`, which matters for short-lived OAuth tokens.

See `packages/agent/src/transports/ProviderTransport.ts`.

#### AppTransport (proxy server + SSE)

`AppTransport` is for browser or “untrusted client” deployments:

- POSTs `{model, context, options}` to a server
- consumes an SSE stream from `/api/stream`
- reconstructs pi-ai `AssistantMessageEvent` client-side (including partial tool-call JSON parsing)
- then runs pi-ai’s `agentLoop` using a custom `streamFn`

See `packages/agent/src/transports/AppTransport.ts`.

---

## 5) pi-coding-agent: integration surfaces (TS API, RPC, interactive)

pi-coding-agent is both:

- a CLI binary (`pi`), and
- a Node.js library that exports the same core building blocks used by the CLI.

### 5.1 TypeScript API surface (recommended for custom UIs in Node)

Primary abstraction: `AgentSession` (`packages/coding-agent/src/core/agent-session.ts`).

`AgentSession` wraps an `@mariozechner/pi-agent-core` `Agent` and adds:

- session persistence (JSONL file via `SessionManager`)
- queue management + slash command expansion
- compaction + auto-compaction triggers
- retry + auto-retry logic
- bash execution for `!` and RPC `bash` commands
- switching sessions + branching sessions
- hooks/custom tool session lifecycle emission

Exports:

- `packages/coding-agent/src/index.ts` (public entrypoint)

Typical usage pattern (high-level):

1. Create `Agent` (from `@mariozechner/pi-agent-core`) with a transport (usually `ProviderTransport`).
2. Create a `SessionManager` (from `@mariozechner/pi-coding-agent`) for persistence.
3. Create `AgentSession` with `{ agent, sessionManager, settingsManager, ... }`.
4. Call `session.subscribe(...)` and render based on events.
5. Call `session.prompt(...)`, `session.queueMessage(...)`, etc.

Important: **Call `AgentSession.subscribe(...)` at least once** if you want persistence and session bookkeeping.
Session persistence is driven by the internal agent event handler, which is only attached when the session is subscribed to.

See print mode for the canonical pattern:

- `packages/coding-agent/src/modes/print-mode.ts`

### 5.2 RPC API surface (subprocess integration)

RPC mode is a JSON protocol over stdin/stdout:

- Commands: JSON line objects on stdin (`RpcCommand`)
- Responses: JSON line objects on stdout with `type: "response"` (`RpcResponse`)
- Events: streamed JSON line objects on stdout (`AgentSessionEvent`)

RPC is implemented as a thin wrapper around `AgentSession`:

- `packages/coding-agent/src/modes/rpc/rpc-mode.ts`
- `packages/coding-agent/src/modes/rpc/rpc-types.ts`

RPC command set (high-level categories):

- prompting: `prompt`, `queue_message`, `abort`, `reset`
- state: `get_state`, `get_messages`
- model/thinking: `set_model`, `cycle_model`, `get_available_models`, `set_thinking_level`, `cycle_thinking_level`
- queue: `set_queue_mode`
- compaction/retry: `compact`, `set_auto_compaction`, `set_auto_retry`, `abort_retry`
- bash: `bash`, `abort_bash`
- session mgmt: `get_session_stats`, `export_html`, `switch_session`, `branch`, `get_branch_messages`, `get_last_assistant_text`

Hook UI over RPC:

- the agent process emits `hook_ui_request` events
- the host replies with `hook_ui_response`

This allows hooks to remain interactive even in headless mode.

The **source-of-truth schema** is `packages/coding-agent/src/modes/rpc/rpc-types.ts`.

### 5.3 Interactive mode (built-in TUI)

The interactive TUI is built on top of the TypeScript API described above.

Flow:

- `main.ts` constructs `Agent` + `ProviderTransport` + `AgentSession`.
- interactive mode constructs `InteractiveMode` with that `AgentSession`.
- `InteractiveMode` subscribes to `AgentSessionEvent` and updates `@mariozechner/pi-tui` components accordingly.

See:

- `packages/coding-agent/src/main.ts` (wiring)
- `packages/coding-agent/src/modes/interactive/interactive-mode.ts` (render/event loop)

In other words: the TUI is not a “special case”; it is a consumer of the same TS session API you can consume.

---

## 6) Session management in pi-coding-agent

Sessions are persisted and resumed by `SessionManager` (`packages/coding-agent/src/core/session-manager.ts`).

### 6.1 Storage location

The base “agent directory” is computed by `getAgentDir()`:

- default: `~/.pi/agent`
- override: environment variable `${APP_NAME.toUpperCase()}_CODING_AGENT_DIR` (default: `PI_CODING_AGENT_DIR`)
- fork/rebrand: `APP_NAME` + config dir come from `packages/coding-agent/package.json` `piConfig`

See `packages/coding-agent/src/config.ts`.

Sessions are stored underneath:

```
<agentDir>/sessions/
```

To avoid mixing sessions from different working directories, sessions are grouped by cwd:

```
<agentDir>/sessions/--<cwd-sanitized>--/<timestamp>_<sessionId>.jsonl
```

Where `<cwd-sanitized>` is `process.cwd()` with leading path separators removed and all `/`, `\`, and `:` replaced with `-`.

See `SessionManager.getSessionDirectory()` in `packages/coding-agent/src/core/session-manager.ts`.

### 6.2 File format (JSONL)

Each session is a JSON Lines file (one JSON object per line), using a tagged union via `type`.
The file is append-only and represents the full session history; “compaction” is recorded as a separate entry and used to reconstruct the *active* history on load.

Core entry types (`SessionEntry`):

- `session` (header / metadata)
- `message` (an `AppMessage` payload)
- `model_change`
- `thinking_level_change`
- `compaction`

See:

- `packages/coding-agent/src/core/session-manager.ts` (entry types)
- `packages/agent/src/types.ts` (`AppMessage`)

#### `SessionEntry` union (TypeScript)

At a high level:

```ts
type SessionEntry =
  | { type: "session"; id: string; timestamp: string; cwd: string; provider: string; modelId: string; thinkingLevel: string; branchedFrom?: string }
  | { type: "message"; timestamp: string; message: AppMessage }
  | { type: "model_change"; timestamp: string; provider: string; modelId: string }
  | { type: "thinking_level_change"; timestamp: string; thinkingLevel: string }
  | { type: "compaction"; timestamp: string; summary: string; firstKeptEntryIndex: number; tokensBefore: number };
```

#### Session header (`type: "session"`)

Written once per session file:

- `id` (session UUID)
- `timestamp` (ISO)
- `cwd`
- `provider` / `modelId`
- `thinkingLevel`
- optional `branchedFrom` (path to parent session file)

Example:

```json
{"type":"session","id":"<uuid>","timestamp":"2025-12-19T12:34:56.789Z","cwd":"/abs/path/to/project","provider":"anthropic","modelId":"claude-sonnet-4-20250514","thinkingLevel":"medium"}
```

#### Message entries (`type: "message"`)

Contain an `AppMessage` payload. This includes:

- LLM messages (`user`, `assistant`, `toolResult`)
- coding-agent custom messages (notably `bashExecution`)
- user attachments (images/documents)

coding-agent defines `bashExecution` via declaration merging and uses a message transformer to convert it to LLM text when needed.

See `packages/coding-agent/src/core/messages.ts`.

Notes:

- Persistence happens on `message_end` events (finalized messages). Streaming deltas are not stored.
- The `message` payload is an `AppMessage`, so assistant messages typically include `provider`, `model`, `api`, `usage`, `stopReason`, and may include `errorMessage` depending on outcome.
- Tool results are stored as `role: "toolResult"` messages with `toolCallId`, `toolName`, `content`, `isError`, and may include `details` (tool-defined).

Examples (abridged):

```json
{"type":"message","timestamp":"2025-12-19T12:35:01.000Z","message":{"role":"user","content":[{"type":"text","text":"Hello"}],"timestamp":1730000000000}}
{"type":"message","timestamp":"2025-12-19T12:35:02.000Z","message":{"role":"assistant","content":[{"type":"text","text":"Hi!"}],"api":"anthropic-messages","provider":"anthropic","model":"claude-sonnet-4-20250514","usage":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"totalTokens":0,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"stopReason":"stop","timestamp":1730000000123}}
{"type":"message","timestamp":"2025-12-19T12:35:03.000Z","message":{"role":"toolResult","toolCallId":"call_123","toolName":"bash","content":[{"type":"text","text":"..."}],"isError":false,"timestamp":1730000000456}}
```

Custom bash execution (user-invoked, not an LLM tool result):

```json
{"type":"message","timestamp":"2025-12-19T12:35:04.000Z","message":{"role":"bashExecution","command":"ls -la","output":"total ...","exitCode":0,"cancelled":false,"truncated":false,"timestamp":1730000000789}}
```

#### Model change (`type: "model_change"`)

Recorded whenever the user switches models mid-session.

```json
{"type":"model_change","timestamp":"2025-12-19T12:40:00.000Z","provider":"openai","modelId":"gpt-4o"}
```

#### Thinking level change (`type: "thinking_level_change"`)

Recorded whenever the user changes the thinking/reasoning level.

```json
{"type":"thinking_level_change","timestamp":"2025-12-19T12:41:00.000Z","thinkingLevel":"high"}
```

#### Compaction entries (`type: "compaction"`)

Contain:

- `summary` (string)
- `firstKeptEntryIndex` (index into the full entry list)
- `tokensBefore` (token count at compaction time)

Compaction does not delete old data; it records a cut point and summary.
When loading, the latest compaction entry is applied to reconstruct the “active” message history.
The summary itself is not stored as a separate `message` entry; it is synthesized on load as a “summary user message” using the stored `summary` text.

See `packages/coding-agent/src/core/session-manager.ts` (`loadSessionFromEntries`).

### 6.3 When the session file is actually created (“lazy init”)

`SessionManager` intentionally does not write the session header immediately.

It initializes the session file only after a “real” conversation begins:

- condition: at least **1 user message** and **1 assistant message**
- checked via `SessionManager.shouldInitializeSession(...)`
- triggered by `AgentSession` after `message_end`

Before initialization, entries are queued in memory (`pendingEntries`) and flushed once the header is written.

Why this matters:

- avoids creating empty session files when the user opens pi and quits immediately
- still preserves the first prompt/response correctly

See:

- `packages/coding-agent/src/core/session-manager.ts` (`shouldInitializeSession`, `startSession`, `pendingEntries`)
- `packages/coding-agent/src/core/agent-session.ts` (`_handleAgentEvent` persistence)

### 6.4 Continue, resume, explicit session, and switching

Key behaviors:

- `--continue` / `-c`: pick the most recently modified session file in the cwd’s session directory.
- `--resume` / `-r`: list sessions in the cwd’s session directory and let the UI choose (interactive mode).
- `--session <path>`: load an explicit session file (even from another cwd).
- `switch_session` (RPC) / `AgentSession.switchSession(path)` (TS): swap the active session at runtime.

Switching sessions performs:

- abort current operation
- load entries from the target file
- rebuild `agent.state.messages` from loaded session (including compaction handling)
- restore model/thinking level if the recorded model is available on this machine
- emit session lifecycle events to hooks/custom tools

See `AgentSession.switchSession(...)` in `packages/coding-agent/src/core/agent-session.ts`.

### 6.5 Branching sessions

Branching is implemented by creating a new JSONL file with a new session id.

There are two related mechanisms:

- copy from current in-memory `AgentState.messages` (simple case)
- copy from full session **entries** (preserves entry types like compaction)

Branch files rewrite the `session` header to:

- change `id`
- set `branchedFrom` to the source session file path
- keep other metadata the same (provider/model/thinking at the time of branching)

See:

- `SessionManager.createBranchedSession(...)`
- `SessionManager.createBranchedSessionFromEntries(...)`

### 6.6 Interchangeability across TS / RPC / interactive

Sessions are interchangeable because all modes use the same `SessionManager` + JSONL entry format:

- a session created in interactive mode can be loaded via `--mode rpc --session <path>`
- a session created/modified in RPC mode can be resumed in interactive mode with `--session <path>` (or `--continue` if same cwd and it is the latest)
- a session created from TypeScript using `AgentSession` can be resumed by the CLI, and vice versa

Two important caveats:

1. `--no-session` disables file persistence (sessionFile is `null`), so there is nothing to resume later.
2. There is no file locking. Two processes writing the same session file concurrently can interleave JSONL lines.
   Use separate session files per process.

---

## 7) Practical “build your own TUI” guidance

If you are building a Node.js UI:

1. Prefer `AgentSession` (TS API) over spawning RPC, unless you need process isolation.
2. Subscribe to events and render based on:
   - `message_update` (streaming deltas)
   - `tool_execution_update` (streaming tool output)
   - session-level `auto_compaction_*` and `auto_retry_*` if you want UI affordances
3. Decide how you want to persist:
   - use `SessionManager` normally for JSONL files
   - use `--no-session` / `SessionManager.disable()` for ephemeral sessions

If you are building an app that embeds pi as a subprocess:

1. Use `pi --mode rpc`
2. Send `prompt` / `queue_message`
3. Render based on streamed `AgentSessionEvent` JSON objects
4. Use `get_state` for UI status bars and `switch_session` to load a previous JSONL

---

## 8) OAuth and API key management (pi-coding-agent)

pi-coding-agent resolves credentials at **runtime** for each LLM call. There are three distinct concepts:

- **API keys** (static): typically provided via environment variables (e.g. `OPENAI_API_KEY`, `GEMINI_API_KEY`, etc.).
- **OAuth access tokens** (short-lived): stored in `~/.pi/agent/oauth.json` and auto-refreshed using a stored refresh token.
- **Per-request resolution**: the provider API key/token is resolved *for every assistant response*, not once at startup.

### 8.1 Storage location and format

OAuth credentials are stored at:

- Default: `~/.pi/agent/oauth.json`
- Config dir override: `PI_CODING_AGENT_DIR` (or `${APP_NAME.toUpperCase()}_CODING_AGENT_DIR` in rebranded forks)

The file is JSON (not JSONL). It is keyed by provider id and stores an object with:

- `type: "oauth"`
- `refresh: string` (refresh token)
- `access: string` (access token used for API calls)
- `expires: number` (milliseconds since epoch; stored with a ~5 minute safety buffer already subtracted)
- `enterpriseUrl?: string` (only for GitHub Copilot; optional)

The file permissions are set to owner read/write only (`0600`).

### 8.2 Interactive login/logout flow

Interactive mode provides:

- `/login` → select OAuth provider → browser/device flow → token saved to `oauth.json`
- `/logout` → removes provider credentials from `oauth.json`

Implementation notes (interactive mode):

- The UI prints the authorization URL, attempts to open it (`open`/`start`/`xdg-open`), then prompts for codes or user input in the TUI.
- After successful login/logout, it invalidates cached OAuth/model info so model lists and tokens reflect the new credentials.

This flow is implemented in:

- `packages/coding-agent/src/modes/interactive/interactive-mode.ts` (command handling + UI)
- `packages/coding-agent/src/core/oauth/index.ts` (provider selection, refresh logic)
- `packages/coding-agent/src/core/oauth/storage.ts` (read/write `oauth.json`)

### 8.3 Auto-refresh behavior

When a stored OAuth credential is used:

- If `Date.now() < expires`, the stored `access` token is used as-is.
- If expired, the refresh flow runs using the stored `refresh` token and writes a new `{access, refresh, expires}` back to `oauth.json`.
- If refresh fails, the stored credentials are removed and the provider is treated as “not logged in”.

### 8.4 Provider-specific behavior (high level)

pi-coding-agent’s internal credential resolver (used by the CLI) implements provider-specific precedence:

- `anthropic`
  1. `oauth.json` token (auto-refresh)
  2. `ANTHROPIC_OAUTH_TOKEN` env var (manual OAuth token)
  3. `ANTHROPIC_API_KEY` env var (API key)
- `github-copilot`
  1. `oauth.json` token (auto-refresh)
  2. `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN` env vars (GitHub token)
     - For enterprise, the GitHub token can be exchanged for a short-lived Copilot token and then saved to `oauth.json`.
  3. Base URL handling: Copilot model `baseUrl` may be derived from the token or enterprise domain.
- Other providers
  - resolved via `@mariozechner/pi-ai`’s provider key lookup (environment variables or programmatic key configuration).

### 8.5 RPC vs interactive vs AgentSession (important differences)

**Interactive CLI (`pi`)**

- Has built-in `/login` and `/logout` UI, writes `oauth.json`, and uses it automatically for future calls.

**RPC mode (`pi --mode rpc`)**

- Uses the same internal key/OAuth resolution as interactive mode (because RPC mode is still the `pi` CLI running an `AgentSession` internally).
- The RPC protocol does **not** expose `login/logout` commands. Practically, you run `/login` interactively (or manage `oauth.json` out-of-band), then RPC calls can reuse the stored tokens.

**Using `AgentSession` directly in your own app (TypeScript library usage)**

- `AgentSession` itself does not implement API key storage or OAuth login flows. It assumes the `Agent`’s transport can produce an API key/token when needed.
- To get the same behavior as the CLI, your app must supply a `ProviderTransport({ getApiKey })` (or equivalent) that:
  - reads environment variables and/or `oauth.json`
  - refreshes tokens when expired
  - returns the correct credential string for the current model provider

Note: the CLI’s helper that implements the full provider precedence and OAuth refresh is internal to pi-coding-agent (wired in `main.ts` via a `ProviderTransport` `getApiKey` callback) and is not part of the `AgentSession` API contract.

---

## 9) AgentSession event stream lifecycle (temporal example)

This is an example of the `AgentSessionEvent` stream as observed by a subscriber (e.g. the interactive TUI) for a **normal prompt submission** (agent is idle; not compacting; not already streaming).

Important framing:

- When the user presses Enter, interactive mode first captures the text and calls `session.prompt(text)`.
- The TUI renders the user’s message when it receives `message_start` for `role: "user"`.
- The session JSONL records the user message when `AgentSession` processes `message_end` for `role: "user"` (as a `SessionEntry` with `type: "message"`).

### 9.1 Normal prompt (idle → running → idle)

Starting at the moment `session.prompt(text)` is invoked:

1. Start-of-run
   - `{ type: "agent_start" }`
   - `{ type: "turn_start" }`

2. User message is injected (this is when the UI typically appends the user message to the chat)
   - `{ type: "message_start", message: { role: "user", ... } }`
   - `{ type: "message_end", message: { role: "user", ... } }`

3. Assistant message begins streaming
   - `{ type: "message_start", message: { role: "assistant", ... } }`

4. Assistant streaming updates (many)
   - `{ type: "message_update", assistantMessageEvent: { type: "text_start" | "text_delta" | "text_end", ... }, message: <partial assistant message> }`
   - optionally thinking blocks:
     - `{ type: "message_update", assistantMessageEvent: { type: "thinking_start" | "thinking_delta" | "thinking_end", ... }, ... }`
   - if the model decides to call tools, tool-call blocks appear (also via `message_update`):
     - `{ type: "message_update", assistantMessageEvent: { type: "toolcall_start" | "toolcall_delta" | "toolcall_end", ... }, ... }`

5. Assistant message finalizes
   - `{ type: "message_end", message: { role: "assistant", content: [...], usage: ..., stopReason: ..., ... } }`

6. If there are tool calls, each tool execution emits lifecycle events + a toolResult message:
   - `{ type: "tool_execution_start", toolCallId, toolName, args }`
   - (optional) `{ type: "tool_execution_update", toolCallId, toolName, args, partialResult }` (zero or many)
   - `{ type: "tool_execution_end", toolCallId, toolName, result, isError }`
   - `{ type: "message_start", message: { role: "toolResult", toolCallId, toolName, content, isError, details?, ... } }`
   - `{ type: "message_end", message: { role: "toolResult", ... } }`

7. Turn completes
   - `{ type: "turn_end", message: <assistant message>, toolResults: [...] }`

8. If any tools were called, the agent typically performs another internal turn to “react” to tool results:
   - `{ type: "turn_start" }`
   - `{ type: "message_start", message: { role: "assistant", ... } }`
   - `{ type: "message_update", ... }` (many)
   - `{ type: "message_end", message: { role: "assistant", ... } }`
   - (possible additional tools...)
   - `{ type: "turn_end", ... }`

9. End-of-run
   - `{ type: "agent_end", messages: [ ...all messages generated during this run (user + assistant + toolResults, and any queued injections)... ] }`

10. Optional session-level follow-ups (pi-coding-agent additions)

After `agent_end`, `AgentSession` may emit additional events if enabled:

- auto retry events: `auto_retry_start` / `auto_retry_end`
- auto compaction events: `auto_compaction_start` / `auto_compaction_end`

If an auto-retry is triggered, you will see an additional full `{agent_start → ... → agent_end}` cycle afterward.

### 9.2 Queued message submission (while streaming)

If the user submits while `session.isStreaming === true` (interactive mode):

- The UI calls `session.queueMessage(text)` and immediately updates its “pending messages” UI.
- The queued text does not become a chat message until the agent loop injects it before a subsequent assistant response, at which point it emits the normal:
  - `{ type: "message_start", message: { role: "user", ... } }`
  - `{ type: "message_end", message: { role: "user", ... } }`
