# Rex vNext (re-architecture worktree)

Rex vNext is a modular architecture for running AI coding agents with multi-gateway support:

- **Gateway Adapters** (Discord, Terminal) translate inbound UI events into a normalized model and render UI-agnostic frames.
- **Control Plane** (server) owns spaces/bindings, run queue/state, hook ingestion, permission workflow, rendering, and session lifecycle.
- **Hooks Runtime + `rex-hook`** invoked by external Claude Code hooks (stdin JSON → CP HTTP). PermissionRequest blocks until a decision.
- **Session backends** (agent-sdk, pi, playback, mock) behind `SessionBackend` interface.
- **Sidecar** (OOB worker) for restart/status/expand/summarize.
- **Admin UI** React-based web console for monitoring and managing Rex.

## Monorepo Packages

### Package Overview

| Package | NPM Name | Description |
|---------|----------|-------------|
| `packages/shared` | `@lherron/shared` | Core types & utilities |
| `packages/protocol` | `@lherron/protocol` | Zod validation schemas |
| `packages/control-plane` | `@lherron/control-plane` | Central orchestration server |
| `packages/gateway-core` | `@lherron/gateway-core` | WebSocket client base |
| `packages/gateway-discord` | `@lherron/gateway-discord` | Discord bot gateway |
| `packages/gateway-terminal` | `@lherron/gateway-terminal` | Terminal/CLI gateway (Ink-based) |
| `packages/hooks-runtime` | `@lherron/hooks-runtime` | Hook utility library |
| `packages/hooks-bin` | `@lherron/hooks-bin` | `rex-hook` binary |
| `packages/session-agent-sdk` | `@lherron/session-agent-sdk` | Agent SDK backend |
| `packages/session-pi` | `@lherron/session-pi` | Pi agent backend |
| `packages/sidecar` | `@lherron/sidecar` | OOB worker orchestration |
| `packages/cli` | `@lherron/cli` | Rex CLI |
| `packages/admin-ui` | — | React admin web console |
| `packages/text-viewer` | — | Text-based log/output viewer |

### Dependency Flow

```
             ┌─────────────────────────────────────────────────┐
             │                      CLI                        │
             └─────────────────────────────────────────────────┘
                                     │
                                     ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Control Plane                                       │
│  ┌──────────────┐  ┌────────────┐  ┌──────────────┐  ┌──────────────┐      │
│  │ Gateway Srv  │  │ Run Mgr    │  │ Permission   │  │ Event Hub    │      │
│  │              │  │            │  │ Manager      │  │              │      │
│  └──────────────┘  └────────────┘  └──────────────┘  └──────────────┘      │
└─────────────────────────────────────────────────────────────────────────────┘
         │                    │                │
         │                    ▼                ▼
         │         ┌──────────────────────────────────────┐
         │         │        Session Backends              │
         │         │  ┌─────────────┐  ┌─────────────┐   │
         │         │  │  Agent SDK  │  │     Pi      │   │
         │         │  └─────────────┘  └─────────────┘   │
         │         └──────────────────────────────────────┘
         │                           │
         ▼                           ▼
┌─────────────────┐         ┌─────────────────┐
│  Gateway Core   │         │    Sidecar      │
└─────────────────┘         └─────────────────┘
         │
         ▼
┌─────────────────┐         ┌─────────────────┐
│Gateway Discord  │         │ Hooks Runtime   │
└─────────────────┘         └─────────────────┘
                                     │
                                     ▼
                            ┌─────────────────┐
                            │   Hooks Bin     │
                            │   (rex-hook)    │
                            └─────────────────┘

    All packages depend on: shared + protocol
```

### Detailed Package Descriptions

#### @lherron/shared — Core Types & Utilities

Foundation package providing core types and interfaces used across the entire system.

**Key Exports:**
- **Event Types:** `Envelope` (versioned wrapper with trace metadata for distributed tracing)
- **Gateway Types:** `GatewayCapabilities`, `ConversationRef`, `AttachmentRef`, `UiHandle`
- **Input/Output:** `NormalizedInput` (parsed user input), `RenderFrame`/`RenderBlock`/`RenderAction` (UI-agnostic rendering IR)
- **Space Config:** `SpaceConfig`, `SpaceCode` (Skills/Hooks/Tools)
- **Sessions:** `SessionBackend` interface, `SessionRecord`, `SessionStatus`
- **Runs:** `Run`, `RunDetail`, `RunStatus`, `ToolHistoryEntry`
- **Permissions:** `PermissionPolicy`, `PermissionRequest`/`Response`
- **OOB:** `OobRequest`, `OobOutcome`, `SideEffect`
- **Utilities:** `createLogger()`, media helpers, transcript parsing

**Dependencies:** None (foundation layer)

---

#### @lherron/protocol — Zod Validation Schemas

Provides Zod validation schemas for all wire protocol payloads, ensuring type-safe serialization/deserialization.

**Key Files:**
- **ws.ts:** WebSocket message schemas (hello handshake, bindings, send, delete, toast)
- **session-events.ts:** Comprehensive event stream schemas:
  - Content blocks (text, image, media_ref, tool_use, tool_result)
  - Agent lifecycle (agent_start/end, turn_start/end, message_*, tool_execution_*)
  - Run lifecycle (queued, started, completed, failed, cancelled)
  - Permission lifecycle and replay/snapshot mechanisms
- **hooks.ts:** Hook ingress and permission response validation
- **admin.ts:** Admin API schemas

**Key Export:** `parseEnvelope()` for safe envelope deserialization

**Dependencies:** `@lherron/shared`, `zod`

---

#### @lherron/control-plane — Central Orchestration Server

Central server orchestrating the entire Rex system. Manages runs, sessions, permissions, hooks, recordings, and admin operations.

**Core Services:**

| Component | File | Purpose |
|-----------|------|---------|
| Gateway Server | `gateway-server.ts` | WebSocket server for gateway connections, bidirectional streaming |
| Event Hub | `event-hub.ts` | Session event aggregation/distribution, snapshot generation |
| Run Manager | `run-manager.ts` | Run lifecycle (queued→injecting→running→completed), queue management |
| Permission Manager | `permission-manager.ts` | Tool approval requests, auto-allow policy |
| Hook Event Bus | `hook-event-bus.ts` | Unified hook processing, permission routing |
| Space Registry | `registry.ts` | Space config persistence, binding management, ledger |
| Catalogs | `catalog/` | Skill/Hook/Tool stores with integrity checking |
| Recordings | `recordings/` | Hook ingress recording, playback support |

**HTTP Routers:**
- **Admin:** spaces, bindings, code, sessions, ledger
- **Hooks:** event ingress, permission requests, recording
- **Media:** file attachment serving
- **Debug:** ledger, recordings, run history

**Dependencies:** `protocol`, `shared`, `session-agent-sdk`, `session-pi`, `sidecar`, `express`, `ws`

---

#### @lherron/gateway-core — WebSocket Client Base

Shared WebSocket client library for gateways to communicate with control plane.

**Key Exports:**
- **GatewayWsClient:** WebSocket client with:
  - Exponential backoff retry (configurable maxRetries, initialDelayMs, maxDelayMs, jitter)
  - EventEmitter for message handling
  - Auto-reconnection
  - Hello handshake protocol
- **makeEnvelope():** Creates v1 format envelopes with UUID, timestamp

**Dependencies:** `protocol`, `shared`, `ws`

---

#### @lherron/gateway-discord — Discord Bot Gateway

Discord bot gateway implementation translating Discord events to/from Rex protocol.

**Key Modules:**

| Module | Purpose |
|--------|---------|
| `index.ts` | Discord.js Client, message/button handling, binding resolution |
| `render.ts` | RenderFrame → Discord markdown/embeds, 2000-char chunking, code blocks, image attachments |
| `session-events-manager.ts` | Session event streaming, event→RenderFrame conversion, throttled edits (5s min) |

**Key Features:**
- Input parsing: Messages and `/rex` slash commands
- Permission UI via interactive buttons
- Media downloads with size limits
- Thread support (parent channel + thread)
- Rate limit classification
- Consul-based config support

**Dependencies:** `gateway-core`, `protocol`, `shared`, `discord.js`

---

#### @lherron/hooks-runtime — Hook Utility Library

Utility library for hook processes to communicate with control plane via HTTP.

**Key Exports:**
- `readStdinJson()` — Parse hook stdin JSON
- `validateHookStdin()` — Validate against `HookStdinBaseSchema`
- `makeIngressBody()` — Wrap hook data with metadata (hookRunId, pid, timestamp, hostname)
- `postEventBestEffort()` — Send hook event with retries
- `requestPermissionDecision()` — Long-poll permission request

**Dependencies:** `protocol`, `shared`

---

#### @lherron/hooks-bin — rex-hook Binary

Binary entrypoint for Claude Code hooks (`rex-hook`). Parses hook stdin and routes to control plane.

**Behavior:**
- Reads hook event JSON from stdin
- For `PermissionRequest`: blocks on CP permission request, outputs decision JSON
- For other events: sends best-effort to CP
- **Fail-open:** Allows action if CP unavailable
- **Logging:** File-based to avoid stdout corruption

**Config:** `REX_HOOK_EVENT_TIMEOUT_MS`, `REX_HOOK_PERMISSION_TIMEOUT_MS`, `REX_HOOK_DEBUG`

**Dependencies:** `hooks-runtime`, `shared`

---

#### @lherron/session-agent-sdk — Agent SDK Backend

SessionBackend implementation for Claude Agent SDK runtime.

**Key Modules:**

| Module | Purpose |
|--------|---------|
| `agent-sdk-backend.ts` | Backend factory, maps space → AgentSession, lazy creation |
| `agent-session.ts` | Wraps Claude Agent SDK, message queueing, hook integration |
| `hooks-bridge.ts` | Hook event listener, permission handling, auto-allow checking |
| `prompt-queue.ts` | FIFO message buffering with attachment support |

**Dependencies:** `@anthropic-ai/claude-agent-sdk`, `@lherron/shared`

---

#### @lherron/session-pi — Pi Agent Backend

SessionBackend implementation for pi-coding-agent runtime.

**Key Modules:**

| Module | Purpose |
|--------|---------|
| `pi-backend.ts` | Backend factory, model/provider/thinking config, injection provider |
| `pi-session.ts` | Wraps pi-coding-agent, message streaming, tool wrapping |
| `event-adapter.ts` | Maps pi `AgentSessionEvent` → Rex `RexSessionEvent` |
| `hooks/cp-permission-hook.ts` | Custom hook for CP permission requests |
| `skills/materializer.ts` | Loads space skills from injected code |
| `transpiler/` | TypeScript compilation cache for space code |

**Dependencies:** `pi-agent-core`, `pi-ai`, `pi-coding-agent`, `@lherron/shared`

---

#### @lherron/sidecar — OOB Worker Orchestration

Out-of-band request orchestration for expand, restart_session, status, summarize operations.

**Key Exports:**
- **SidecarOrchestrator:** Per-space serial lanes (prevents concurrent ops), request queuing, promise-based outcomes
- **SidecarWorker:** Abstract work executor interface
- **NoopPiAgentAdapter:** Stub for future pi-agent integration

**Supported Operations:** `expand`, `restart_session`, `status`, `summarize`

**Dependencies:** `@lherron/shared`

---

#### @lherron/cli — Rex CLI

Command-line interface for managing spaces, bindings, recordings, and backfill operations.

**Commands:**

| Command | Subcommands |
|---------|-------------|
| `space` | `add <rootDir>`, `list`, `remove <spaceId>` |
| `bind` | `discord <guildId> <channelId> <spaceId>`, `list`, `remove <bindingId>` |
| `status` | Shows CP status |
| `tail-ledger` | View audit trail events |
| `record` | `start`, `stop`, `list` |
| `backfill` | `run --backend pi/agent-sdk` — Import JSONL history |

**Dependencies:** `@lherron/control-plane` (backfill), `@lherron/shared`, `commander`

## Quickstart (Development)

### 1. Install & Build
```bash
npm install && npm run build
```

### 2. Configure Environment
```bash
cp .env.example .env
# Edit .env with your tokens
```

### 3. Start Control Plane
```bash
REX_TOKEN=dev REX_CP_PORT=7420 npm run start:cp
```

### 4. Register a Space & Bind a Channel
```bash
# Add a space
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev \
  node packages/cli/dist/index.js space add /path/to/space --id myspace --backend agent-sdk

# Bind Discord channel to space
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev \
  node packages/cli/dist/index.js bind discord <guildId> <channelId> myspace --gateway discord-main
```

### 5. Start Discord Gateway
```bash
DISCORD_TOKEN=... REX_TOKEN=dev REX_GATEWAY_ID=discord-main \
  REX_CP_WS_URL=ws://127.0.0.1:7420/ws npm run start:discord
```

### 6. (Optional) Start Admin UI
```bash
npm run start:admin
# Opens at http://localhost:5173
```

## Using Justfile (Recommended)

The project includes a Justfile for streamlined development:

```bash
# List all commands
just

# Build all packages
just build

# Start Control Plane in tmux
just start-cp

# Start Discord Gateway in tmux
just start-gateway

# Start both (full stack)
just up

# Stop all services
just down

# Check status
just status

# View logs
just logs-cp
just logs-gateway
```

## Recording & Playback

Rex can record full Claude Code hook payloads to disk and replay them through the same render pipeline—useful for renderer iteration and debugging.

### Record a Session
```bash
# Start recording
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev \
  node packages/cli/dist/index.js record start --space myspace --name "ui-pass-1"

# Stop recording
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev \
  node packages/cli/dist/index.js record stop --space myspace

# List recordings
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev \
  node packages/cli/dist/index.js record list
```

### Playback Mode
Switch a space to the `playback` backend to replay recorded segments:
```bash
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev \
  node packages/cli/dist/index.js space add /path/to/space --id myspace \
    --backend playback --recording <recordingId>
```

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `REX_TOKEN` | Auth token for CP/gateway communication | `dev` |
| `REX_CP_HOST` | Control plane bind host | `127.0.0.1` |
| `REX_CP_PORT` | Control plane port | `7420` |
| `REX_CP_URL` | Control plane HTTP URL | `http://127.0.0.1:7420` |
| `REX_CP_WS_URL` | Control plane WebSocket URL | `ws://127.0.0.1:7420/ws` |
| `REX_STATE_DIR` | State/data directory | `~/.rex/state` |
| `REX_LOG_DIR` | Log directory | `~/.rex/logs` |
| `REX_GATEWAY_ID` | Gateway identifier | `discord-main` |
| `DISCORD_TOKEN` | Discord bot token | — |
| `REX_HOOK_EVENT_TIMEOUT_MS` | Hook event timeout | `1000` |
| `REX_HOOK_PERMISSION_TIMEOUT_MS` | Permission request timeout | `600000` |

## Testing

```bash
# Run all tests (builds first)
npm test

# Type check only
npm run typecheck

# Lint
npm run lint
npm run lint:fix
```

## Documentation

See the `docs/` directory for detailed architecture and design docs:
- `CLAWDIS-OVERVIEW.md` — High-level architecture overview
- `HOOKS-OVERVIEW.md` — Claude Code hooks integration
- `PI-OVERVIEW.md` / `PI-ARCH.md` — Pi session backend details
- `admin-web-console-spec.md` — Admin UI specification
- `REX-MAX.md` — Extended capability documentation
