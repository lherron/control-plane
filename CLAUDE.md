# CLAUDE.md



## WRKQ Usage Reference

** ALWAYS USE WRKQ TO TRACK YOUR TASK **

@WRKQ-USAGE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Space Overview

Rex vNext bridges interactive frontends (Discord today; Slack/terminal later) to in-process sessions (agent-sdk or pi). The architecture separates concerns into:

- **Gateway Adapters** - Platform-specific UIs that translate inbound events into a normalized model and render UI-agnostic frames
- **Control Plane** - Frontend-agnostic orchestration: routing, run queue/state, session lifecycle, hook ingestion, permission workflow, and rendering
- **Hooks Runtime + `rex-hook`** - Optional binary for external Claude Code hooks; parses stdin JSON, posts events to CP over HTTP, blocks on PermissionRequest until decision
- **Session Backend** - agent-sdk, pi, playback, or mock behind a `SessionBackend` interface
- **Sidecar** - Out-of-band worker for restart/status/expand/summarize (pi-agent adapter stubbed)

## Build and Development

```bash
npm install && npm run build    # Build all packages
npm run dev                     # Watch mode + start control plane
npm run lint                    # Biome linting
npm run lint:fix                # Auto-fix lint issues
npm run typecheck               # Type check without emit
npm run test                    # Build then run integration tests
```

### Running Services

```bash
# Start Control Plane
REX_TOKEN=dev REX_CP_PORT=7420 npm run start:cp

# Start Discord Gateway (requires CP running)
DISCORD_TOKEN=... REX_TOKEN=dev REX_GATEWAY_ID=discord-main REX_CP_WS_URL=ws://127.0.0.1:7420/ws npm run start:discord

# CLI operations (spaces/bindings)
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js space add /path/to/space --id myspace
REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js bind discord <guildId> <channelId> myspace --gateway discord-main
```

### Running Tests

```bash
npm run test                    # All integration tests
node --test tests/integration/hooks-bin.test.js    # Single test file

# Render pipeline tests
just test-render-local          # Local test (no infra needed)
just test-e2e-mock              # E2E with mock gateway (starts own CP)
just test-e2e-discord <gw> <ch> # Full E2E to real Discord

# To find gateway-id and channel-id:
just bindings
```

### E2E Discord Testing

The render pipeline can be tested end-to-end with real Discord messages:

```bash
# 1. Start infrastructure
just up

# 2. Find your gateway and channel IDs
just bindings
# Output: {"gatewayId":"discord-xxx","conversation":{"channelId":"123..."}}

# 3. Run the test (sends messages to Discord)
just test-e2e-discord discord-xxx 123456789

# 4. Optionally use a custom transcript
just test-e2e-discord discord-xxx 123456789 /path/to/transcript.jsonl
```

Test fixtures are in `tests/fixtures/`:
- `transcript-with-code.jsonl` - Sample transcript with nested code blocks
- Add new `.jsonl` transcripts to test different rendering scenarios

## Package Architecture

Monorepo with npm workspaces. All packages use ES modules and TypeScript with project references.

```
packages/
├── shared/              # @lherron/shared - Core types (Envelope, Render IR, NormalizedInput)
├── protocol/            # @lherron/protocol - Zod schemas for WS/HTTP payloads
├── control-plane/       # @lherron/control-plane - WS + HTTP server + core services
├── gateway-core/        # @lherron/gateway-core - WS client + envelope helpers
├── gateway-discord/     # @lherron/gateway-discord - Discord gateway implementation
├── hooks-runtime/       # @lherron/hooks-runtime - Hook stdin parsing + HTTP client helpers
├── hooks-bin/           # @lherron/hooks-bin - rex-hook binary (Claude Code hooks entrypoint)
├── session-agent-sdk/   # @lherron/session-agent-sdk - agent-sdk backend
├── session-pi/          # @lherron/session-pi - pi backend
├── sidecar/             # @lherron/sidecar - OOB orchestrator + worker + pi-agent adapter
├── cli/                 # @lherron/cli - rex CLI (spaces/bindings/status/ledger)
├── agent-spaces/        # @lherron/agent-spaces - Composable expertise modules library
└── asp-cli/             # @lherron/asp-cli - Agent Spaces CLI (asp command)
```

**Dependency flow:** `shared` ← `protocol` ← other packages; `control-plane` depends on `protocol`, session backends, `sidecar`

## Key Concepts

### Transport Architecture
- **Gateway ↔ CP**: WebSocket JSON event stream (bidirectional streaming)
- **Hooks ↔ CP**: HTTP (simple for short-lived processes; PermissionRequest uses long-poll)

### Run Model
- One active run per space; additional inputs are queued
- Run states: `queued` → `injecting` → `running` ↔ `awaiting_permission` → `completed/failed/cancelled`
- Hook events are attributed to the active run for that space

### Permission Flow
1. Claude Code invokes PermissionRequest hook
2. `rex-hook` posts `/hooks/permission` (blocking)
3. CP emits `cp.render` frame with actions to gateway
4. User clicks approve/deny → gateway sends `gateway.action`
5. CP resolves permission and responds to blocked HTTP request
6. Hook prints decision-control JSON to stdout, exits 0

### Render Pipeline
CP emits UI-agnostic `RenderFrame` objects; gateways render them appropriately. Frame phases: `queued`, `progress`, `permission`, `final`, `error`.

## Environment Variables

```bash
# Control Plane
REX_TOKEN=dev                           # Auth token for gateways/hooks
REX_CP_HOST=127.0.0.1                   # CP bind address
REX_CP_PORT=7420                        # CP port
REX_STATE_DIR=~/.rex/state              # Space/binding persistence

# Hooks
REX_CP_URL=http://127.0.0.1:7420        # CP URL for hooks
REX_HOOK_EVENT_TIMEOUT_MS=1000          # Best-effort event timeout
REX_HOOK_PERMISSION_TIMEOUT_MS=600000   # Permission long-poll timeout

# Discord Gateway
DISCORD_TOKEN=...                       # Discord bot token
REX_GATEWAY_ID=discord-main             # Gateway identifier
REX_CP_WS_URL=ws://127.0.0.1:7420/ws    # CP WebSocket URL

# Agent Spaces
ASP_ROOT_DIR=~/.asp                     # Agent spaces root directory
ASP_CATALOG_DIR=~/.asp/catalog          # Catalog directory
ASP_SPACES_DIR=~/.asp/spaces            # Spaces directory
```

## Agent Spaces

Agent Spaces provides composable expertise modules for Claude Code. Spaces can be composed together when creating bindings.

### CLI Commands (asp)

```bash
# Catalog management
asp catalog list                        # List all catalog items
asp catalog add skill my-skill ./skill.md
asp catalog add hook my-hook ./hook.ts
asp catalog remove skill:my-skill

# Space management
asp init my-space                       # Create a new space
asp use skill:coding hook:format -s my-space
asp drop skill:coding -s my-space
asp list -s my-space
asp spaces                              # List all spaces

# Build and run
asp build my-space -o ./dist            # Build to Claude Code plugin
asp resolve coding debugging            # Preview merge
asp run coding debugging                # Run Claude Code with spaces
```

### Composed Space Bindings

Discord channels can be bound to multiple composed spaces:

```bash
# Bind with composed spaces (new model)
REX_TOKEN=dev node packages/cli/dist/index.js bind discord <guildId> <channelId> \
  --spaces coding,debugging --root /path/to/workdir --gateway discord-main

# The effective spaceId is the first space in the array (e.g., "coding")
```

### File Structure

```
~/.asp/
├── catalog/
│   ├── skills/           # Markdown skill definitions
│   ├── hooks/            # TypeScript hook implementations
│   ├── tools/            # MCP tool configurations
│   └── commands/         # Custom slash commands
└── spaces/
    └── my-space/
        └── space.json    # Space configuration
```

## Code Style

- Biome for linting/formatting
- Tabs, single quotes, semicolons
- Line width: 100 characters
- TypeScript strict mode with NodeNext module resolution

## Discord + Pi-Session Debugging

For debugging the Discord gateway with pi-session backends, see [docs/DEBUG_DISCORD_PI.md](docs/DEBUG_DISCORD_PI.md).

Quick reference:
```bash
# Send test message via virtu bot
./scripts/virtu-send.sh --channel <channel-id> "Test prompt"

# Check gateway render logs
grep "gw.session.render" ~/.rex/logs/gateway.log | tail -10

# Screenshot Discord window (get coords first via osascript)
screencapture -x -R <x>,<y>,<w>,<h> /tmp/discord.png
```

## Space Metadata

| Tool | Default | Notes |
|------|---------|-------|
| todocli | Space: `rex` | Kanban board: Ideas → To Do → Doing → Done |

## Default Behaviors

- **Discord channel**: Messages go to channel `rex` unless stated otherwise
- **Image sharing**: Generated images should be sent to Discord automatically
- **Image output**: Save to `./images/` directory
