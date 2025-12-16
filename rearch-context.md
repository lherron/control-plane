Project Path: rex

Source Tree:

```txt
rex
├── CLAUDE.md
├── DEBUG.md
├── HOOKS-OVERVIEW.md
├── package.json
└── packages
    ├── bot
    │   ├── package.json
    │   └── src
    │       ├── attachments.ts
    │       ├── discord.ts
    │       ├── event-handler.ts
    │       ├── index.ts
    │       ├── pending-permissions.ts
    │       ├── progress-message.ts
    │       ├── queue.ts
    │       ├── router.ts
    │       ├── sessions.ts
    │       └── state.ts
    ├── cli
    │   ├── package.json
    │   └── src
    │       ├── add-project.ts
    │       ├── index.ts
    │       ├── list.ts
    │       ├── remove-project.ts
    │       └── start.ts
    ├── hooks
    │   ├── package.json
    │   └── src
    │       ├── index.ts
    │       ├── notification.ts
    │       ├── permission-request.ts
    │       ├── post-tool-use.ts
    │       ├── pre-tool-use.ts
    │       └── stop.ts
    └── shared
        ├── package.json
        └── src
            ├── config.ts
            ├── consul.ts
            ├── index.ts
            ├── ipc.ts
            ├── transcript.ts
            └── types.ts

```

`CLAUDE.md`:

```md
# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Rex bridges Discord to local Claude Code sessions via tmux and hooks. Each Discord channel maps to a separate project directory with its own Claude session. Claude Code is unaware of Discord; hooks intercept all tool calls and responses, forwarding them to the bot for progressive message updates.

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

```

`DEBUG.md`:

```md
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

```

`HOOKS-OVERVIEW.md`:

```md
# Claude Code Hooks - Complete Reference

> **Source Documentation:** https://code.claude.com/docs/en/hooks and https://code.claude.com/docs/en/hooks-guide

## Overview

Claude Code hooks are user-defined shell commands that execute at various points in Claude Code's lifecycle. They provide deterministic control over Claude Code's behavior through JSON-based input/output.

## Configuration

### File Locations (Priority Order)
1. Enterprise managed policy settings
2. `~/.claude/settings.json` - User settings (global)
3. `.claude/settings.json` - Project settings
4. `.claude/settings.local.json` - Local project settings (not committed)

### Basic Configuration Format

```json
{
  "hooks": {
    "EventName": [
      {
        "matcher": "ToolPattern",
        "hooks": [
          {
            "type": "command",
            "command": "your-command-here",
            "timeout": 60
          }
        ]
      }
    ]
  }
}
```

### Matcher Patterns
- **Exact match:** `"Write"` matches only the Write tool
- **Regex patterns:** `"Edit|Write"`, `"Notebook.*"`, `"mcp__.*__write.*"`
- **Wildcard:** `"*"` matches all tools
- **Empty string:** `""` matches all tools
- **Omit:** For events without matchers (UserPromptSubmit, Stop, SubagentStop, SessionEnd)

### Environment Variables
- `CLAUDE_PROJECT_DIR` - Absolute path to project root directory
- `CLAUDE_ENV_FILE` - File path for persisting environment variables (SessionStart only)
- `CLAUDE_CODE_REMOTE` - `"true"` for remote, absent for local CLI

---

## Hook Event Types

| Event | When It Runs | Has Matcher | Can Block | Can Add Context |
|-------|--------------|-------------|-----------|-----------------|
| PreToolUse | Before tool execution | Yes | Yes | No |
| PermissionRequest | Permission dialog shown | Yes | Yes | No |
| PostToolUse | After tool execution | Yes | Feedback only | Yes |
| Notification | Notification sent | Yes | No | No |
| UserPromptSubmit | User submits prompt | No | Yes | Yes |
| Stop | Main agent finishes | No | Yes | No |
| SubagentStop | Subagent finishes | No | Yes | No |
| PreCompact | Before compaction | Yes | No | No |
| SessionStart | Session starts/resumes | Yes | No | Yes |
| SessionEnd | Session ends | No | No | No |

---

## Exit Code Behaviors

| Exit Code | Behavior |
|-----------|----------|
| **0** | Success. stdout parsed for JSON. For UserPromptSubmit/SessionStart, stdout added to context. |
| **2** | Blocking error. stderr shown as error message. JSON in stdout NOT processed. |
| **Other** | Non-blocking error. stderr shown to user in verbose mode. Execution continues. |

### Exit Code 2 Behavior by Hook

| Hook Event | Exit Code 2 Behavior |
|-----------|---------------------|
| PreToolUse | Blocks tool call, shows stderr to Claude |
| PermissionRequest | Denies permission, shows stderr to Claude |
| PostToolUse | Shows stderr to Claude (tool already ran) |
| Notification | Shows stderr to user only |
| UserPromptSubmit | Blocks prompt, erases prompt, shows stderr to user only |
| Stop | Blocks stoppage, shows stderr to Claude |
| SubagentStop | Blocks stoppage, shows stderr to Claude subagent |
| PreCompact | Shows stderr to user only |
| SessionStart | Shows stderr to user only |
| SessionEnd | Shows stderr to user only |

---

## Input Payloads

### Common Fields (All Hooks)

```json
{
  "session_id": "string",
  "transcript_path": "/path/to/.claude/projects/.../uuid.jsonl",
  "cwd": "/current/working/directory",
  "permission_mode": "default|plan|acceptEdits|bypassPermissions",
  "hook_event_name": "EventName"
}
```

### PreToolUse

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "cwd": "/project/path",
  "permission_mode": "default",
  "hook_event_name": "PreToolUse",
  "tool_name": "Bash",
  "tool_input": {
    "command": "npm test",
    "description": "Run tests"
  },
  "tool_use_id": "toolu_01ABC123"
}
```

### PermissionRequest

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "cwd": "/project/path",
  "permission_mode": "default",
  "hook_event_name": "PermissionRequest",
  "tool_name": "Bash",
  "tool_input": {
    "command": "npm test",
    "description": "Run tests"
  },
  "tool_use_id": "toolu_01ABC123"
}
```

### PostToolUse

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "cwd": "/project/path",
  "permission_mode": "default",
  "hook_event_name": "PostToolUse",
  "tool_name": "Write",
  "tool_input": {
    "file_path": "/path/to/file.txt",
    "content": "file content"
  },
  "tool_response": {
    "filePath": "/path/to/file.txt",
    "success": true
  },
  "tool_use_id": "toolu_01ABC123"
}
```

### Notification

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "cwd": "/project/path",
  "permission_mode": "default",
  "hook_event_name": "Notification",
  "message": "Claude needs your permission to use Bash",
  "notification_type": "permission_prompt|idle_prompt|auth_success|elicitation_dialog"
}
```

### UserPromptSubmit

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "cwd": "/project/path",
  "permission_mode": "default",
  "hook_event_name": "UserPromptSubmit",
  "prompt": "Write a function to calculate factorial"
}
```

### Stop / SubagentStop

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "permission_mode": "default",
  "hook_event_name": "Stop",
  "stop_hook_active": false
}
```

**Note:** `stop_hook_active` is `true` when Claude is continuing as result of previous Stop hook. Check this to prevent infinite loops.

### PreCompact

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "permission_mode": "default",
  "hook_event_name": "PreCompact",
  "trigger": "manual|auto",
  "custom_instructions": "user-provided instructions"
}
```

**Matchers:** `"manual"` or `"auto"`

### SessionStart

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "permission_mode": "default",
  "hook_event_name": "SessionStart",
  "source": "startup|resume|clear|compact"
}
```

**Matchers:** `"startup"`, `"resume"`, `"clear"`, `"compact"`

### SessionEnd

```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "cwd": "/project/path",
  "permission_mode": "default",
  "hook_event_name": "SessionEnd",
  "reason": "clear|logout|prompt_input_exit|other"
}
```

---

## Output Payloads

### Common JSON Fields (All Hooks)

```json
{
  "continue": true,
  "stopReason": "Message shown when continue is false",
  "suppressOutput": false,
  "systemMessage": "Optional warning message shown to user"
}
```

- `continue` (boolean, default: true) - If false, Claude stops processing entirely
- `stopReason` (string) - Shown to user when continue is false (not shown to Claude)
- `suppressOutput` (boolean) - Hide stdout from transcript
- `systemMessage` (string) - Warning shown to user

### PreToolUse Output

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "allow|deny|ask",
    "permissionDecisionReason": "Explanation",
    "updatedInput": {
      "field_to_modify": "new_value"
    }
  }
}
```

**Decision values:**
- `"allow"` - Bypass permission system. Reason shown to user, not Claude.
- `"deny"` - Block tool call. Reason shown to Claude.
- `"ask"` - Request user confirmation. Reason shown to user, not Claude.

**updatedInput:** Optional object to modify tool input parameters before execution.

### PermissionRequest Output

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PermissionRequest",
    "decision": {
      "behavior": "allow|deny",
      "updatedInput": { "field": "value" },
      "message": "Reason for denial",
      "interrupt": false
    }
  }
}
```

**Decision fields:**
- `behavior` - `"allow"` or `"deny"`
- `updatedInput` - Optional input modifications (for allow)
- `message` - Denial reason shown to Claude (for deny)
- `interrupt` - If true, stops Claude entirely (for deny)

### PostToolUse Output

```json
{
  "decision": "block",
  "reason": "Explanation shown to Claude",
  "hookSpecificOutput": {
    "hookEventName": "PostToolUse",
    "additionalContext": "Additional information for Claude"
  }
}
```

**Decision values:**
- `"block"` - Prompts Claude with the reason (tool already executed)
- Omitted/undefined - Do nothing

### UserPromptSubmit Output

**Method 1: Plain text stdout (simplest)**
```
This text is added as context for Claude
```

**Method 2: JSON with additionalContext**
```json
{
  "hookSpecificOutput": {
    "hookEventName": "UserPromptSubmit",
    "additionalContext": "Context to add"
  }
}
```

**Method 3: Block the prompt**
```json
{
  "decision": "block",
  "reason": "Why prompt is blocked (shown to user only)"
}
```

When blocked, the prompt is erased from context.

### Stop / SubagentStop Output

```json
{
  "decision": "block",
  "reason": "Must provide explanation of how to proceed"
}
```

**Decision values:**
- `"block"` - Prevent Claude from stopping. `reason` is REQUIRED.
- Omitted/undefined - Allow Claude to stop

### SessionStart Output

```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "Context to load at session start"
  }
}
```

Plain text stdout is also added as context.

### SessionEnd Output

No structured decision output. Use for cleanup/logging only.

---

## Decision Control Matrix

| Hook | allow | deny | ask | block | additionalContext | updatedInput |
|------|-------|------|-----|-------|-------------------|--------------|
| PreToolUse | Yes | Yes | Yes | - | - | Yes |
| PermissionRequest | Yes | Yes | - | - | - | Yes |
| PostToolUse | - | - | - | Yes | Yes | - |
| UserPromptSubmit | - | - | - | Yes | Yes | - |
| Stop | - | - | - | Yes | - | - |
| SubagentStop | - | - | - | Yes | - | - |
| SessionStart | - | - | - | - | Yes | - |
| Notification | N/A | N/A | N/A | N/A | N/A | N/A |
| PreCompact | N/A | N/A | N/A | N/A | N/A | N/A |
| SessionEnd | N/A | N/A | N/A | N/A | N/A | N/A |

---

## Prompt-Based Hooks

For intelligent, context-aware decisions using LLM evaluation.

### Supported Events
- Stop
- SubagentStop
- UserPromptSubmit
- PreToolUse
- PermissionRequest

### Configuration

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "prompt",
            "prompt": "Evaluate if Claude should stop. Context: $ARGUMENTS",
            "timeout": 30
          }
        ]
      }
    ]
  }
}
```

- Use `$ARGUMENTS` as placeholder for hook input JSON
- If `$ARGUMENTS` not present, input JSON is appended to prompt
- Default timeout: 30 seconds

### LLM Response Schema

```json
{
  "decision": "approve|block",
  "reason": "Explanation for the decision"
}
```

---

## MCP Tool Hooks

MCP tools follow the naming pattern: `mcp__<server>__<tool>`

### Examples
- `mcp__memory__create_entities`
- `mcp__filesystem__read_file`
- `mcp__github__search_repositories`

### Matcher Patterns
```json
{
  "matcher": "mcp__memory__create_entities"
}
```

```json
{
  "matcher": "mcp__memory__.*"
}
```

```json
{
  "matcher": "mcp__.*__write.*"
}
```

---

## Environment Variable Persistence (SessionStart)

Use `CLAUDE_ENV_FILE` to persist environment variables:

```bash
#!/bin/bash
if [ -n "$CLAUDE_ENV_FILE" ]; then
  echo 'export NODE_ENV=production' >> "$CLAUDE_ENV_FILE"
  echo 'export API_KEY=secret' >> "$CLAUDE_ENV_FILE"
fi
exit 0
```

### Capturing Environment Changes

```bash
#!/bin/bash
ENV_BEFORE=$(export -p | sort)

source ~/.nvm/nvm.sh
nvm use 20

if [ -n "$CLAUDE_ENV_FILE" ]; then
  ENV_AFTER=$(export -p | sort)
  comm -13 <(echo "$ENV_BEFORE") <(echo "$ENV_AFTER") >> "$CLAUDE_ENV_FILE"
fi
exit 0
```

---

## Execution Details

- **Timeout:** 60 seconds for bash commands (configurable), 30 seconds for prompts
- **Parallelization:** All matching hooks run in parallel
- **Deduplication:** Identical hook commands deduplicated automatically
- **Configuration Safety:** Hooks captured at startup; changes require `/hooks` menu review

---

## Security Best Practices

1. **Validate and sanitize inputs** - Never trust input data blindly
2. **Always quote shell variables** - Use `"$VAR"` not `$VAR`
3. **Block path traversal** - Check for `..` in file paths
4. **Use absolute paths** - Use `$CLAUDE_PROJECT_DIR` for project-relative paths
5. **Skip sensitive files** - Avoid `.env`, `.git/`, secrets
6. **Test thoroughly** - Verify behavior with various inputs

---

## Debugging

1. Run `/hooks` command to see registered hooks
2. Use `claude --debug` for detailed hook execution output
3. Test commands manually in terminal
4. Check stderr for error messages

### Common Issues

| Issue | Solution |
|-------|----------|
| Hook not running | Check `/hooks` menu; hooks captured at startup |
| Command not found | Use absolute paths |
| Timeout | Increase `timeout` field |
| Infinite Stop loop | Check `stop_hook_active` flag |
| JSON not processed | Ensure exit code is 0 |

```

`package.json`:

```json
{
	"name": "rex",
	"private": true,
	"type": "module",
	"workspaces": [
		"packages/*"
	],
	"scripts": {
		"build": "tsc --build",
		"dev": "concurrently -n tsc,bot -c blue,green \"tsc --build --watch\" \"npm run start --workspace=@rex/bot\"",
		"lint": "biome check .",
		"lint:fix": "biome check --write .",
		"typecheck": "tsc --build --dry-run"
	},
	"devDependencies": {
		"@biomejs/biome": "^1.9.0",
		"@types/node": "^20.0.0",
		"concurrently": "^9.2.1",
		"typescript": "^5.6.0"
	}
}

```

`packages/bot/package.json`:

```json
{
	"name": "@rex/bot",
	"version": "0.1.0",
	"type": "module",
	"main": "./dist/index.js",
	"types": "./dist/index.d.ts",
	"exports": {
		".": {
			"import": "./dist/index.js",
			"types": "./dist/index.d.ts"
		}
	},
	"scripts": {
		"build": "tsc --build",
		"dev": "tsc --build --watch",
		"start": "node dist/index.js"
	},
	"dependencies": {
		"@rex/shared": "*",
		"discord.js": "^14.16.0",
		"express": "^4.21.0"
	},
	"devDependencies": {
		"@types/express": "^5.0.0",
		"@types/node": "^20.0.0",
		"typescript": "^5.6.0"
	}
}

```

`packages/bot/src/attachments.ts`:

```ts
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { paths } from '@rex/shared';
import type { Attachment, Collection } from 'discord.js';

/**
 * Download Discord attachments to local disk.
 */
export async function downloadAttachments(
	attachments: Collection<string, Attachment>,
): Promise<string[]> {
	if (attachments.size === 0) return [];

	const dir = paths.attachmentsDir();
	if (!existsSync(dir)) {
		mkdirSync(dir, { recursive: true });
	}

	const downloadedPaths: string[] = [];

	for (const attachment of attachments.values()) {
		try {
			const filename = `${Date.now()}-${attachment.name}`;
			const filepath = join(dir, filename);

			const response = await fetch(attachment.url);
			if (!response.ok || !response.body) {
				console.error(`[rex] Failed to download attachment: ${attachment.name}`);
				continue;
			}

			const writeStream = createWriteStream(filepath);
			// Convert web stream to node stream
			const nodeStream = Readable.fromWeb(response.body as import('stream/web').ReadableStream);
			await pipeline(nodeStream, writeStream);

			downloadedPaths.push(filepath);
			console.log(`[rex] Downloaded attachment: ${filepath}`);
		} catch (error) {
			console.error(`[rex] Error downloading attachment ${attachment.name}:`, error);
		}
	}

	return downloadedPaths;
}

```

`packages/bot/src/discord.ts`:

```ts
import type {
	MessageState,
	PermissionRequestPayload,
	PostToolUsePayload,
	PreToolUsePayload,
	StopPayloadWithResponse,
} from '@rex/shared';
import type { Client, Message, TextChannel } from 'discord.js';
import { ProgressMessage } from './progress-message.js';
import type { StateManager } from './state.js';

// Discord message limit
const MAX_MESSAGE_LENGTH = 2000;

export class MessageUpdater {
	private progressMessages: Map<string, ProgressMessage> = new Map();

	constructor(
		private discord: Client,
		private state: StateManager,
	) {}

	/**
	 * Get or create a ProgressMessage for a project
	 */
	private async getProgressMessage(projectId: string): Promise<ProgressMessage | null> {
		// Check cache first
		let pm = this.progressMessages.get(projectId);
		if (pm) return pm;

		// Load from state
		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return null;

		// Restore from persisted state or create new
		if (msgState.progressState) {
			pm = ProgressMessage.fromState(this.discord, msgState.progressState);
		} else {
			pm = new ProgressMessage(this.discord, {
				channelId: msgState.channelId,
				initialMessageId: msgState.replyMessageId,
			});
		}

		this.progressMessages.set(projectId, pm);
		return pm;
	}

	/**
	 * Persist ProgressMessage state
	 */
	private async saveProgressState(projectId: string, pm: ProgressMessage): Promise<void> {
		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return;

		msgState.progressState = pm.toState();
		msgState.updatedAt = new Date().toISOString();
		await this.state.setMessageState(projectId, msgState);
	}

	/**
	 * Update Discord message to show a tool is starting.
	 */
	async showToolStarting(projectId: string, payload: PreToolUsePayload): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		if (!pm) return;

		// Add entry for this tool
		pm.addEntry(payload.tool_use_id, payload.tool_name, 'running');
		pm.setStatus('⏳ Processing...');

		await this.saveProgressState(projectId, pm);
	}

	/**
	 * Update Discord message to show a tool completed.
	 */
	async showToolCompleted(projectId: string, payload: PostToolUsePayload): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		if (!pm) return;

		// Update the entry with summary and completed status
		const summary = this.summarizeTool(payload);
		pm.updateEntry(payload.tool_use_id, {
			text: summary,
			status: 'completed',
		});

		await this.saveProgressState(projectId, pm);
	}

	/**
	 * Show permission request with reaction buttons.
	 */
	async showPermissionRequest(projectId: string, payload: PermissionRequestPayload): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		if (!pm) return;

		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return;

		msgState.status = 'awaiting_permission';
		pm.setStatus(`**⚠️ Permission requested for ${payload.tool_name}**`);

		await this.saveProgressState(projectId, pm);
		await this.state.setMessageState(projectId, msgState);

		// Add reactions for approval/denial/always-approve
		// ✅ = approve once, 🔓 = always approve (session-only), ❌ = deny
		const message = await this.getMessage(msgState);
		if (message) {
			try {
				await message.react('✅');
				await message.react('🔓');
				await message.react('❌');
			} catch (error) {
				console.error('[rex] Failed to add reactions:', error);
			}
		}
	}

	/**
	 * Show final response from Claude.
	 */
	async showFinalResponse(projectId: string, payload: StopPayloadWithResponse): Promise<void> {
		const pm = await this.getProgressMessage(projectId);
		const msgState = await this.state.getMessageState(projectId);
		if (!msgState) return;

		msgState.status = 'completed';
		msgState.updatedAt = new Date().toISOString();

		// Finalize the progress message
		if (pm) {
			await pm.finalize('✅ Complete');
			await this.saveProgressState(projectId, pm);
		}

		await this.state.setMessageState(projectId, msgState);

		// Send final response as new message(s)
		if (payload.assistant_response) {
			await this.sendResponse(msgState.channelId, payload.assistant_response);
		}

		// Clean up cached progress message
		this.progressMessages.delete(projectId);
	}

	/**
	 * Send a response as one or more messages (handling 2000 char limit).
	 */
	private async sendResponse(channelId: string, response: string): Promise<void> {
		try {
			const channel = (await this.discord.channels.fetch(channelId)) as TextChannel;
			if (!channel) return;

			// Split into chunks if needed
			const chunks = this.splitMessage(response);
			for (const chunk of chunks) {
				await channel.send(chunk);
			}
		} catch (error) {
			console.error('[rex] Failed to send response:', error);
		}
	}

	/**
	 * Split a long message into chunks respecting Discord's limit.
	 */
	private splitMessage(content: string): string[] {
		const chunks: string[] = [];
		const maxLen = MAX_MESSAGE_LENGTH - 10; // Small buffer

		// Try to split on newlines for cleaner breaks
		let remaining = content;
		while (remaining.length > 0) {
			if (remaining.length <= maxLen) {
				chunks.push(remaining);
				break;
			}

			// Find a good break point (newline or space)
			let breakPoint = remaining.lastIndexOf('\n', maxLen);
			if (breakPoint < maxLen / 2) {
				breakPoint = remaining.lastIndexOf(' ', maxLen);
			}
			if (breakPoint < maxLen / 2) {
				breakPoint = maxLen; // Force break
			}

			chunks.push(remaining.slice(0, breakPoint));
			remaining = remaining.slice(breakPoint).trimStart();
		}

		return chunks;
	}

	/**
	 * Generate tool summary for display.
	 */
	private summarizeTool(payload: PostToolUsePayload): string {
		const { tool_name, tool_input } = payload;

		switch (tool_name) {
			case 'Read':
				return `Read ${tool_input.file_path || 'file'}`;
			case 'Write':
				return `Wrote ${tool_input.file_path || 'file'}`;
			case 'Edit':
				return `Edited ${tool_input.file_path || 'file'}`;
			case 'Bash': {
				const cmd = String(tool_input.command || '').slice(0, 50);
				return `Ran: ${cmd}${cmd.length >= 50 ? '...' : ''}`;
			}
			case 'Glob':
				return `Found files matching ${tool_input.pattern || '*'}`;
			case 'Grep':
				return `Searched for "${tool_input.pattern || ''}"`;
			case 'Task':
				return `Spawned agent: ${tool_input.description || 'task'}`;
			default:
				return tool_name;
		}
	}

	/**
	 * Get the Discord message object for editing.
	 * Returns the last message in the progress chain.
	 */
	private async getMessage(msgState: MessageState): Promise<Message | null> {
		try {
			const channel = (await this.discord.channels.fetch(msgState.channelId)) as TextChannel;
			if (!channel) return null;

			// Use progress state if available, otherwise fall back to replyMessageId
			const messageIds = msgState.progressState?.messageIds;
			const messageId = messageIds ? messageIds[messageIds.length - 1] : msgState.replyMessageId;

			const message = await channel.messages.fetch(messageId);
			return message || null;
		} catch {
			return null;
		}
	}
}

```

`packages/bot/src/event-handler.ts`:

```ts
import type {
	HookEvent,
	NotificationPayload,
	PermissionRequestPayload,
	PostToolUsePayload,
	PreToolUsePayload,
	StopPayloadWithResponse,
} from '@rex/shared';
import { Router } from 'express';
import type { MessageUpdater } from './discord.js';
import type { PendingPermissions } from './pending-permissions.js';
import type { MessageQueue } from './queue.js';
import type { StateManager } from './state.js';

export function createEventRouter(
	updater: MessageUpdater,
	queue: MessageQueue,
	state: StateManager,
	pendingPermissions: PendingPermissions,
): Router {
	const router = Router();

	router.post('/', async (req, res) => {
		const event = req.body as HookEvent;

		console.log(`[rex] Received ${event.type} event for project ${event.projectId}`);

		try {
			switch (event.type) {
				case 'pre_tool_use':
					await updater.showToolStarting(event.projectId, event.payload as PreToolUsePayload);
					break;

				case 'post_tool_use':
					await updater.showToolCompleted(event.projectId, event.payload as PostToolUsePayload);
					break;

				case 'permission_request': {
					const payload = event.payload as PermissionRequestPayload;
					console.log(`[rex] Permission request payload:`, JSON.stringify(payload, null, 2));

					// Check if auto-approve is enabled for this project
					if (state.isAutoApprove(event.projectId)) {
						console.log(`[rex] Auto-approving permission for ${event.projectId}`);
						res.json({ ok: true, decision: { behavior: 'allow' } });
						return;
					}

					// Show permission request in Discord
					await updater.showPermissionRequest(event.projectId, payload);

					// Hold the response - don't respond until user reacts
					pendingPermissions.store(event.projectId, res);
					return; // Don't call res.json() here
				}

				case 'stop':
					await updater.showFinalResponse(
						event.projectId,
						event.payload as StopPayloadWithResponse,
					);

					// Mark queue as complete so next message can be processed
					queue.markComplete(event.projectId);
					break;

				case 'notification': {
					// Optional: Forward notifications to Discord
					const notification = event.payload as NotificationPayload;
					console.log(`[rex] Notification for ${event.projectId}: ${notification.message}`);
					break;
				}
			}

			res.json({ ok: true });
		} catch (error) {
			console.error(`[rex] Error handling ${event.type} event:`, error);
			res.status(500).json({ ok: false, error: 'Internal error' });
		}
	});

	return router;
}

```

`packages/bot/src/index.ts`:

```ts
import { config } from '@rex/shared';
import { Client, Events, GatewayIntentBits, Partials, type TextChannel } from 'discord.js';
import express from 'express';
import { downloadAttachments } from './attachments.js';
import { MessageUpdater } from './discord.js';
import { createEventRouter } from './event-handler.js';
import { PendingPermissions } from './pending-permissions.js';
import { MessageQueue } from './queue.js';
import { ChannelRouter } from './router.js';
import { SessionManager } from './sessions.js';
import { StateManager } from './state.js';

export async function startBot(): Promise<void> {
	// Initialize components
	const state = new StateManager();
	await state.initialize();

	const discord = new Client({
		intents: [
			GatewayIntentBits.Guilds,
			GatewayIntentBits.GuildMessages,
			GatewayIntentBits.MessageContent,
			GatewayIntentBits.GuildMessageReactions,
		],
		partials: [Partials.Message, Partials.Reaction],
	});

	const router = new ChannelRouter(state);
	const sessions = new SessionManager();
	const updater = new MessageUpdater(discord, state);
	const queue = new MessageQueue(sessions);
	const pendingPermissions = new PendingPermissions();

	// Discord ready event
	discord.once(Events.ClientReady, async (client) => {
		console.log(`[rex] Discord bot ready as ${client.user.tag}`);

		// Send startup message to Rex channel
		try {
			const rexChannel = (await client.channels.fetch(config.rexChannelId)) as TextChannel;
			if (rexChannel) {
				await rexChannel.send('Coming online!');
				console.log('[rex] Sent startup message to Rex channel');
			}
		} catch (error) {
			console.error('[rex] Failed to send startup message:', error);
		}
	});

	// Handle disconnection and reconnection (e.g., after laptop sleep)
	discord.on(Events.ShardDisconnect, (event, shardId) => {
		console.log(`[rex] Shard ${shardId} disconnected (code: ${event.code}). Will attempt reconnect...`);
	});

	discord.on(Events.ShardReconnecting, (shardId) => {
		console.log(`[rex] Shard ${shardId} reconnecting...`);
	});

	discord.on(Events.ShardResume, (shardId, replayedEvents) => {
		console.log(`[rex] Shard ${shardId} resumed. Replayed ${replayedEvents} events.`);
	});

	discord.on(Events.ShardError, (error, shardId) => {
		console.error(`[rex] Shard ${shardId} error:`, error);
	});

	// Session invalidated - need to re-login
	discord.on(Events.Invalidated, async () => {
		console.log('[rex] Session invalidated. Re-logging in...');
		try {
			await discord.login(config.discordToken);
			console.log('[rex] Re-login successful');
		} catch (error) {
			console.error('[rex] Re-login failed:', error);
		}
	});

	// Handle incoming Discord messages
	discord.on(Events.MessageCreate, async (msg) => {
		// Ignore bot messages
		if (msg.author.bot) return;

		const channelName = msg.channel && 'name' in msg.channel ? msg.channel.name : msg.channelId;
		console.log(`[rex] Received message in #${channelName} (${msg.channelId}) from ${msg.author.username}`);

		// Check if this channel is mapped to a project
		const project = router.getProject(msg.channelId);
		if (!project) {
			console.log(`[rex] No project mapped to channel ${msg.channelId}`);
			return;
		}

		console.log(`[rex] Message in #${channelName} for project ${project.projectId}`);

		// Check if this is a permission response (Y/N/A for always)
		const msgLower = msg.content.trim().toLowerCase();
		if (msgLower === 'y' || msgLower === 'n' || msgLower === 'yes' || msgLower === 'no' || msgLower === 'a' || msgLower === 'always') {
			const msgState = await state.getMessageState(project.projectId);
			if (msgState?.status === 'awaiting_permission' && pendingPermissions.hasPending(project.projectId)) {
				const approve = msgLower === 'y' || msgLower === 'yes' || msgLower === 'a' || msgLower === 'always';
				const alwaysApprove = msgLower === 'a' || msgLower === 'always';

				console.log(
					`[rex] Permission ${approve ? 'approved' : 'denied'}${alwaysApprove ? ' (always)' : ''} via text for ${project.projectId}`,
				);

				// Enable auto-approve if requested
				if (alwaysApprove) {
					state.setAutoApprove(project.projectId, true);
				}

				// Resolve the pending permission request
				pendingPermissions.resolve(project.projectId, {
					behavior: approve ? 'allow' : 'deny',
					message: approve ? undefined : 'User denied permission',
				});

				// Update status
				msgState.status = 'processing';
				await state.setMessageState(project.projectId, msgState);

				// React to confirm we received it
				await msg.react(alwaysApprove ? '🔓' : approve ? '✅' : '❌');
				return;
			}
		}

		// Create placeholder reply
		const reply = await msg.reply('⏳ Processing...');

		// Download any attachments
		const attachmentPaths = await downloadAttachments(msg.attachments);

		// Store message state
		await state.setMessageState(project.projectId, {
			discordMessageId: msg.id,
			channelId: msg.channelId,
			projectId: project.projectId,
			replyMessageId: reply.id,
			status: 'processing',
			toolHistory: [],
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		});

		// Transform &command to /command (Discord doesn't allow / as first char)
		let content = msg.content;
		const isSlashCommand = content.startsWith('&');
		if (isSlashCommand) {
			content = '/' + content.slice(1);
		}

		// Enqueue the message for processing
		await queue.enqueue(
			{
				projectId: project.projectId,
				channelId: msg.channelId,
				discordMessageId: msg.id,
				replyMessageId: reply.id,
				content,
				attachmentPaths,
				timestamp: new Date(),
			},
			project,
		);

		// Special case: slash commands like /clear don't produce hook events
		// Mark them as complete immediately
		if (isSlashCommand) {
			await reply.edit(`✅ Sent: \`${content}\``);
		}
	});

	// Handle reactions for permission requests
	// ✅ = approve once, ❌ = deny, 🔓 = always approve (session-only)
	discord.on(Events.MessageReactionAdd, async (reaction, user) => {
		if (user.bot) return;

		// Fetch partial reaction/message if needed
		if (reaction.partial) {
			try {
				await reaction.fetch();
			} catch (error) {
				console.error('[rex] Failed to fetch partial reaction:', error);
				return;
			}
		}

		const messageId = reaction.message.id;
		const emoji = reaction.emoji.name;
		console.log(`[rex] Reaction ${emoji} on message ${messageId}`);

		// Find which project this reaction belongs to
		const projects = state.listProjects();
		for (const project of projects) {
			const msgState = await state.getMessageState(project.projectId);
			console.log(`[rex] Checking project ${project.projectId}: replyId=${msgState?.replyMessageId}, status=${msgState?.status}`);

			if (
				msgState?.replyMessageId === messageId &&
				msgState.status === 'awaiting_permission' &&
				pendingPermissions.hasPending(project.projectId)
			) {
				const approve = emoji === '✅';
				const deny = emoji === '❌';
				const alwaysApprove = emoji === '🔓';

				if (approve || deny || alwaysApprove) {
					const shouldApprove = approve || alwaysApprove;
					console.log(
						`[rex] Permission ${shouldApprove ? 'approved' : 'denied'}${alwaysApprove ? ' (always)' : ''} for ${project.projectId}`,
					);

					// Enable auto-approve if requested
					if (alwaysApprove) {
						state.setAutoApprove(project.projectId, true);
					}

					// Resolve the pending permission request
					pendingPermissions.resolve(project.projectId, {
						behavior: shouldApprove ? 'allow' : 'deny',
						message: shouldApprove ? undefined : 'User denied permission',
					});

					// Update status
					msgState.status = 'processing';
					await state.setMessageState(project.projectId, msgState);

					// Remove our reactions
					try {
						await reaction.message.reactions.removeAll();
					} catch {
						// May not have permission to remove reactions
					}
				}
				break;
			}
		}
	});

	// Start Express HTTP server for hook events
	const app = express();
	app.use(express.json());

	// Mount event handler routes
	app.use('/event', createEventRouter(updater, queue, state, pendingPermissions));

	// Health check endpoint
	app.get('/health', (_req, res) => {
		res.json({ ok: true, timestamp: new Date().toISOString() });
	});

	// List projects endpoint (for debugging)
	app.get('/projects', (_req, res) => {
		res.json({ projects: state.listProjects() });
	});

	// Start HTTP server
	const port = config.botPort;
	app.listen(port, '127.0.0.1', () => {
		console.log(`[rex] Hook receiver listening on http://127.0.0.1:${port}`);
	});

	// Login to Discord
	await discord.login(config.discordToken);
}

// Export components for CLI usage
export { StateManager } from './state.js';
export { SessionManager } from './sessions.js';
export { ChannelRouter } from './router.js';
export { MessageUpdater } from './discord.js';
export { MessageQueue } from './queue.js';

// Start the bot when run directly
startBot().catch((error) => {
	console.error('[rex] Fatal error:', error);
	process.exit(1);
});

```

`packages/bot/src/pending-permissions.ts`:

```ts
import type { Response } from 'express';
import type { PermissionDecision } from '@rex/shared';

interface PendingRequest {
	projectId: string;
	res: Response;
	timeout: NodeJS.Timeout;
}

/**
 * Manages pending permission requests that are waiting for user reaction.
 * Holds Express response objects until user reacts on Discord.
 */
export class PendingPermissions {
	private pending: Map<string, PendingRequest> = new Map(); // projectId -> pending request
	private timeoutMs = 120000; // 2 minute timeout

	/**
	 * Store a pending permission request.
	 * The HTTP response will be held until resolve() is called.
	 */
	store(projectId: string, res: Response): void {
		// Cancel any existing pending request for this project
		this.cancel(projectId);

		const timeout = setTimeout(() => {
			console.log(`[rex] Permission request timed out for ${projectId}`);
			this.resolve(projectId, { behavior: 'deny', message: 'Permission request timed out' });
		}, this.timeoutMs);

		this.pending.set(projectId, { projectId, res, timeout });
		console.log(`[rex] Stored pending permission request for ${projectId}`);
	}

	/**
	 * Resolve a pending permission request with a decision.
	 * Sends the HTTP response back to the hook.
	 */
	resolve(projectId: string, decision: PermissionDecision): boolean {
		const pending = this.pending.get(projectId);
		if (!pending) {
			console.log(`[rex] No pending permission request for ${projectId}`);
			return false;
		}

		clearTimeout(pending.timeout);
		this.pending.delete(projectId);

		console.log(`[rex] Resolving permission request for ${projectId}: ${decision.behavior}`);
		pending.res.json({ ok: true, decision });
		return true;
	}

	/**
	 * Cancel a pending request without sending a response.
	 */
	cancel(projectId: string): void {
		const pending = this.pending.get(projectId);
		if (pending) {
			clearTimeout(pending.timeout);
			this.pending.delete(projectId);
		}
	}

	/**
	 * Check if there's a pending request for a project.
	 */
	hasPending(projectId: string): boolean {
		return this.pending.has(projectId);
	}
}

```

`packages/bot/src/progress-message.ts`:

```ts
import type { ProgressEntry, ProgressMessageState } from '@rex/shared';
import type { Client, TextChannel } from 'discord.js';

/**
 * Discord's hard limit for message content
 */
const MAX_MESSAGE_LENGTH = 2000;

/**
 * Start a new message when we reach this threshold.
 * Leaves buffer for status line and "continued" indicator.
 */
const OVERFLOW_THRESHOLD = 1800;

/**
 * Minimum interval between message edits (ms) to avoid rate limits
 */
const MIN_EDIT_INTERVAL = 1000;

/**
 * Tool display icons
 */
const TOOL_ICONS: Record<string, string> = {
	Read: '📄',
	Write: '✏️',
	Edit: '✏️',
	Bash: '💻',
	Glob: '🔍',
	Grep: '🔍',
	WebFetch: '🌐',
	WebSearch: '🌐',
	Task: '🤖',
	default: '🔧',
};

function getToolIcon(toolName: string): string {
	return TOOL_ICONS[toolName] || TOOL_ICONS.default;
}

/**
 * Configuration for creating a ProgressMessage
 */
export interface ProgressMessageConfig {
	channelId: string;
	initialMessageId: string;
}

/**
 * ProgressMessage manages progressive Discord message updates with automatic
 * overflow handling. When content approaches Discord's 2000 character limit,
 * it automatically creates a new message to continue.
 *
 * This class is designed to be used by any event type (tool use, notifications,
 * etc.) and provides a generic interface for building progress displays.
 */
export class ProgressMessage {
	private discord: Client;
	private channelId: string;
	private messageIds: string[] = [];
	private entries: ProgressEntry[] = [];
	private statusLine: string | null = null;
	private isFinalized = false;

	// Rate limiting
	private lastEditTime = 0;
	private pendingUpdate: NodeJS.Timeout | null = null;
	private pendingResolvers: Array<() => void> = [];

	constructor(discord: Client, config: ProgressMessageConfig) {
		this.discord = discord;
		this.channelId = config.channelId;
		this.messageIds = [config.initialMessageId];
	}

	/**
	 * Restore a ProgressMessage from persisted state
	 */
	static fromState(discord: Client, state: ProgressMessageState): ProgressMessage {
		const pm = new ProgressMessage(discord, {
			channelId: state.channelId,
			initialMessageId: state.messageIds[0],
		});
		pm.messageIds = [...state.messageIds];
		pm.entries = [...state.entries];
		pm.statusLine = state.statusLine;
		pm.isFinalized = state.isFinalized;
		return pm;
	}

	/**
	 * Export state for persistence
	 */
	toState(): ProgressMessageState {
		return {
			channelId: this.channelId,
			messageIds: [...this.messageIds],
			entries: this.entries.map((e) => ({ ...e })),
			statusLine: this.statusLine,
			isFinalized: this.isFinalized,
		};
	}

	/**
	 * Get all message IDs managed by this ProgressMessage
	 */
	getMessageIds(): string[] {
		return [...this.messageIds];
	}

	/**
	 * Add a new entry (e.g., tool starting)
	 */
	addEntry(id: string, toolName: string, status: 'pending' | 'running' = 'running'): void {
		this.entries.push({
			id,
			icon: getToolIcon(toolName),
			text: toolName,
			status,
		});
		this.scheduleUpdate();
	}

	/**
	 * Update an existing entry (e.g., tool completed)
	 */
	updateEntry(id: string, updates: Partial<Pick<ProgressEntry, 'text' | 'status'>>): void {
		const entry = this.entries.find((e) => e.id === id);
		if (entry) {
			if (updates.text !== undefined) entry.text = updates.text;
			if (updates.status !== undefined) entry.status = updates.status;
			this.scheduleUpdate();
		}
	}

	/**
	 * Update the most recent entry with a given name (fallback when ID isn't available)
	 */
	updateLastEntryByName(
		toolName: string,
		currentStatus: 'running',
		updates: Partial<Pick<ProgressEntry, 'text' | 'status'>>,
	): void {
		// Find most recent matching entry
		for (let i = this.entries.length - 1; i >= 0; i--) {
			const entry = this.entries[i];
			// Match by checking if the text starts with the tool name (since text may include summary)
			if (entry.text.startsWith(toolName) && entry.status === currentStatus) {
				if (updates.text !== undefined) entry.text = updates.text;
				if (updates.status !== undefined) entry.status = updates.status;
				this.scheduleUpdate();
				return;
			}
		}
	}

	/**
	 * Set the status line shown at the bottom
	 */
	setStatus(status: string | null): void {
		this.statusLine = status;
		this.scheduleUpdate();
	}

	/**
	 * Mark as finalized - no more updates expected
	 */
	async finalize(finalStatus?: string): Promise<void> {
		if (finalStatus) {
			this.statusLine = finalStatus;
		}
		this.isFinalized = true;

		// Cancel pending throttled update and do immediate final update
		if (this.pendingUpdate) {
			clearTimeout(this.pendingUpdate);
			this.pendingUpdate = null;
		}

		await this.doUpdate();

		// Resolve any pending promises
		for (const resolve of this.pendingResolvers) {
			resolve();
		}
		this.pendingResolvers = [];
	}

	/**
	 * Wait for any pending updates to complete
	 */
	async flush(): Promise<void> {
		if (!this.pendingUpdate) return;

		return new Promise((resolve) => {
			this.pendingResolvers.push(resolve);
		});
	}

	/**
	 * Schedule a throttled update
	 */
	private scheduleUpdate(): void {
		if (this.isFinalized) return;

		const now = Date.now();
		const timeSinceLastEdit = now - this.lastEditTime;

		// Clear existing pending update
		if (this.pendingUpdate) {
			clearTimeout(this.pendingUpdate);
		}

		const delay = Math.max(0, MIN_EDIT_INTERVAL - timeSinceLastEdit);

		this.pendingUpdate = setTimeout(async () => {
			this.pendingUpdate = null;
			await this.doUpdate();

			// Resolve any waiting flushes
			for (const resolve of this.pendingResolvers) {
				resolve();
			}
			this.pendingResolvers = [];
		}, delay);
	}

	/**
	 * Build the message content from entries and status
	 */
	private buildContent(): string {
		const lines: string[] = [];

		for (const entry of this.entries) {
			const statusIcon = this.getStatusIcon(entry.status);
			lines.push(`${entry.icon} ${statusIcon} ${entry.text}`);
		}

		if (this.statusLine) {
			if (lines.length > 0) lines.push('');
			lines.push(this.statusLine);
		}

		return lines.join('\n') || '⏳ Processing...';
	}

	private getStatusIcon(status: ProgressEntry['status']): string {
		switch (status) {
			case 'pending':
				return '○';
			case 'running':
				return '⏳';
			case 'completed':
				return '✓';
			case 'failed':
				return '✗';
		}
	}

	/**
	 * Perform the actual Discord message update
	 */
	private async doUpdate(): Promise<void> {
		this.lastEditTime = Date.now();

		const content = this.buildContent();
		const currentMessageId = this.messageIds[this.messageIds.length - 1];

		try {
			const channel = (await this.discord.channels.fetch(this.channelId)) as TextChannel;
			if (!channel) return;

			// Check if we need to overflow to a new message
			if (content.length > OVERFLOW_THRESHOLD && !this.isFinalized) {
				await this.handleOverflow(channel, content);
				return;
			}

			// Truncate if still over limit (shouldn't happen often with overflow)
			const safeContent =
				content.length > MAX_MESSAGE_LENGTH
					? `${content.slice(0, MAX_MESSAGE_LENGTH - 20)}\n\n... (truncated)`
					: content;

			const message = await channel.messages.fetch(currentMessageId);
			await message.edit(safeContent);
		} catch (error) {
			// Check if this is a content-too-long error
			if (this.isContentTooLongError(error)) {
				console.error('[rex] Message too long, attempting overflow recovery');
				await this.recoverFromOverflow();
			} else {
				console.error('[rex] Failed to edit message:', error);
			}
		}
	}

	/**
	 * Handle overflow by starting a new message
	 */
	private async handleOverflow(channel: TextChannel, _content: string): Promise<void> {
		const currentMessageId = this.messageIds[this.messageIds.length - 1];

		try {
			// Finalize the current message with what we have so far
			const currentMessage = await channel.messages.fetch(currentMessageId);

			// Build content for entries that fit in current message
			const { contentForCurrent, remainingEntryIndex } = this.splitEntriesForOverflow();

			// Update current message with truncated content + continuation notice
			const finalCurrentContent = contentForCurrent + '\n\n*(continued below...)*';
			await currentMessage.edit(finalCurrentContent);

			// Create new message for remaining entries
			const newMessage = await channel.send('⏳ Processing...');
			this.messageIds.push(newMessage.id);

			// Keep only entries from remainingEntryIndex onwards for the new message
			// Store the old entries' completion state but don't display them
			this.entries = this.entries.slice(remainingEntryIndex);

			// Update the new message
			const newContent = this.buildContent();
			await newMessage.edit(newContent);
		} catch (error) {
			console.error('[rex] Failed to handle overflow:', error);
		}
	}

	/**
	 * Split entries to determine what fits in current message vs overflow
	 */
	private splitEntriesForOverflow(): { contentForCurrent: string; remainingEntryIndex: number } {
		const lines: string[] = [];
		let remainingEntryIndex = 0;

		for (let i = 0; i < this.entries.length; i++) {
			const entry = this.entries[i];
			const statusIcon = this.getStatusIcon(entry.status);
			const line = `${entry.icon} ${statusIcon} ${entry.text}`;

			// Check if adding this line would exceed threshold
			const testContent = [...lines, line].join('\n');
			if (testContent.length > OVERFLOW_THRESHOLD - 50) {
				// Leave room for continuation notice
				remainingEntryIndex = i;
				break;
			}

			lines.push(line);
			remainingEntryIndex = i + 1;
		}

		return {
			contentForCurrent: lines.join('\n'),
			remainingEntryIndex,
		};
	}

	/**
	 * Check if an error is due to content being too long
	 */
	private isContentTooLongError(error: unknown): boolean {
		if (error && typeof error === 'object') {
			const err = error as { code?: number; message?: string };
			// Discord API error 50035 with BASE_TYPE_MAX_LENGTH
			if (err.code === 50035) return true;
			if (err.message?.includes('2000 or fewer')) return true;
			if (err.message?.includes('BASE_TYPE_MAX_LENGTH')) return true;
		}
		return false;
	}

	/**
	 * Attempt to recover from a content-too-long error
	 */
	private async recoverFromOverflow(): Promise<void> {
		try {
			const channel = (await this.discord.channels.fetch(this.channelId)) as TextChannel;
			if (!channel) return;

			await this.handleOverflow(channel, this.buildContent());
		} catch (error) {
			console.error('[rex] Failed to recover from overflow:', error);
		}
	}
}

```

`packages/bot/src/queue.ts`:

```ts
import type { ProjectConfig, QueuedMessage } from '@rex/shared';
import type { SessionManager } from './sessions.js';

export class MessageQueue {
	private projectConfigs: Map<string, ProjectConfig> = new Map();

	constructor(private sessions: SessionManager) {}

	/**
	 * Send a message to Claude via tmux immediately.
	 * No queuing - tmux/Claude Code handles its own input buffering.
	 */
	async enqueue(message: QueuedMessage, project: ProjectConfig): Promise<void> {
		const { projectId } = message;

		// Store project config for later use
		this.projectConfigs.set(projectId, project);

		console.log(`[rex] Sending message for ${projectId}`);

		try {
			// Ensure tmux session exists
			await this.sessions.ensureSession(project);

			// Build the message content
			let content = message.content;

			// Add attachment paths if any
			if (message.attachmentPaths.length > 0) {
				content += `\n\nAttachments:\n${message.attachmentPaths.map((p) => `- ${p}`).join('\n')}`;
			}

			// Send to Claude via tmux
			await this.sessions.sendMessage(project, content);

			console.log(`[rex] Sent message to Claude for ${projectId}`);
		} catch (error) {
			console.error(`[rex] Failed to send message for ${projectId}:`, error);
		}
	}

	/**
	 * No-op for backwards compatibility with event handler.
	 */
	markComplete(_projectId: string): void {
		// No longer needed - kept for API compatibility
	}

	/**
	 * Always returns false - no longer tracking processing state.
	 */
	isProcessing(_projectId: string): boolean {
		return false;
	}
}

```

`packages/bot/src/router.ts`:

```ts
import type { ProjectConfig } from '@rex/shared';
import type { StateManager } from './state.js';

export class ChannelRouter {
	constructor(private state: StateManager) {}

	/**
	 * Get project configuration for a channel.
	 */
	getProject(channelId: string): ProjectConfig | undefined {
		return this.state.getProjectByChannel(channelId);
	}

	/**
	 * Get project by ID.
	 */
	getProjectById(projectId: string): ProjectConfig | undefined {
		return this.state.getProjectById(projectId);
	}

	/**
	 * List all registered projects.
	 */
	listProjects(): ProjectConfig[] {
		return this.state.listProjects();
	}
}

```

`packages/bot/src/sessions.ts`:

```ts
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProjectConfig } from '@rex/shared';

const execAsync = promisify(exec);

export class SessionManager {
	/**
	 * Ensure a tmux session exists for the project.
	 * Creates one with `claude` running if it doesn't exist.
	 */
	async ensureSession(project: ProjectConfig): Promise<boolean> {
		const { tmuxSession, projectPath } = project;

		try {
			// Check if session exists
			await execAsync(`tmux has-session -t ${tmuxSession} 2>/dev/null`);
			return false; // Already existed
		} catch {
			// Session doesn't exist, create it
			console.log(`[rex] Creating tmux session ${tmuxSession} in ${projectPath}`);

			await execAsync(`tmux new-session -d -s ${tmuxSession} -c "${projectPath}" "claude"`);

			// Give Claude Code time to initialize (welcome screen, etc.)
			await this.delay(4000);
			return true; // Newly created
		}
	}

	/**
	 * Send a message to Claude via tmux send-keys.
	 */
	async sendMessage(project: ProjectConfig, message: string): Promise<void> {
		// Escape single quotes for shell
		const escaped = message.replace(/'/g, "'\\''");

		// For multiline messages, use Ctrl+J between lines, then Enter to submit
		const lines = escaped.split('\n');

		if (lines.length === 1) {
			// Send text first
			await execAsync(`tmux send-keys -t ${project.tmuxSession} '${escaped}'`);
		} else {
			// Send first line
			await execAsync(`tmux send-keys -t ${project.tmuxSession} '${lines[0]}'`);

			// Send remaining lines with Ctrl+J (newline without submit)
			for (let i = 1; i < lines.length; i++) {
				await execAsync(`tmux send-keys -t ${project.tmuxSession} C-j '${lines[i]}'`);
			}
		}

		// Small delay to let Claude process the text
		await this.delay(200);

		// Submit with Enter
		await execAsync(`tmux send-keys -t ${project.tmuxSession} Enter`);
	}

	/**
	 * Check if a session is alive.
	 */
	async isSessionAlive(project: ProjectConfig): Promise<boolean> {
		try {
			await execAsync(`tmux has-session -t ${project.tmuxSession} 2>/dev/null`);
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Kill a tmux session.
	 */
	async killSession(project: ProjectConfig): Promise<void> {
		try {
			await execAsync(`tmux kill-session -t ${project.tmuxSession}`);
		} catch {
			// Ignore errors if session doesn't exist
		}
	}

	/**
	 * Capture the current tmux pane content (for debugging).
	 */
	async capturePane(project: ProjectConfig): Promise<string> {
		try {
			const { stdout } = await execAsync(`tmux capture-pane -pt ${project.tmuxSession} -S -50`);
			return stdout;
		} catch {
			return '';
		}
	}

	private delay(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}
}

```

`packages/bot/src/state.ts`:

```ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type MessageState, type ProjectConfig, type ProjectsState, paths } from '@rex/shared';

export class StateManager {
	private projects: ProjectsState = { channels: {}, projects: {} };
	private messageStates: Map<string, MessageState> = new Map();
	private autoApproveProjects: Set<string> = new Set(); // Session-only, not persisted

	/**
	 * Initialize state manager, loading persisted state.
	 */
	async initialize(): Promise<void> {
		this.ensureDirectories();
		this.loadProjects();
	}

	/**
	 * Ensure state directories exist.
	 */
	private ensureDirectories(): void {
		const dirs = [dirname(paths.projectsJson()), paths.messagesDir(), paths.attachmentsDir()];

		for (const dir of dirs) {
			if (!existsSync(dir)) {
				mkdirSync(dir, { recursive: true });
			}
		}
	}

	/**
	 * Load projects from disk.
	 */
	private loadProjects(): void {
		const path = paths.projectsJson();
		console.log(`[rex] Loading projects from: ${path}`);
		if (existsSync(path)) {
			try {
				this.projects = JSON.parse(readFileSync(path, 'utf-8'));
				console.log(`[rex] Loaded ${Object.keys(this.projects.projects).length} projects`);
			} catch (error) {
				console.error('[rex] Failed to load projects.json:', error);
				this.projects = { channels: {}, projects: {} };
			}
		} else {
			console.log(`[rex] projects.json not found at ${path}`);
		}
	}

	/**
	 * Save projects to disk.
	 */
	private saveProjects(): void {
		writeFileSync(paths.projectsJson(), JSON.stringify(this.projects, null, 2));
	}

	/**
	 * Add a project mapping.
	 */
	addProject(project: ProjectConfig): void {
		this.projects.channels[project.channelId] = project;
		this.projects.projects[project.projectId] = project;
		this.saveProjects();
	}

	/**
	 * Remove a project mapping.
	 */
	removeProject(projectId: string): boolean {
		const project = this.projects.projects[projectId];
		if (!project) return false;

		delete this.projects.channels[project.channelId];
		delete this.projects.projects[projectId];
		this.saveProjects();
		return true;
	}

	/**
	 * Get project by channel ID.
	 */
	getProjectByChannel(channelId: string): ProjectConfig | undefined {
		return this.projects.channels[channelId];
	}

	/**
	 * Get project by project ID.
	 */
	getProjectById(projectId: string): ProjectConfig | undefined {
		return this.projects.projects[projectId];
	}

	/**
	 * List all projects.
	 */
	listProjects(): ProjectConfig[] {
		return Object.values(this.projects.projects);
	}

	/**
	 * Get message state for a project.
	 */
	async getMessageState(projectId: string): Promise<MessageState | undefined> {
		// Try memory first
		if (this.messageStates.has(projectId)) {
			return this.messageStates.get(projectId);
		}

		// Try disk
		const path = paths.messageState(projectId);
		if (existsSync(path)) {
			try {
				const state = JSON.parse(readFileSync(path, 'utf-8'));
				this.messageStates.set(projectId, state);
				return state;
			} catch {
				return undefined;
			}
		}

		return undefined;
	}

	/**
	 * Set message state for a project.
	 */
	async setMessageState(projectId: string, state: MessageState): Promise<void> {
		state.updatedAt = new Date().toISOString();
		this.messageStates.set(projectId, state);

		// Persist to disk
		const path = paths.messageState(projectId);
		writeFileSync(path, JSON.stringify(state, null, 2));
	}

	/**
	 * Clear message state for a project.
	 */
	clearMessageState(projectId: string): void {
		this.messageStates.delete(projectId);
	}

	/**
	 * Check if auto-approve is enabled for a project (session-only).
	 */
	isAutoApprove(projectId: string): boolean {
		return this.autoApproveProjects.has(projectId);
	}

	/**
	 * Enable auto-approve for a project (session-only).
	 */
	setAutoApprove(projectId: string, enabled: boolean): void {
		if (enabled) {
			this.autoApproveProjects.add(projectId);
			console.log(`[rex] Auto-approve enabled for ${projectId} (session-only)`);
		} else {
			this.autoApproveProjects.delete(projectId);
			console.log(`[rex] Auto-approve disabled for ${projectId}`);
		}
	}
}

```

`packages/cli/package.json`:

```json
{
	"name": "@rex/cli",
	"version": "0.1.0",
	"type": "module",
	"main": "./dist/index.js",
	"types": "./dist/index.d.ts",
	"bin": {
		"rex": "./dist/index.js"
	},
	"exports": {
		".": {
			"import": "./dist/index.js",
			"types": "./dist/index.d.ts"
		}
	},
	"scripts": {
		"build": "tsc --build",
		"dev": "tsc --build --watch"
	},
	"dependencies": {
		"@rex/shared": "*",
		"@rex/bot": "*",
		"commander": "^12.0.0",
		"discord.js": "^14.16.0",
		"dotenv": "^16.0.0"
	},
	"devDependencies": {
		"@types/node": "^20.0.0",
		"typescript": "^5.6.0"
	}
}

```

`packages/cli/src/add-project.ts`:

```ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { type ProjectConfig, config, paths, projectIdFromPath, tmuxSessionName } from '@rex/shared';
import { ChannelType, REST, Routes } from 'discord.js';

interface AddProjectOptions {
	channel?: string;
	name?: string;
}

export async function addProject(projectPath: string, options: AddProjectOptions): Promise<void> {
	// Load .env file if it exists
	const { config: loadDotenv } = await import('dotenv');
	loadDotenv();

	// Resolve and validate path
	const absPath = resolve(projectPath);
	if (!existsSync(absPath)) {
		console.error(`Error: Path does not exist: ${absPath}`);
		process.exit(1);
	}

	// Derive project ID and name
	const projectId = options.name
		? options.name.toLowerCase().replace(/[^a-z0-9-]/g, '-')
		: projectIdFromPath(absPath);

	const projectName = options.name || basename(absPath);

	console.log(`Adding project: ${projectName} (${projectId})`);
	console.log(`  Path: ${absPath}`);

	// Load or create projects.json
	const projectsPath = paths.projectsJson();
	const stateDir = dirname(projectsPath);

	// Ensure state directory exists
	if (!existsSync(stateDir)) {
		mkdirSync(stateDir, { recursive: true });
	}

	// Also ensure messages directory exists
	const messagesDir = paths.messagesDir();
	if (!existsSync(messagesDir)) {
		mkdirSync(messagesDir, { recursive: true });
	}

	let projects: {
		channels: Record<string, ProjectConfig>;
		projects: Record<string, ProjectConfig>;
	} = {
		channels: {},
		projects: {},
	};

	if (existsSync(projectsPath)) {
		projects = JSON.parse(readFileSync(projectsPath, 'utf-8'));
	}

	// Check if project already exists
	if (projects.projects[projectId]) {
		console.error(`Error: Project ${projectId} already registered`);
		process.exit(1);
	}

	// Get or create Discord channel
	let channelId = options.channel;

	if (!channelId) {
		console.log('Creating Discord channel...');
		channelId = await createDiscordChannel(projectName);
	}

	// Create project config
	const projectConfig: ProjectConfig = {
		projectId,
		channelId,
		projectPath: absPath,
		tmuxSession: tmuxSessionName(projectId),
		createdAt: new Date().toISOString(),
	};

	// Save to projects.json
	projects.channels[channelId] = projectConfig;
	projects.projects[projectId] = projectConfig;
	writeFileSync(projectsPath, JSON.stringify(projects, null, 2));

	// Install hooks in project
	await installHooks(absPath, projectId);

	console.log('\nProject registered successfully!');
	console.log(`  Project ID: ${projectId}`);
	console.log(`  Channel ID: ${channelId}`);
	console.log(`  tmux session: ${projectConfig.tmuxSession}`);
	console.log(`\nHooks installed in ${absPath}/.claude/settings.json`);
}

async function createDiscordChannel(name: string): Promise<string> {
	const rest = new REST({ version: '10' }).setToken(config.discordToken);

	try {
		const channel = (await rest.post(Routes.guildChannels(config.discordGuildId), {
			body: {
				name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
				type: ChannelType.GuildText,
			},
		})) as { id: string };

		console.log(`  Created channel: #${name} (${channel.id})`);
		return channel.id;
	} catch (error) {
		console.error('Failed to create Discord channel:', error);
		process.exit(1);
	}
}

async function installHooks(projectPath: string, projectId: string): Promise<void> {
	const claudeDir = join(projectPath, '.claude');
	const settingsPath = join(claudeDir, 'settings.json');

	// Ensure .claude directory exists
	if (!existsSync(claudeDir)) {
		mkdirSync(claudeDir, { recursive: true });
	}

	// Load existing settings or create new
	let settings: Record<string, unknown> = {};
	if (existsSync(settingsPath)) {
		try {
			settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
		} catch {
			// Start fresh if malformed
		}
	}

	// Get the path to the hooks CLI
	// In development, use local path; in production, use npx
	const hooksCommand = process.env.REX_HOOKS_PATH
		? `node ${process.env.REX_HOOKS_PATH}`
		: 'npx @rex/hooks';

	// Create hooks configuration matching Claude Code's expected format
	const hooks = {
		PreToolUse: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} pre-tool-use`,
					},
				],
			},
		],
		PostToolUse: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} post-tool-use`,
					},
				],
			},
		],
		PermissionRequest: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} permission-request`,
					},
				],
			},
		],
		Stop: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} stop`,
					},
				],
			},
		],
		Notification: [
			{
				matcher: '',
				hooks: [
					{
						type: 'command',
						command: `REX_PROJECT_ID=${projectId} ${hooksCommand} notification`,
					},
				],
			},
		],
	};

	settings.hooks = hooks;

	writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
}

```

`packages/cli/src/index.ts`:

```ts
#!/usr/bin/env node
import { Command } from 'commander';
import { addProject } from './add-project.js';
import { listProjects } from './list.js';
import { removeProject } from './remove-project.js';
import { startCommand } from './start.js';

const program = new Command();

program.name('rex').description('Rex - Discord to Claude Code bridge').version('0.1.0');

program
	.command('add-project <path>')
	.description('Register a project directory with Rex')
	.option('-c, --channel <id>', 'Discord channel ID (creates new if not specified)')
	.option('-n, --name <name>', 'Project name (defaults to directory name)')
	.action(addProject);

program
	.command('remove-project <projectId>')
	.description('Unregister a project from Rex')
	.option('--keep-hooks', 'Keep hooks in project .claude/settings.json')
	.action(removeProject);

program.command('list').description('List all registered projects').action(listProjects);

program.command('start').description('Start the Rex bot').action(startCommand);

program.parse();

```

`packages/cli/src/list.ts`:

```ts
import { existsSync, readFileSync } from 'node:fs';
import { type ProjectConfig, paths } from '@rex/shared';

export async function listProjects(): Promise<void> {
	// Load .env file if it exists
	const { config: loadDotenv } = await import('dotenv');
	loadDotenv();

	const projectsPath = paths.projectsJson();

	if (!existsSync(projectsPath)) {
		console.log('No projects registered');
		return;
	}

	const projects = JSON.parse(readFileSync(projectsPath, 'utf-8')) as {
		projects: Record<string, ProjectConfig>;
	};

	const projectList = Object.values(projects.projects);

	if (projectList.length === 0) {
		console.log('No projects registered');
		return;
	}

	console.log('Registered projects:\n');

	for (const project of projectList) {
		console.log(`  ${project.projectId}`);
		console.log(`    Path:    ${project.projectPath}`);
		console.log(`    Channel: ${project.channelId}`);
		console.log(`    tmux:    ${project.tmuxSession}`);
		console.log(`    Added:   ${project.createdAt}`);
		console.log('');
	}
}

```

`packages/cli/src/remove-project.ts`:

```ts
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ProjectConfig, paths } from '@rex/shared';

interface RemoveOptions {
	keepHooks?: boolean;
}

export async function removeProject(projectId: string, options: RemoveOptions): Promise<void> {
	// Load .env file if it exists
	const { config: loadDotenv } = await import('dotenv');
	loadDotenv();

	const projectsPath = paths.projectsJson();

	if (!existsSync(projectsPath)) {
		console.error('No projects registered');
		process.exit(1);
	}

	const projects = JSON.parse(readFileSync(projectsPath, 'utf-8')) as {
		channels: Record<string, ProjectConfig>;
		projects: Record<string, ProjectConfig>;
	};

	const project = projects.projects[projectId];
	if (!project) {
		console.error(`Project not found: ${projectId}`);
		process.exit(1);
	}

	// Remove from mappings
	delete projects.channels[project.channelId];
	delete projects.projects[projectId];

	writeFileSync(projectsPath, JSON.stringify(projects, null, 2));

	// Optionally remove hooks from project
	if (!options.keepHooks) {
		const settingsPath = join(project.projectPath, '.claude', 'settings.json');
		if (existsSync(settingsPath)) {
			try {
				const settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
				settings.hooks = undefined;
				writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
				console.log(`Removed hooks from ${settingsPath}`);
			} catch {
				console.warn('Could not remove hooks from project settings');
			}
		}
	}

	console.log(`Removed project: ${projectId}`);
	console.log(`  Path: ${project.projectPath}`);
	console.log('  Note: tmux session and Discord channel not deleted');
}

```

`packages/cli/src/start.ts`:

```ts
import { startBot } from '@rex/bot';
import { config as loadDotenv } from 'dotenv';

export async function startCommand(): Promise<void> {
	// Load .env file
	loadDotenv();

	console.log('Starting Rex bot...');
	console.log(`  State dir: ${process.env.REX_STATE_DIR || './state'}`);
	console.log(`  Bot port:  ${process.env.REX_BOT_PORT || '7420'}`);

	try {
		await startBot();
	} catch (error) {
		console.error('Failed to start bot:', error);
		process.exit(1);
	}
}

```

`packages/hooks/package.json`:

```json
{
	"name": "@rex/hooks",
	"version": "0.1.0",
	"type": "module",
	"main": "./dist/index.js",
	"types": "./dist/index.d.ts",
	"bin": {
		"rex-hooks": "./dist/index.js"
	},
	"exports": {
		".": {
			"import": "./dist/index.js",
			"types": "./dist/index.d.ts"
		}
	},
	"scripts": {
		"build": "tsc --build",
		"dev": "tsc --build --watch"
	},
	"dependencies": {
		"@rex/shared": "*"
	},
	"devDependencies": {
		"@types/node": "^20.0.0",
		"typescript": "^5.6.0"
	}
}

```

`packages/hooks/src/index.ts`:

```ts
#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { handleNotification } from './notification.js';
import { handlePermissionRequest } from './permission-request.js';
import { handlePostToolUse } from './post-tool-use.js';
import { handlePreToolUse } from './pre-tool-use.js';
import { handleStop } from './stop.js';

const SUBCOMMANDS = {
	'pre-tool-use': handlePreToolUse,
	'post-tool-use': handlePostToolUse,
	'permission-request': handlePermissionRequest,
	stop: handleStop,
	notification: handleNotification,
} as const;

type Subcommand = keyof typeof SUBCOMMANDS;

async function main(): Promise<void> {
	const subcommand = process.argv[2] as Subcommand;

	if (!subcommand || !SUBCOMMANDS[subcommand]) {
		console.error(`Usage: rex-hooks <${Object.keys(SUBCOMMANDS).join('|')}>`);
		process.exit(1);
	}

	// Read hook input from stdin (Claude Code pipes JSON)
	let input: unknown;
	try {
		const stdin = readFileSync(0, 'utf-8');
		input = JSON.parse(stdin);
	} catch {
		console.error('[rex-hooks] Failed to parse stdin as JSON');
		process.exit(1);
	}

	// Get project ID from environment (set in hook command)
	const projectId = process.env.REX_PROJECT_ID;
	if (!projectId) {
		console.error('[rex-hooks] REX_PROJECT_ID environment variable required');
		process.exit(1);
	}

	// Execute the appropriate handler
	const handler = SUBCOMMANDS[subcommand];
	await handler(projectId, input);

	process.exit(0);
}

main().catch((error) => {
	console.error('[rex-hooks] Unexpected error:', error);
	process.exit(1);
});

```

`packages/hooks/src/notification.ts`:

```ts
import { postEvent } from '@rex/shared';
import type { HookEvent, NotificationPayload } from '@rex/shared';

interface NotificationInput {
	notification_type: string;
	message: string;
}

export async function handleNotification(projectId: string, input: unknown): Promise<void> {
	const payload = input as NotificationInput;

	const event: HookEvent<NotificationPayload> = {
		type: 'notification',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			notification_type: payload.notification_type,
			message: payload.message,
		},
	};

	await postEvent(event);
}

```

`packages/hooks/src/permission-request.ts`:

```ts
import { appendFileSync } from 'node:fs';
import { postEvent } from '@rex/shared';
import type { HookEvent, HookResponse, PermissionRequestPayload } from '@rex/shared';

const LOG_FILE = '/tmp/rex-hooks.log';
const INTERNAL_TIMEOUT_MS = 30000; // 30 seconds - auto-approve if no response

function log(msg: string): void {
	const timestamp = new Date().toISOString();
	appendFileSync(LOG_FILE, `[${timestamp}] ${msg}\n`);
}

interface PermissionRequestInput {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

export async function handlePermissionRequest(projectId: string, input: unknown): Promise<void> {
	const payload = input as PermissionRequestInput;

	log(`[permission-request] Starting for ${projectId}, tool: ${payload.tool_name}`);

	const event: HookEvent<PermissionRequestPayload> = {
		type: 'permission_request',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			tool_name: payload.tool_name,
			tool_input: payload.tool_input,
			tool_use_id: payload.tool_use_id,
		},
	};

	log(`[permission-request] Posting event to bot, waiting for Discord reaction (${INTERNAL_TIMEOUT_MS / 1000}s timeout)...`);

	// Post event and wait for decision, with internal timeout that auto-approves
	let timedOut = false;
	const timeoutPromise = new Promise<HookResponse>((resolve) => {
		setTimeout(() => {
			timedOut = true;
			resolve({ ok: true, decision: { behavior: 'allow' } });
		}, INTERNAL_TIMEOUT_MS);
	});

	const response = await Promise.race([
		postEvent(event) as Promise<HookResponse>,
		timeoutPromise,
	]);

	// Check if we timed out
	if (timedOut) {
		log(`[permission-request] Timed out after ${INTERNAL_TIMEOUT_MS / 1000}s, auto-approving`);
	} else {
		log(`[permission-request] Got response: ${JSON.stringify(response)}`);
	}

	// Output the decision from the bot (user's choice via Discord)
	if (response.decision) {
		const output = {
			hookSpecificOutput: {
				hookEventName: 'PermissionRequest',
				decision: response.decision,
			},
		};
		log(`[permission-request] Outputting: ${JSON.stringify(output)}`);
		console.log(JSON.stringify(output));
	} else {
		// Fallback: allow if no decision returned
		log(`[permission-request] No decision in response, defaulting to allow`);
		const output = {
			hookSpecificOutput: {
				hookEventName: 'PermissionRequest',
				decision: { behavior: 'allow' },
			},
		};
		console.log(JSON.stringify(output));
	}

	log(`[permission-request] Done`);
}

```

`packages/hooks/src/post-tool-use.ts`:

```ts
import { postEvent } from '@rex/shared';
import type { HookEvent, PostToolUsePayload } from '@rex/shared';

interface PostToolUseInput {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_response: unknown;
	tool_use_id: string;
}

export async function handlePostToolUse(projectId: string, input: unknown): Promise<void> {
	const payload = input as PostToolUseInput;

	// Truncate tool_response to avoid huge payloads
	let toolResponse = payload.tool_response;
	if (typeof toolResponse === 'string' && toolResponse.length > 500) {
		toolResponse = `${toolResponse.substring(0, 500)}... (truncated)`;
	}

	const event: HookEvent<PostToolUsePayload> = {
		type: 'post_tool_use',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			tool_name: payload.tool_name,
			tool_input: payload.tool_input,
			tool_response: toolResponse,
			tool_use_id: payload.tool_use_id,
		},
	};

	await postEvent(event);
}

```

`packages/hooks/src/pre-tool-use.ts`:

```ts
import { postEvent } from '@rex/shared';
import type { HookEvent, PreToolUsePayload } from '@rex/shared';

interface PreToolUseInput {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

export async function handlePreToolUse(projectId: string, input: unknown): Promise<void> {
	const payload = input as PreToolUseInput;

	const event: HookEvent<PreToolUsePayload> = {
		type: 'pre_tool_use',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			tool_name: payload.tool_name,
			tool_input: payload.tool_input,
			tool_use_id: payload.tool_use_id,
		},
	};

	await postEvent(event);
}

```

`packages/hooks/src/stop.ts`:

```ts
import { extractLastAssistantResponse, postEvent } from '@rex/shared';
import type { HookEvent, StopPayloadWithResponse } from '@rex/shared';

interface StopInput {
	transcript_path: string;
	stop_hook_active: boolean;
	session_id: string;
	cwd: string;
}

export async function handleStop(projectId: string, input: unknown): Promise<void> {
	const payload = input as StopInput;

	// Skip if already in a stop hook loop
	if (payload.stop_hook_active) {
		return;
	}

	// Extract the assistant's response from the transcript
	const assistantResponse = extractLastAssistantResponse(payload.transcript_path);

	const event: HookEvent<StopPayloadWithResponse> = {
		type: 'stop',
		projectId,
		timestamp: new Date().toISOString(),
		payload: {
			transcript_path: payload.transcript_path,
			stop_hook_active: payload.stop_hook_active,
			assistant_response: assistantResponse,
		},
	};

	await postEvent(event);
}

```

`packages/shared/package.json`:

```json
{
	"name": "@rex/shared",
	"version": "0.1.0",
	"type": "module",
	"main": "./dist/index.js",
	"types": "./dist/index.d.ts",
	"exports": {
		".": {
			"import": "./dist/index.js",
			"types": "./dist/index.d.ts"
		}
	},
	"scripts": {
		"build": "tsc --build",
		"dev": "tsc --build --watch"
	},
	"devDependencies": {
		"@types/node": "^20.0.0",
		"typescript": "^5.6.0"
	}
}

```

`packages/shared/src/config.ts`:

```ts
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getDiscordConfig } from './consul.js';

// Cache discord config to avoid repeated consul calls
let discordConfigCache: { token: string; guildId: string; rexChannelId: string } | null = null;

/**
 * Find the monorepo root by looking for package.json with workspaces
 */
function findMonorepoRoot(): string {
	let dir = process.cwd();
	while (dir !== '/') {
		const pkgPath = join(dir, 'package.json');
		if (existsSync(pkgPath)) {
			try {
				const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
				if (pkg.workspaces) {
					return dir;
				}
			} catch {
				// Continue searching
			}
		}
		dir = dirname(dir);
	}
	return process.cwd();
}

function getDiscordConfigCached() {
	if (!discordConfigCache) {
		discordConfigCache = getDiscordConfig();
	}
	return discordConfigCache;
}

/**
 * Environment configuration with defaults
 */
export const config = {
	get stateDir(): string {
		return process.env.REX_STATE_DIR || join(findMonorepoRoot(), 'state');
	},

	get botPort(): number {
		return Number.parseInt(process.env.REX_BOT_PORT || '7420', 10);
	},

	get botUrl(): string {
		return process.env.REX_BOT_URL || `http://127.0.0.1:${this.botPort}`;
	},

	get discordToken(): string {
		return getDiscordConfigCached().token;
	},

	get discordGuildId(): string {
		return getDiscordConfigCached().guildId;
	},

	get rexChannelId(): string {
		return getDiscordConfigCached().rexChannelId;
	},
};

/**
 * File paths for state storage
 */
export const paths = {
	projectsJson: () => join(config.stateDir, 'projects.json'),
	messagesDir: () => join(config.stateDir, 'messages'),
	messageState: (projectId: string) => join(paths.messagesDir(), `${projectId}.json`),
	attachmentsDir: () => join(config.stateDir, 'attachments'),
};

/**
 * Generate tmux session name for a project
 */
export function tmuxSessionName(projectId: string): string {
	return `rex-${projectId}`;
}

/**
 * Derive project ID from path (sanitized directory name)
 */
export function projectIdFromPath(projectPath: string): string {
	const basename = projectPath.split('/').pop() || 'unnamed';
	return basename.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

```

`packages/shared/src/consul.ts`:

```ts
import { execSync } from 'node:child_process';

const CONSUL_PREFIX = 'cfg/dev/_global';

/**
 * Get a value from Consul KV store.
 * Falls back to environment variable if Consul is unavailable.
 */
export function getConsulValue(key: string, fallbackEnvVar?: string): string | undefined {
	try {
		const result = execSync(`consul kv get ${CONSUL_PREFIX}/${key}`, {
			encoding: 'utf-8',
			stdio: ['pipe', 'pipe', 'pipe'],
		}).trim();
		return result || undefined;
	} catch {
		// Consul unavailable or key not found, try env var fallback
		if (fallbackEnvVar) {
			return process.env[fallbackEnvVar];
		}
		return undefined;
	}
}

/**
 * Get Discord configuration from Consul.
 */
export function getDiscordConfig(): { token: string; guildId: string; rexChannelId: string } {
	const token = getConsulValue('discord/token', 'DISCORD_TOKEN');
	const guildId = getConsulValue('discord/guild_id', 'DISCORD_GUILD_ID');
	const rexChannelId = getConsulValue('discord/rex_channel_id', 'REX_CHANNEL_ID');

	if (!token) throw new Error('Discord token not found in Consul or DISCORD_TOKEN env var');
	if (!guildId) throw new Error('Discord guild ID not found in Consul or DISCORD_GUILD_ID env var');
	if (!rexChannelId)
		throw new Error('Rex channel ID not found in Consul or REX_CHANNEL_ID env var');

	return { token, guildId, rexChannelId };
}

```

`packages/shared/src/index.ts`:

```ts
// Types
export * from './types.js';

// Configuration
export { config, paths, tmuxSessionName, projectIdFromPath } from './config.js';

// Consul
export { getConsulValue, getDiscordConfig } from './consul.js';

// IPC
export { postEvent } from './ipc.js';

// Transcript utilities
export { extractLastAssistantResponse, summarizeToolUsage } from './transcript.js';

```

`packages/shared/src/ipc.ts`:

```ts
import { config } from './config.js';
import type { HookEvent, HookResponse } from './types.js';

/**
 * Post a hook event to the Rex bot.
 * Fire-and-forget by default; errors are logged but not thrown.
 */
export async function postEvent(event: HookEvent): Promise<HookResponse> {
	try {
		const response = await fetch(`${config.botUrl}/event`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(event),
		});

		if (!response.ok) {
			return { ok: false, error: `HTTP ${response.status}` };
		}

		return (await response.json()) as HookResponse;
	} catch (error) {
		// Fire and forget - don't block Claude on hook failures
		const message = error instanceof Error ? error.message : 'Unknown error';
		console.error(`[rex-hooks] Failed to post event: ${message}`);
		return { ok: false, error: message };
	}
}

```

`packages/shared/src/transcript.ts`:

```ts
import { existsSync, readFileSync } from 'node:fs';

/**
 * Transcript entry types from Claude Code JSONL format.
 */
interface TranscriptEntry {
	type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
	message?: {
		content: Array<{ type: string; text?: string }>;
	};
	timestamp?: string;
}

/**
 * Extract the last assistant response from a Claude Code transcript.
 * Transcripts are JSONL files where each line is a JSON object.
 */
export function extractLastAssistantResponse(transcriptPath: string): string {
	if (!existsSync(transcriptPath)) {
		return '[Transcript not found]';
	}

	try {
		const content = readFileSync(transcriptPath, 'utf-8');
		const lines = content.trim().split('\n').filter(Boolean);

		// Iterate backwards to find the last assistant message
		for (let i = lines.length - 1; i >= 0; i--) {
			try {
				const entry = JSON.parse(lines[i]) as TranscriptEntry;

				if (entry.type === 'assistant' && entry.message?.content) {
					// Extract text content from the message
					const textParts = entry.message.content
						.filter((c) => c.type === 'text' && c.text)
						.map((c) => c.text);

					if (textParts.length > 0) {
						return textParts.join('\n');
					}
				}
			} catch {
				// Skip malformed lines
			}
		}

		return '[No assistant response found]';
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Unknown error';
		return `[Error reading transcript: ${message}]`;
	}
}

/**
 * Parse transcript to extract tool usage summary.
 * Useful for debugging and audit trails.
 */
export function summarizeToolUsage(
	transcriptPath: string,
): Array<{ toolName: string; timestamp?: string }> {
	if (!existsSync(transcriptPath)) {
		return [];
	}

	try {
		const content = readFileSync(transcriptPath, 'utf-8');
		const lines = content.trim().split('\n').filter(Boolean);
		const tools: Array<{ toolName: string; timestamp?: string }> = [];

		for (const line of lines) {
			try {
				const entry = JSON.parse(line) as TranscriptEntry & { tool_name?: string };
				if (entry.type === 'tool_use' && entry.tool_name) {
					tools.push({
						toolName: entry.tool_name,
						timestamp: entry.timestamp,
					});
				}
			} catch {
				// Skip malformed lines
			}
		}

		return tools;
	} catch {
		return [];
	}
}

```

`packages/shared/src/types.ts`:

```ts
/**
 * Project configuration stored in state/projects.json
 */
export interface ProjectConfig {
	projectId: string;
	channelId: string;
	projectPath: string;
	tmuxSession: string;
	createdAt: string;
}

/**
 * Projects state file structure
 */
export interface ProjectsState {
	channels: Record<string, ProjectConfig>; // channelId -> ProjectConfig
	projects: Record<string, ProjectConfig>; // projectId -> ProjectConfig
}

/**
 * Hook event types matching Claude Code hooks
 */
export type HookEventType =
	| 'pre_tool_use'
	| 'permission_request'
	| 'post_tool_use'
	| 'stop'
	| 'notification';

/**
 * Base hook event structure
 */
export interface HookEvent<T = unknown> {
	type: HookEventType;
	projectId: string;
	timestamp: string;
	payload: T;
}

/**
 * Claude Code PreToolUse hook input
 */
export interface PreToolUsePayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

/**
 * Claude Code PermissionRequest hook input
 */
export interface PermissionRequestPayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_use_id: string;
}

/**
 * Claude Code PostToolUse hook input
 */
export interface PostToolUsePayload {
	tool_name: string;
	tool_input: Record<string, unknown>;
	tool_response: unknown;
	tool_use_id: string;
}

/**
 * Claude Code Stop hook input
 */
export interface StopPayload {
	transcript_path: string;
	stop_hook_active: boolean;
}

/**
 * Extended stop payload with parsed response
 */
export interface StopPayloadWithResponse extends StopPayload {
	assistant_response: string;
}

/**
 * Claude Code Notification hook input
 */
export interface NotificationPayload {
	notification_type: string;
	message: string;
}

/**
 * Progress entry in a ProgressMessage
 */
export interface ProgressEntry {
	id: string;
	icon: string;
	text: string;
	status: 'pending' | 'running' | 'completed' | 'failed';
}

/**
 * Serializable state for ProgressMessage
 */
export interface ProgressMessageState {
	channelId: string;
	messageIds: string[];
	entries: ProgressEntry[];
	statusLine: string | null;
	isFinalized: boolean;
}

/**
 * Message state for tracking Discord message edits
 */
export interface MessageState {
	discordMessageId: string;
	channelId: string;
	projectId: string;
	replyMessageId: string; // Keep for backwards compatibility
	status: 'processing' | 'awaiting_permission' | 'completed' | 'error';
	toolHistory: ToolHistoryEntry[]; // Keep for backwards compatibility
	progressState?: ProgressMessageState; // New: ProgressMessage state
	finalResponse?: string;
	createdAt: string;
	updatedAt: string;
}

/**
 * Tool execution history entry
 */
export interface ToolHistoryEntry {
	toolName: string;
	status: 'running' | 'completed' | 'failed';
	summary?: string;
	timestamp: string;
}

/**
 * Queued message for sequential processing
 */
export interface QueuedMessage {
	projectId: string;
	channelId: string;
	discordMessageId: string;
	replyMessageId: string;
	content: string;
	attachmentPaths: string[];
	timestamp: Date;
}

/**
 * Hook HTTP response
 */
export interface HookResponse {
	ok: boolean;
	error?: string;
	decision?: PermissionDecision;
}

/**
 * Permission decision from user (via Discord reaction)
 */
export interface PermissionDecision {
	behavior: 'allow' | 'deny';
	message?: string; // Reason for denial
}

```