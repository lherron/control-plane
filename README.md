# Praesidium Control Plane

A multi-agent session orchestration platform. The control plane coordinates AI coding agents across multiple communication gateways (Discord, terminal), managing session lifecycle, run queues, permission workflows, and hook ingestion.

## Architecture

```
                        ┌──────────────┐
                        │     CLI      │
                        └──────┬───────┘
                               │
              ┌────────────────┴─────────────────┐
              │         Control Plane             │
              │  ┌────────┐ ┌────────┐ ┌───────┐ │
              │  │Gateway │ │  Run   │ │Permis-│ │
              │  │ Server │ │Manager │ │sions  │ │
              │  └────────┘ └────────┘ └───────┘ │
              └──────┬──────────┬────────────┬───┘
                     │          │            │
              ┌──────┴───┐  ┌──┴─────┐  ┌───┴────┐
              │ Gateway  │  │Session │  │ Hooks  │
              │  Core    │  │Backends│  │Runtime │
              └──┬───┬───┘  └────────┘  └───┬────┘
                 │   │                      │
          ┌──────┘   └──────┐          ┌────┘
          ▼                 ▼          ▼
   ┌──────────┐     ┌──────────┐  ┌────────┐
   │ Discord  │     │ Terminal │  │rex-hook│
   │ Gateway  │     │ Gateway  │  │  (bin) │
   └──────────┘     └──────────┘  └────────┘
```

## Packages

| Package | Description |
|---------|-------------|
| `@lherron/shared` | Core types and utilities |
| `@lherron/control-plane` | Central orchestration server |
| `@lherron/gateway-core` | WebSocket client base for gateways |
| `@lherron/gateway-discord` | Discord bot gateway |
| `@lherron/gateway-terminal` | Terminal/CLI gateway (Ink-based) |
| `@lherron/hooks-runtime` | Hook utility library |
| `@lherron/hooks-bin` | `rex-hook` binary for Claude Code hooks |
| `@lherron/session-agent-spaces` | Agent Spaces session backend |
| `@lherron/text-viewer` | Text-based log/output viewer |
| `@lherron/cli` | CLI for managing spaces and bindings |
| `@rex/admin-ui` | React admin web console (private) |

## Quickstart

### Prerequisites

- [Bun](https://bun.sh/) >= 1.2
- Node.js >= 22

### Install and Build

```bash
bun install
bun run build
```

### Configure Environment

```bash
cp .env.example .env
# Edit .env with your tokens
```

### Start the Control Plane

```bash
CP_TOKEN=dev CP_PORT=18420 bun run start:cp
```

### Start a Gateway

**Discord:**
```bash
DISCORD_MASTER_TOKEN=... DISCORD_BLASTER_TOKEN=... \
  CP_TOKEN=dev CP_GATEWAY_ID=discord-main \
  CP_WS_URL=ws://127.0.0.1:18420/ws bun run start:discord
```

**Admin UI:**
```bash
bun run start:admin
# Opens at http://localhost:5173
```

### Register a Project and Bind a Channel

```bash
# Add a project
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js space add /path/to/project --id myproject

# Bind Discord channel to project
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev \
  node packages/cli/dist/index.js bind discord <guildId> <channelId> myproject --gateway discord-main
```

## Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `CP_TOKEN` | Auth token for CP/gateway communication | `dev` |
| `CP_HOST` | Control plane bind host | `127.0.0.1` |
| `CP_PORT` | Control plane port | `18420` |
| `CP_URL` | Control plane HTTP URL | `http://127.0.0.1:18420` |
| `CP_WS_URL` | Control plane WebSocket URL | `ws://127.0.0.1:18420/ws` |
| `CP_STATE_DIR` | State/data directory | `~/.control-plane/state` |
| `CP_GATEWAY_ID` | Gateway identifier | `discord-main` |
| `DISCORD_MASTER_TOKEN` | Discord master bot token (receives messages) | — |
| `DISCORD_BLASTER_TOKEN` | Discord blaster bot token (renders agent output) | — |
| `CP_HOOK_EVENT_TIMEOUT_MS` | Hook event timeout | `1000` |
| `CP_HOOK_PERMISSION_TIMEOUT_MS` | Permission request timeout | `600000` |

See `.env.example` for the full list.

## Development

```bash
# Type check
bun run typecheck

# Lint
bun run lint
bun run lint:fix

# Run tests (builds first)
bun run test

# Dev mode (watch + auto-restart)
bun run dev
```

## License

[MIT](LICENSE)
