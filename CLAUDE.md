# CLAUDE.md



## WRKQ Usage Reference

** ALWAYS USE WRKQ TO TRACK YOUR TASK **

Run `wrkq info` for instructions on using wrkq.

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Space Overview

Rex vNext bridges interactive frontends (Discord today; Slack/terminal later) to in-process sessions (agent-sdk or pi). The architecture separates concerns into:

- **Gateway Adapters** - Platform-specific UIs that translate inbound events into a normalized model and render UI-agnostic frames
- **Control Plane** - Frontend-agnostic orchestration: routing, run queue/state, session lifecycle, hook ingestion, permission workflow, and rendering
- **Hooks Runtime + `rex-hook`** - Optional binary for external Claude Code hooks; parses stdin JSON, posts events to CP over HTTP, blocks on PermissionRequest until decision
- **Session Backend** - agent-sdk, pi, playback, or mock behind a `SessionBackend` interface
- **Sidecar (Master/Blaster)** - Preprocessing router that triages incoming messages; simple queries handled by Master (fast, cheap), complex tasks routed to Blaster (full agent)

## Quick Reference

```bash
just                            # List all available commands
just projects                   # List CP-managed projects with their configs
```

## Build and Development

```bash
bun install && bun run build    # Build all packages
bun run dev                     # Watch mode + start control plane
bun run lint                    # Biome linting
bun run lint:fix                # Auto-fix lint issues
bun run typecheck               # Type check without emit
bun run test                    # Build then run integration tests
```

### Running Services

```bash
# Start Control Plane
CP_TOKEN=dev CP_PORT=18420 bun run start:cp

# Start Discord Gateway (requires CP running)
DISCORD_MASTER_TOKEN=... DISCORD_BLASTER_TOKEN=... CP_TOKEN=dev CP_GATEWAY_ID=discord-main CP_WS_URL=ws://127.0.0.1:18420/ws bun run start:discord

# CLI operations (spaces/bindings)
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev node packages/cli/dist/index.js space add /path/to/space --id myspace
CP_URL=http://127.0.0.1:18420 CP_TOKEN=dev node packages/cli/dist/index.js bind discord <guildId> <channelId> myspace --gateway discord-main
```

### Control Plane API (curl)

Use the `x-cp-token` header for authentication when calling the Control Plane API directly:

```bash
# Get project list
curl -s 'http://127.0.0.1:18420/admin/wrkq/projects' -H 'x-cp-token: dev' | jq .

# Get tasks for a project
curl -s 'http://127.0.0.1:18420/admin/wrkq/<projectId>/tasks' -H 'x-cp-token: dev' | jq .

# Update a task
curl -s -X PATCH 'http://127.0.0.1:18420/admin/wrkq/<projectId>/tasks/<taskId>' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{"state":"in_progress"}' | jq .

# Get task details
curl -s 'http://127.0.0.1:18420/admin/wrkq/<projectId>/tasks/<taskId>' -H 'x-cp-token: dev' | jq .
```

**Note:** Dev stack uses port 18420, stable stack uses port 8420.

### Work Items

Work items link wrkq tasks to control-plane for role-based execution tracking. To create a work item from a wrkq task:

```bash
# 1. Get the task UUID from wrkq
wrkq cat T-00123
# Note the uuid field from output

# 2. Create work item via API
curl -s 'http://127.0.0.1:18420/admin/work-items/by-wrkq' \
  -H 'x-cp-token: dev' \
  -H 'Content-Type: application/json' \
  -d '{
    "projectId": "<cp-project-id>",
    "sourceRef": {
      "dbPath": "/Users/lherron/praesidium/var/db/wrkq.db",
      "taskUuid": "<task-uuid-from-step-1>"
    }
  }' | jq .
```

**Note:** The `projectId` is the control-plane project ID (e.g., `control-plane`, `wrkq`, `rex-bootstrap`), not the wrkq project ID (e.g., `P-00015`). Use `curl -s 'http://127.0.0.1:18420/admin/projects' -H 'x-cp-token: dev' | jq '.[].projectId'` to list valid project IDs.

### Running Tests

```bash
bun run test                    # All integration tests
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

Monorepo with Bun workspaces. All packages use ES modules and TypeScript with project references.

```
packages/
├── shared/              # @lherron/shared - Core types (Envelope, Render IR, NormalizedInput)
├── protocol/            # @lherron/protocol - Zod schemas for WS/HTTP payloads
├── control-plane/       # @lherron/control-plane - WS + HTTP server + core services
├── gateway-core/        # @lherron/gateway-core - WS client + envelope helpers
├── gateway-discord/     # @lherron/gateway-discord - Discord gateway with dual-bot (Master/Blaster) support
├── hooks-runtime/       # @lherron/hooks-runtime - Hook stdin parsing + HTTP client helpers
├── hooks-bin/           # @lherron/hooks-bin - rex-hook binary (Claude Code hooks entrypoint)
├── session-agent-spaces/ # @lherron/session-agent-spaces - ASP session backend adapter
├── sidecar/             # @lherron/sidecar - Master/Blaster triage + responder (HybridTriageService, BasicSidecarResponder)
└── cli/                 # @lherron/cli - rex CLI (spaces/bindings/status/ledger)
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

### Master/Blaster Model (Sidecar)

From Mad Max: Beyond Thunderdome - "Master Blaster runs Bartertown."

```
        ┌─────────────┐
        │   MASTER    │  ← Small, smart, makes decisions
        │  (Sidecar)  │     Handles simple queries directly
        └──────┬──────┘
               │ routes complex work to
        ┌──────▼──────┐
        │   BLASTER   │  ← Big, powerful, does heavy work
        │   (Agent)   │     Full pi-session runs
        └─────────────┘
```

**Master** triages every incoming message:
- Commands (`/status`, `/help`, `/restart`) → Master responds directly
- Simple queries (greetings, time, "what are you working on?") → Master responds
- Code tasks, debugging, multi-step work → Routed to Blaster

**Discord dual-bot architecture:** Master and Blaster are separate Discord bots so both can have interactive buttons. Set `DISCORD_MASTER_TOKEN` and `DISCORD_BLASTER_TOKEN`.

**Enabling sidecar:** Add to space config (`~/.control-plane/state/spaces/<id>/space.json`):
```json
{
  "sidecar": {
    "enabled": true,
    "mode": "rules"
  }
}
```

Modes: `rules` (pattern matching only), `llm` (classifier), `hybrid` (rules first, then LLM)

## Environment Variables

```bash
# Control Plane
CP_TOKEN=dev                            # Auth token for gateways/hooks
CP_HOST=127.0.0.1                       # CP bind address
CP_PORT=18420                            # CP port
CP_STATE_DIR=~/.control-plane/state     # Space/binding persistence

# Hooks
CP_URL=http://127.0.0.1:18420            # CP URL for hooks
CP_HOOK_EVENT_TIMEOUT_MS=1000           # Best-effort event timeout
CP_HOOK_PERMISSION_TIMEOUT_MS=600000    # Permission long-poll timeout

# Discord Gateway (Master/Blaster dual-bot)
DISCORD_MASTER_TOKEN=...                # Master bot - receives messages, handles sidecar responses
DISCORD_BLASTER_TOKEN=...               # Blaster bot - renders agent responses
DISCORD_TOKEN=...                       # Legacy single-bot fallback (if BLASTER not set)
CP_GATEWAY_ID=discord-main              # Gateway identifier
CP_WS_URL=ws://127.0.0.1:18420/ws        # CP WebSocket URL
```

## Code Style

- Biome for linting/formatting
- Tabs, single quotes, semicolons
- Line width: 100 characters
- TypeScript strict mode with NodeNext module resolution

## Git Commits

- Do NOT add "Generated with Claude Code" footers to commit messages
- Do NOT add "Co-Authored-By: Claude" lines to commit messages
- Keep commit messages clean and focused on describing the changes

## Debugging

### Control Plane Crashes

**Always review logs before restarting the control-plane if it crashes.** This helps identify the root cause rather than just masking the issue.

```bash
# Check CP logs for crash reason
tail -100 ~/.control-plane/logs/cp.log

# Check gateway logs for related errors
tail -100 ~/.control-plane/logs/gateway.log

# Only restart after understanding the issue
just restart
```

### Discord + Pi-Session Debugging

For debugging the Discord gateway with pi-session backends, see [docs/reference/DEBUG_DISCORD_PI.md](docs/reference/DEBUG_DISCORD_PI.md).

Quick reference:
```bash
# Send test message via virtu bot
./scripts/virtu-send.sh --channel <channel-id> "Test prompt"

# Check gateway render logs
grep "gw.session.render" ~/.control-plane/logs/gateway.log | tail -10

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
