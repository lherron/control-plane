# @lherron/gateway-terminal

Terminal-based gateway for Rex control-plane. Provides an interactive TUI (Text User Interface) for managing Rex runs from the command line.

## Features

- **Watch mode**: Follow space activity and focus on the highest-priority run
- **Attach mode**: Pin the UI to a specific run
- **Cross-gateway observability**: See runs started from other gateways (e.g., Discord) in real time
- **Permission handling**: Approve/deny permission requests directly from the terminal
- **Command support**: Send `/rex` commands (status, restart, etc.)
- **Automatic reconnection**: Recovers from control-plane disconnects with exponential backoff

## Installation

```bash
npm install @lherron/gateway-terminal
```

## Usage

### Basic Usage (Watch Mode)

```bash
rex-gateway-terminal --space my-space
```

### Attach to a Specific Run

```bash
rex-gateway-terminal --space my-space --attach <runId>
```

## CLI Options

| Option | Description |
|--------|-------------|
| `--space <spaceId>` | **Required.** Space ID to watch/attach |
| `--attach <runId>` | Attach to a specific run |
| `--watch` | Watch mode (default when `--attach` is omitted) |
| `--ws <url>` | WebSocket URL for control-plane (overrides `REX_CP_WS_URL`) |
| `--gateway-id <id>` | Gateway ID (default: `terminal-<uuid8>`) |

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `REX_CP_WS_URL` | Yes* | WebSocket URL for control-plane (`--ws` overrides) |
| `REX_TOKEN` | Yes | Authentication token for control-plane |
| `REX_GATEWAY_ID` | No | Default gateway ID (can override with `--gateway-id`) |

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Ctrl+C` | Exit |
| `Tab` | Cycle focus: Output → Actions/Input |
| `↑/↓` | Scroll output (when focused) |
| `PgUp/PgDn` | Scroll output by 10 lines |
| `←/→` or `h/l` | Select action (when actions focused) |
| `Enter` | Submit action or input |

## Commands

Type `/rex <command>` in the input area to send commands:

- `/rex status` - Show current run status
- `/rex restart` - Restart the current run

## Connection States

The terminal displays connection status in the header:

- **● Connected** - Active connection to control-plane
- **Connecting...** - Initial connection in progress
- **Reconnecting...** - Lost connection, attempting to reconnect
- **○ Disconnected** - No connection (input disabled)

The terminal automatically reconnects with exponential backoff (1s → 2s → 4s → ... → 30s max).

## Layout

```
┌─────────────────────────────────────────────────────────────┐
│ ● Connected │ my-space (watch)     run:abc123 phase:progress │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  Output Area (scrollable)                                   │
│  - Shows current render frame                               │
│  - Markdown, code blocks, progress indicators               │
│                                                             │
├─────────────────────────────────────────────────────────────┤
│ > [Input Area] or [Actions: Allow | Deny | Always Allow]    │
├─────────────────────────────────────────────────────────────┤
│ Subscribed │ Tab: switch focus │ Ctrl+C: exit               │
└─────────────────────────────────────────────────────────────┘
```

## Example Session

```bash
# Set environment variables
export REX_CP_WS_URL="ws://localhost:8080/ws"
export REX_TOKEN="your-auth-token"

# Start watching a space
rex-gateway-terminal --space my-ai-space

# Or attach to a specific run
rex-gateway-terminal --space my-ai-space --attach run-abc12345
```
