# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Rex bridges Discord to local Claude Code sessions via tmux and hooks. Each Discord channel maps to a separate project directory with its own Claude session. Claude Code is unaware of Discord; hooks intercept all tool calls and responses, forwarding them to the bot for progressive message updates.

## Default Behaviors

- **Discord channel**: All Discord messages should go to channel `rex` unless stated otherwise
- **Image sharing**: Any time an image is created/generated, automatically send it to Discord
- **Image output**: Save generated images to `./images/` directory (e.g., `--output ./images/my-image.png`)

## Project Metadata

Use these defaults when invoking tools for this project:

| Tool | Default | Notes |
|------|---------|-------|
| todocli | Project: `rex` | Kanban-style board. New todos go to "Ideas" section unless specified |

**todocli sections:** Ideas → To Do → Doing → Done

## Build and Development Commands

```bash
# Build all packages
npm run build

# Watch mode for development
npm run dev

# Lint with Biome
npm run lint
npm run lint:fix

# Type checking
npm run typecheck
```

## Package Architecture

This is a monorepo with npm workspaces. All packages use ES modules (`"type": "module"`) and TypeScript with project references.

```
packages/
├── shared/     # @rex/shared - Types, IPC protocol, transcript parsing
├── hooks/      # @rex/hooks - CLI invoked by Claude Code hooks, POSTs events to bot
├── bot/        # @rex/bot - Discord client, Express server for hook events, tmux management
└── cli/        # @rex/cli - Management CLI (rex add-project, rex start, etc.)
```

**Dependency flow:** `shared` ← `hooks` ← `bot` ← `cli`

### Key Bot Files

| File | Purpose |
|------|---------|
| `packages/bot/src/index.ts` | Discord client, message/reaction handlers |
| `packages/bot/src/discord.ts` | MessageUpdater class, progressive updates |
| `packages/bot/src/sessions.ts` | tmux session management |
| `packages/bot/src/event-handler.ts` | Express routes for hook events |
| `packages/bot/src/state.ts` | Project and message state management |

## Key Concepts

### Hook Event Flow
1. User sends Discord message in a project channel
2. Bot creates placeholder message, routes to tmux session running Claude
3. Claude Code hooks fire on tool use, POSTing to `http://localhost:7420/event`
4. Bot updates Discord message progressively (tool status → "✅ Complete")
5. Final response sent as new message(s), chunked if >2000 chars (Discord limit)

### Permission Flow
When Claude requests permission (e.g., for Bash commands):
1. Bot shows permission request with ✅/❌ reactions
2. User reacts or sends Y/N text response
3. Bot sends approval/denial to tmux session
4. Claude continues or aborts based on decision

### Project Registration
Projects are registered via `rex add-project <path>`. This:
- Creates a Discord channel (or finds existing)
- Maps channel → project in `state/projects.json`
- Installs hooks in `<project>/.claude/settings.json`

### tmux Sessions
Each project gets a dedicated tmux session (`rex-<project-name>`) running Claude Code. Sessions are created lazily on first message and persist for debugging.

## Code Style

- Biome for linting/formatting (tabs, single quotes, semicolons)
- Line width: 100 characters
- TypeScript strict mode with NodeNext module resolution

## Environment Variables

Copy `.env.example` to `.env`:
- `DISCORD_TOKEN` - Bot token from Discord Developer Portal
- `DISCORD_GUILD_ID` - Server ID
- `REX_STATE_DIR` - Runtime state directory (default: `./state`)
- `REX_BOT_PORT` - Hook receiver port (default: `7420`)

## Hook Events

| Hook | Purpose |
|------|---------|
| PreToolUse | Edit message: "Running {tool}..." |
| PermissionRequest | Add reaction buttons, wait for approval |
| PostToolUse | Edit message: "{tool} completed" with summary |
| Stop | Parse transcript, show final response |

See `HOOKS-OVERVIEW.md` for complete Claude Code hooks reference.

## State Files

```
state/
├── projects.json           # Channel → project mapping
└── messages/
    └── {projectId}.json    # Current message state per project
```

## tmux Commands

```bash
# Attach to a Rex session for debugging
tmux attach -t rex-<project-name>

# Send multiline to Claude (Ctrl+J for newline, Enter to submit)
tmux send-keys -t rex-<project> "line 1" C-j "line 2" Enter

# Capture what Claude is currently showing
tmux capture-pane -pt rex-<project> -a
```

See `TMUX.md` for detailed tmux I/O patterns.

## Testing and Debugging

```bash
# Kill any existing bot process and start fresh
lsof -ti:7420 | xargs kill -9 2>/dev/null
npm run dev

# Attach to tmux session while bot is running (both can interact)
tmux attach -t rex-<project>

# Watch for permission approval in logs
# Look for: "[rex] Permission approved for <project>"
```
