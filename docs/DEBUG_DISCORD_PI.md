# Discord + Session Backend Debug Loop

This document describes the debugging workflow for testing the Discord gateway with session backends (pi-session, tmux-session, agents-sdk-session).

## Overview

The debug loop uses four components:
1. **virtu** - Test bot for sending messages to Discord channels
2. **osascript/screencapture** - macOS screenshot capture of Discord window
3. **Discord gateway logs** - View rendered events and Discord API calls
4. **Control plane logs** - View pi-session events being emitted

## Setup

### Prerequisites
- Rex infrastructure running (`just up`)
- Discord gateway connected
- Project with session backend registered and bound to Discord channel

### Test Channels
| Project | Channel ID | Backend |
|---------|------------|---------|
| dnd-friends | 1452036862813409310 | pi-session |
| rex-rearch | 1450887352795795526 | tmux-session |
| evaiskills | 1450525364370800670 | agents-sdk-session |

### virtu Bot
The virtu bot sends messages to Discord channels for testing without manual interaction:

```bash
# Send a message to a channel
./scripts/virtu-send.sh --channel <channel-id> "Your message here"

# Example
./scripts/virtu-send.sh --channel 1452036862813409310 "What is 2+2?"
```

## Debug Loop

### 1. Send Test Message
```bash
./scripts/virtu-send.sh --channel <channel-id> "Test prompt"
```

### 2. Check Control Plane Logs
View events being emitted by the pi-session:
```bash
# All recent events for a project
grep "dnd-friends" ~/.rex/logs/cp.log | tail -30

# Specific event types
grep "event-hub.emit" ~/.rex/logs/cp.log | tail -20

# Tool execution events
grep "tool_execution" ~/.rex/logs/cp.log | tail -10
```

### 3. Check Gateway Logs
View events received and rendered by Discord gateway:
```bash
# Session events received
grep "session.event.received" ~/.rex/logs/gateway.log | tail -20

# Render calls
grep "gw.session.render" ~/.rex/logs/gateway.log | tail -10

# Discord API errors
grep "error\|rate_limit" ~/.rex/logs/gateway.log | tail -10
```

### 4. Screenshot Discord Window
Capture the Discord window to see actual rendered output:

```bash
# Get Discord window bounds
osascript -e 'tell application "System Events" to tell process "Discord"
    set winPos to position of window 1
    set winSize to size of window 1
    return {item 1 of winPos, item 2 of winPos, item 1 of winSize, item 2 of winSize}
end tell'
# Returns: x, y, width, height

# Screenshot just the Discord window
screencapture -x -R <x>,<y>,<width>,<height> /tmp/discord-screenshot.png

# Example (coordinates from above command)
screencapture -x -R 3236,355,1016,1023 /tmp/discord-screenshot.png
```

## Common Issues

### Message Updates Slow / Rate Limited
Discord rate limits message edits (~5 per 5 seconds). Add throttling:
```typescript
const RENDER_THROTTLE_MS = 750; // Min time between Discord edits
```

### Tool Output Not Showing
Check `tool_execution_end` events have `result.content` populated:
```bash
grep "tool_execution_end" ~/.rex/logs/gateway.log | tail -5
```

Pi-session may send output in `result.details.content` instead of `result.content`.

### Streamed Content Overwritten
Check for empty `message_end` or `run_completed` events overwriting accumulated content:
```bash
grep "message_end\|run_completed" ~/.rex/logs/cp.log | tail -10
```

### Bot Messages Ignored
Discord gateway filters bot messages by default. virtu bot (ID: `1165644636807778414`) is allowlisted. Other bots are ignored to prevent loops.

### Duplicate Content in Discord Messages
**Symptom:** Tool output or assistant prose appears 2x, 3x, or 4x in Discord.

**Cause 1: Extra chunks not managed**
Each render that exceeds max chars sends NEW messages for overflow chunks. These accumulate.
```bash
# Check chunk counts in render logs
grep "render.content" ~/.rex/logs/gateway.log | tail -10
# Look for chunksCount > 1
```
**Fix:** Track `extraMessageIds` per run and edit/delete on subsequent renders.

**Cause 2: Race condition with async renders**
Multiple renders fire within milliseconds. Both see `extraMessageIds = []` before either completes.
```bash
# Check render timestamps - look for renders within 1-10ms of each other
grep "gw.session.render" ~/.rex/logs/gateway.log | tail -20
```
**Fix:** Serialize renders per run with a queue (`queueRender` function).

### Permission Buttons Not Appearing
**Symptom:** Permission request received but no Approve/Deny buttons in Discord.

**Cause 1: Permission render throttled**
Permission phase comes right after progress render and gets throttled.
```bash
# Check if permission render happened
grep "phase.*permission" ~/.rex/logs/gateway.log | tail -5
```
**Fix:** Skip throttling for `permission` phase (like `final` and `error`).

**Cause 2: Network timeout**
Discord API connection failed during render.
```bash
# Check for render failures
grep "render.fail" ~/.rex/logs/gateway.log | tail -5
```
**Fix:** Restart servers and retry.

**Cause 3: Session stuck awaiting permission**
Previous run is blocked waiting for permission, blocking new runs.
```bash
# Check run state in CP logs
grep "run.state" ~/.rex/logs/cp.log | tail -10
```
**Fix:** Restart servers to clear stuck state, or approve/deny the pending permission.

### Different Backends Emit Events Differently
- **pi-session:** Single message_start/message_end pair per turn
- **tmux-session/agents-sdk:** May emit multiple message pairs (before and after tool use)

Check event sequence:
```bash
grep "<runId>" ~/.rex/logs/gateway.log | grep "message_"
```

### Render Content Debugging
Add detailed logging to see exactly what's being rendered:
```bash
# Check full content and chunk breakdown
grep "render.content" ~/.rex/logs/gateway.log | tail -5
# Shows: fullContentLen, fullContentPreview, chunksCount, chunk0Len, chunk1Len, etc.
```

## Quick Reference

```bash
# Full debug cycle
./scripts/virtu-send.sh --channel <ch> "test" && \
  sleep 10 && \
  grep "gw.session.render" ~/.rex/logs/gateway.log | tail -10

# Screenshot Discord (adjust coords for your setup)
screencapture -x -R 3236,355,1016,1023 /tmp/discord.png

# Restart servers with rebuild
just restart

# Watch logs live
tail -f ~/.rex/logs/cp.log | grep --line-buffered "dnd-friends"
tail -f ~/.rex/logs/gateway.log | grep --line-buffered "session.event"
```

## Testing Tips

### Use Short Test Prompts
For debugging, use short prompts that produce predictable output:
```bash
# Simple echo - no tool use
./scripts/virtu-send.sh --channel <ch> "say ok"

# Tool use with minimal output
./scripts/virtu-send.sh --channel <ch> "run: echo x"

# Permission trigger (evaiskills)
./scripts/virtu-send.sh --channel <ch> "Search web for nodejs"
```

### Test All Three Backends
When fixing rendering issues, test across all backends as they emit events differently:
1. **dnd-friends** (pi-session) - gold standard for event structure
2. **rex-rearch** (tmux-session) - may have different timing
3. **evaiskills** (agents-sdk-session) - may have permission flows

### Trace a Specific Run
Get the runId from logs and trace all activity:
```bash
# Get recent runIds
grep "run_queued" ~/.rex/logs/gateway.log | tail -3

# Trace specific run through gateway
grep "<runId>" ~/.rex/logs/gateway.log

# Trace specific run through control plane
grep "<runId>" ~/.rex/logs/cp.log
```

### Check for Render Errors
```bash
# All render-related errors
grep -E "render.fail|render.*error" ~/.rex/logs/gateway.log | tail -10

# Discord API errors
grep -E "error.*discord|timeout" ~/.rex/logs/gateway.log | tail -10
```
