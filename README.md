# Rex vNext (re-architecture worktree)

Rex vNext is a modular architecture for running AI coding agents with multi-gateway support:

- **Gateway Adapters** (Discord, Terminal) translate inbound UI events into a normalized model and render UI-agnostic frames.
- **Control Plane** (server) owns spaces/bindings, run queue/state, hook ingestion, permission workflow, rendering, and session lifecycle.
- **Hooks Runtime + `rex-hook`** invoked by external Claude Code hooks (stdin JSON → CP HTTP). PermissionRequest blocks until a decision.
- **Session backends** (agent-sdk, pi, playback, mock) behind `SessionBackend` interface.
- **Sidecar** (OOB worker) for restart/status/expand/summarize.
- **Admin UI** React-based web console for monitoring and managing Rex.

## Monorepo Packages

| Package | Description |
|---------|-------------|
| `packages/shared` | Types (Envelope, Render IR, NormalizedInput, etc.) |
| `packages/protocol` | Zod schemas for WS/HTTP payloads |
| `packages/control-plane` | WS + HTTP server + core services |
| `packages/gateway-core` | WS client + envelope helpers |
| `packages/gateway-discord` | Discord gateway implementation |
| `packages/gateway-terminal` | Terminal/CLI gateway (Ink-based) |
| `packages/hooks-runtime` | Hook stdin parsing + HTTP client helpers |
| `packages/hooks-bin` | `rex-hook` binary (Claude Code hooks entrypoint) |
| `packages/session-agent-sdk` | Anthropic agent-sdk backend |
| `packages/session-pi` | Pi coding agent backend |
| `packages/sidecar` | Orchestrator + worker + pi-agent adapter |
| `packages/cli` | `rex` CLI (spaces/bindings/status/ledger/record) |
| `packages/admin-ui` | React admin web console (Vite + Tailwind) |
| `packages/text-viewer` | Text-based log/output viewer |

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
