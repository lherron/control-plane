# Rex Debug Status

## Current State (2025-12-15)

Rex is a working Discord-to-Claude Code bridge. The basic flow works:
- Discord messages → Rex bot → tmux session (Claude Code) → Hooks → Discord updates

## Recent Changes

### Message Truncation Fix (Completed)
- **Problem**: Discord's 2000 char limit was truncating Claude's responses
- **Solution**: Final responses now sent as NEW message(s) instead of editing the original
- **File**: `packages/bot/src/discord.ts`
  - Added `splitMessage()` method to chunk long responses
  - `showFinalResponse()` now calls `sendResponse()` to post new messages
  - Original message now shows "✅ Complete" status instead of full response

### Reaction-Based Permission Approvals (In Progress)
- **Problem**: User reacted with ✅ to approve permission but it didn't work
- **Changes Made**:
  - Added `Partials.Message` and `Partials.Reaction` to Discord client config
  - Added partial reaction fetching in the handler
  - Added debug logging for reactions
  - Also added text-based Y/N handling as backup
- **File**: `packages/bot/src/index.ts`

## Testing Permission Flow

To test the permission approval flow:

1. **Start the bot** (if not running):
   ```bash
   cd /Users/lherron/projects/rex
   lsof -ti:7420 | xargs kill -9 2>/dev/null  # Kill any existing process
   npm run dev
   ```

2. **Attach to tmux session** (optional, for debugging):
   ```bash
   tmux attach -t rex-rex
   ```
   The bot can still interact with the session while you're attached.

3. **Send a message in Discord** that triggers a permission request:
   - Examples: "list files in current directory", "run npm test", etc.
   - These require Bash tool which needs permission

4. **Check logs** for:
   ```
   [rex] Reaction ✅ on message <id>
   [rex] Checking project rex: replyId=<id>, status=awaiting_permission
   [rex] Permission approved for rex
   ```

## Key Files

| File | Purpose |
|------|---------|
| `packages/bot/src/index.ts` | Discord client, message/reaction handlers |
| `packages/bot/src/discord.ts` | MessageUpdater class, progressive updates |
| `packages/bot/src/sessions.ts` | tmux session management |
| `packages/bot/src/event-handler.ts` | Express routes for hook events |
| `packages/bot/src/state.ts` | Project and message state management |

## Environment

- Bot port: 7420
- State dir: `./state`
- tmux session: `rex-rex`
- Project path: `/Users/lherron/projects/rex`

## Next Steps

1. Test that reaction-based permission approvals work end-to-end
2. Verify the full flow: Discord msg → Claude → Permission request → Reaction → Approval → Claude continues → Final response

## Background Process

There may be a background bash process running (task id: be74d88). Check output:
```bash
cat /tmp/claude/tasks/be74d88.output
```
