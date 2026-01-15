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
    "command": "bun run test",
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
    "command": "bun run test",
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
