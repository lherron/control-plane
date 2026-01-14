# Rex Control Plane

Rex Control Plane is the runtime infrastructure for AI coding agents with multi-gateway support:

- **Gateway Adapters** (Discord, Terminal) translate inbound UI events into a normalized model and render UI-agnostic frames.
- **Control Plane** (server) owns spaces/bindings, run queue/state, hook ingestion, permission workflow, rendering, and session lifecycle.
- **Hooks Runtime + `rex-hook`** invoked by external Claude Code hooks (stdin JSON → CP HTTP). PermissionRequest blocks until a decision.
- **Session backends** (agent-sdk, pi, playback, mock) behind `SessionBackend` interface.
- **Sidecar** (OOB worker) for restart/status/expand/summarize.
- **Admin UI** React-based web console for monitoring and managing Rex.
- **Spaces UI + API** local authoring workbench for Agent Spaces.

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
| `packages/agent-spaces` | `@lherron/agent-spaces` | Composable expertise modules |
| `packages/asp-cli` | `@lherron/asp-cli` | Agent Spaces CLI (`asp`) |
| `packages/spaces-shared` | `@lherron/spaces-shared` | Shared types for Spaces API/UI |
| `packages/spaces-api` | `@lherron/spaces-api` | Local Agent Spaces HTTP API |
| `packages/spaces-ui` | — | Agent Spaces authoring UI |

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

**Data Storage:**

Control plane uses SQLite as its primary data store. All persistent data (projects, sessions, runs, bindings, recordings metadata, catalogs, preferences) is stored in a single database file for reliability and atomic transactions.

| Storage Component | Description |
|-------------------|-------------|
| `control-plane.db` | Main SQLite database file |
| `control-plane.db-wal` | Write-Ahead Log (for concurrent access) |
| `control-plane.db-shm` | Shared memory file (WAL index) |

**Database CLI Commands:**

```bash
# Show database status (size, tables, migration version)
node packages/control-plane/dist/index.js db status

# Verify database integrity and import accuracy
node packages/control-plane/dist/index.js db verify

# Export database to legacy JSON format (for backup/migration)
node packages/control-plane/dist/index.js db export /path/to/output

# Preview legacy file cleanup (dry-run mode)
node packages/control-plane/dist/index.js db compact --dry-run

# Actually remove legacy files after verification
node packages/control-plane/dist/index.js db compact --live
```

**Backup Procedures:**

When backing up the control plane state, include all three SQLite files:
```bash
# Safe backup (while CP is running)
sqlite3 /path/to/control-plane.db "VACUUM INTO '/backup/control-plane.db'"

# Or stop CP and copy all files
cp control-plane.db control-plane.db-wal control-plane.db-shm /backup/
```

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

**Config:** `CP_HOOK_EVENT_TIMEOUT_MS`, `CP_HOOK_PERMISSION_TIMEOUT_MS`, `CP_HOOK_DEBUG`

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
| `bind` | `discord <guildId> <channelId> [spaceId]`, `list`, `remove <bindingId>` |
| `status` | Shows CP status |
| `tail-ledger` | View audit trail events |
| `record` | `start`, `stop`, `list` |
| `backfill` | `run --backend pi/agent-sdk` — Import JSONL history |

**Space Composition:**
The bind command supports composable spaces via the `--spaces` flag:
```bash
# Bind with composed spaces
CP_TOKEN=dev node packages/cli/dist/index.js bind discord <guildId> <channelId> \
  --spaces coding,dnd,imagegen --root /path/to/workdir
```

**Dependencies:** `@lherron/control-plane` (backfill), `@lherron/shared`, `commander`

---

#### @lherron/agent-spaces — Composable Expertise Modules

Manages skills, hooks, tools, and commands as composable expertise modules. Provides a catalog system for reusable components and a materializer for generating Claude Code plugin format.

**Key Concepts:**

| Concept | Description |
|---------|-------------|
| **Catalog** | Global library of skills/hooks/tools/commands at `~/.asp/catalog/` |
| **Space** | A project-specific selection of catalog items at `~/.asp/spaces/<name>/` |
| **Materializer** | Composes and transpiles spaces to Claude Code plugin format |

**Key Modules:**

| Module | Purpose |
|--------|---------|
| `catalog/` | Skills, hooks, tools, commands stores with integrity checking |
| `space/space-store.ts` | Space configuration, refs management, local overrides |
| `materializer/` | Resolve merges, transpile TypeScript, generate plugin.json |
| `parser/` | Markdown frontmatter, TypeScript validation, JSDoc extraction |
| `archive/` | Pack/unpack spaces as `.aspk` archives |

**Space Composition:**
Multiple spaces can be merged at runtime. When conflicts occur (same skill in multiple spaces), last space wins.

```typescript
import { Catalog, SpaceStore, Materializer } from '@lherron/agent-spaces';

const catalog = new Catalog({ rootDir: '~/.asp/catalog' });
const materializer = new Materializer({ catalog });

// Load and compose multiple spaces
const stores = await Promise.all(
  ['coding', 'dnd'].map(async (name) => {
    const store = new SpaceStore({ name, rootDir: `~/.asp/spaces/${name}`, catalog });
    await store.load();
    return store;
  })
);

// Materialize to Claude Code plugin format
const manifest = await materializer.materialize(stores, {
  outputDir: '/tmp/merged-plugin',
  format: 'plugin',
  clean: true,
});
// Output: plugin.json, skills/, hooks/, commands/
```

**Dependencies:** `zod`, `esbuild` (for TypeScript transpilation)

---

#### @lherron/asp-cli — Agent Spaces CLI

Command-line interface for managing agent spaces catalog and spaces.

**Commands:**

| Command | Description |
|---------|-------------|
| `asp catalog add <type> <name>` | Add skill/hook/tool/command to catalog |
| `asp catalog list [--json]` | List catalog items |
| `asp catalog remove <ref>` | Remove catalog item |
| `asp init <name> [-d <dir>]` | Create a new space |
| `asp use <refs...> -s <space>` | Add catalog items to space |
| `asp drop <refs...> -s <space>` | Remove items from space |
| `asp list -s <space>` | List space contents |
| `asp spaces` | List all spaces |
| `asp build [spaces] -o <dir>` | Build/compose spaces to plugin format |
| `asp resolve <spaces>` | Preview merge without writing |
| `asp run <spaces> [prompt]` | Run Claude Code with composed spaces |
| `asp pack <space> -o <file>` | Pack space as .aspk archive |
| `asp unpack <file> -o <dir>` | Unpack .aspk archive |

**Example Workflow:**
```bash
# Initialize catalog with skills
asp catalog add skill code-review -d "Code review best practices"
asp catalog add hook pre-commit -f ./hooks/pre-commit.ts

# Create and configure a space
asp init my-project
asp use skill:code-review hook:pre-commit -s my-project

# Build to Claude Code plugin format
asp build my-project -o ./dist

# Or compose multiple spaces and run Claude Code
asp run coding,writing -p "Help me refactor this code"
```

**Environment Variables:**

| Variable | Description | Default |
|----------|-------------|---------|
| `CP_SPACES_HOME` | Spaces home directory (or `ASP_HOME`) | `~/.asp` |
| `CP_SPACES_REGISTRY_PATH` | Registry repo path override | `<aspHome>/repo` |
| `CP_SPACES_LOCK_DIR` | Per-project lock files | `<stateDir>/spaces` |

**Dependencies:** `spaces-*`, `commander`, `chalk`, `ora`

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

### 2b. Enable Secret Scanning (Recommended)
Secret scanning prevents accidental token leaks and matches CI enforcement.
```bash
git config core.hooksPath .githooks
```

### 3. Start Control Plane
```bash
CP_TOKEN=dev CP_PORT=18420 npm run start:cp
```

### 4. Register a Space & Bind a Channel
```bash
# Add a space
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js space add /path/to/space --id myspace --backend agent-sdk

# Bind Discord channel to space
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js bind discord <guildId> <channelId> myspace --gateway discord-main
```

### 5. Start Discord Gateway
```bash
DISCORD_MASTER_TOKEN=... DISCORD_BLASTER_TOKEN=... CP_TOKEN=dev CP_GATEWAY_ID=discord-main \
  CP_WS_URL=ws://127.0.0.1:18420/ws npm run start:discord
```
Single-bot fallback (no master token):
```bash
DISCORD_BLASTER_TOKEN=... CP_TOKEN=dev CP_GATEWAY_ID=discord-main \
  CP_WS_URL=ws://127.0.0.1:18420/ws npm run start:discord
```

### 6. (Optional) Start Admin UI
```bash
npm run start:admin
# Opens at http://localhost:5173
```

### 7. (Optional) Start Spaces API + UI
```bash
# Spaces API (authoring endpoints)
CP_TOKEN=dev SPACES_API_PORT=7421 npm run start:spaces-api

# Spaces UI
SPACES_UI_PORT=5174 npm run start:spaces-ui

# Or run both
npm run start:spaces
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

# Start Spaces API + UI
just start-spaces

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
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js record start --space myspace --name "ui-pass-1"

# Stop recording
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js record stop --space myspace

# List recordings
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js record list
```

### Playback Mode
Switch a space to the `playback` backend to replay recorded segments:
```bash
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js space add /path/to/space --id myspace \
    --backend playback --recording <recordingId>
```

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `CP_TOKEN` | Auth token for CP/gateway communication | `dev` |
| `CP_HOST` | Control plane bind host | `127.0.0.1` |
| `CP_PORT` | Control plane port | `18420` |
| `CP_URL` | Control plane HTTP URL | `http://127.0.0.1:18420` |
| `CP_WS_URL` | Control plane WebSocket URL | `ws://127.0.0.1:18420/ws` |
| `CP_STATE_DIR` | State/data directory | `~/.control-plane/state` |
| `CP_STATE_STORAGE` | Storage mode: `sqlite`, `files`, `auto` | `sqlite` |
| `CP_STATE_DB_PATH` | SQLite database file path | `<stateDir>/control-plane.db` |
| `CP_LOG_DIR` | Log directory | `~/.control-plane/logs` |
| `CP_GATEWAY_ID` | Gateway identifier | `discord-main` |
| `DISCORD_MASTER_TOKEN` | Discord master bot token (receives messages) | — |
| `DISCORD_BLASTER_TOKEN` | Discord blaster bot token (renders agent output) | — |
| `DISCORD_TOKEN` | Legacy single-bot token (fallback) | — |
| `CP_HOOK_EVENT_TIMEOUT_MS` | Hook event timeout | `1000` |
| `CP_HOOK_PERMISSION_TIMEOUT_MS` | Permission request timeout | `600000` |
| `CP_SPACES_HOME` | Spaces home directory (or `ASP_HOME`) | `~/.asp` |
| `CP_SPACES_REGISTRY_PATH` | Registry repo path override | `<aspHome>/repo` |
| `CP_SPACES_LOCK_DIR` | Per-project lock files | `<stateDir>/spaces` |
| `CP_SPACES_MATERIALIZE_TTL_MS` | Materialization cache TTL | `3600000` |
| `CP_SPACES_FETCH_REGISTRY` | Fetch registry updates | `1` |
| `CP_SPACES_REFRESH` | Force re-materialization | `0` |
| `VITE_SPACES_API_BASE` | Spaces UI API base URL | `''` (same origin) |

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

**Architecture:**
- `architecture/OVERVIEW.md` — Control plane data model and system graph
- `architecture/CLAWDIS-OVERVIEW.md` — Clawdis architecture (predecessor system)
- `architecture/SIDECAR_REWORK.md` — Master/Blaster preprocessing router design
- `architecture/admin-web-console-spec.md` — Admin UI specification

**Reference:**
- `reference/HOOKS-OVERVIEW.md` — Claude Code hooks integration
- `reference/PI-ARCH.md` / `reference/PI-OVERVIEW.md` — Pi session backend details
- `reference/CONTROL_PLANE_API.md` — Control plane REST API guide
- `reference/DEBUG_DISCORD_PI.md` — Discord + pi-session debugging

**Specs:**
- `specs/` — Active specifications for task management features
