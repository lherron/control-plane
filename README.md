# Rex vNext (re-architecture worktree)

Rex vNext is split into:
- **Gateway Adapters** (Discord today) that translate inbound UI events into a normalized model and render UI-agnostic frames.
- **Control Plane** (server) that owns projects/bindings, run queue/state, hook ingestion, permission workflow, rendering, and session lifecycle.
- **Hooks Runtime + `rex-hook`** invoked by external Claude Code hooks (stdin JSON → CP HTTP). PermissionRequest blocks until a decision.
- **Session backends** (agent-sdk, pi, playback, mock) behind `SessionBackend`.
- **Sidecar** (OOB worker) for restart/status/expand/summarize (pi-agent adapter is stubbed for now).

## Monorepo packages
- `packages/shared`: types (Envelope, Render IR, NormalizedInput, etc.)
- `packages/protocol`: zod schemas for WS/HTTP payloads
- `packages/control-plane`: WS + HTTP server + core services
- `packages/gateway-core`: WS client + envelope helpers
- `packages/gateway-discord`: Discord gateway implementation
- `packages/hooks-runtime`: hook stdin parsing + HTTP client helpers
- `packages/hooks-bin`: `rex-hook` binary (Claude Code hooks entrypoint)
- `packages/session-agent-sdk`: agent-sdk backend
- `packages/session-pi`: pi backend
- `packages/sidecar`: orchestrator + worker + pi-agent adapter boundary
- `packages/cli`: `rex` CLI (projects/bindings/status/ledger)

## Quickstart (dev)
1. `npm install && npm run build`
2. Start CP:
   - `REX_TOKEN=dev REX_CP_PORT=7420 npm run start:cp`
3. Register a project + bind a Discord channel:
   - `REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js project add /path/to/project --id myproj --backend agent-sdk`
   - `REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js bind discord <guildId> <channelId> myproj --gateway discord-main`
4. Start Discord gateway:
   - `DISCORD_TOKEN=... REX_TOKEN=dev REX_GATEWAY_ID=discord-main REX_CP_WS_URL=ws://127.0.0.1:7420/ws npm run start:discord`
5. (Optional) Configure external Claude Code hooks to run `rex-hook`:
   - See `.claude/settings.json` (it points at `packages/hooks-bin/dist/index.js`).

## Recording + playback (renderer iteration)
Rex can record full Claude Code hook payloads to disk and replay them through the same render pipeline.

1. Start/stop a recording for a project:
   - `REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js record start --project myproj --name "ui-pass-1"`
   - `REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js record stop --project myproj`
   - `REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js record list`
2. Switch a project to the `playback` session backend (replays the next recorded segment per prompt):
   - `REX_CP_URL=http://127.0.0.1:7420 REX_TOKEN=dev node packages/cli/dist/index.js project add /path/to/project --id myproj --backend playback --recording <recordingId>`
