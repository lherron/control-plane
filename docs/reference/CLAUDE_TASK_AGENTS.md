# Claude Code Task Agents: Complete Reference

## Overview

Task agents are specialized subprocesses spawned by the main Claude Code session to handle complex, multi-step tasks autonomously. They run as "sidechains" - separate conversation threads that execute independently and return results to the parent session.

---

## Agent Types

| Type | Purpose | Default Model |
|------|---------|---------------|
| `Explore` | Fast codebase exploration, file discovery, understanding architecture | Haiku |
| `Plan` | Software architecture, implementation planning | (inherits) |
| `general-purpose` | Complex multi-step tasks, research, code search | (inherits) |
| `claude-code-guide` | Documentation lookup for Claude Code features | (inherits) |
| `statusline-setup` | Configure status line settings | (inherits) |

---

## Task Tool Signature

```typescript
Task({
  // Required
  subagent_type: string,     // Agent type (e.g., "Explore", "Plan")
  prompt: string,            // The task description
  description: string,       // 3-5 word summary

  // Optional
  model?: "sonnet" | "opus" | "haiku",  // Override default model
  resume?: string,                       // Agent ID to continue
  run_in_background?: boolean            // Async execution
})
```

### Example: Fresh Invocation
```json
{
  "subagent_type": "Explore",
  "description": "Explore auth implementation",
  "prompt": "Find where user authentication is implemented. Thoroughness: medium"
}
```

### Example: Resumed Invocation
```json
{
  "subagent_type": "Explore",
  "description": "Continue auth exploration",
  "prompt": "Now look at the refresh token logic",
  "resume": "a785a15"
}
```

---

## Identity: Agent ID vs Session ID

These are **different identifiers** serving different purposes:

| Identifier | Format | Purpose | Example |
|------------|--------|---------|---------|
| **Agent ID** | Short hash | Identifies a subagent within a session | `a785a15` |
| **Session ID** | UUID | Identifies the parent Claude Code session | `b000cb0f-702b-4131-ab64-fb1642883a6c` |

### Relationship
```
Claude Code Session (sessionId: "b000cb0f-...")
├── Main conversation context
├── Task Agent 1 (agentId: "a785a15")
│   └── Explore subagent with its own conversation
├── Task Agent 2 (agentId: "a6e9575")
│   └── Another subagent
└── ...
```

The agent ID is what you pass to `resume`. The session ID is what you use with `/session-resume` to restore an entire Claude Code conversation.

---

## File Storage

Logs are stored in `~/.claude/projects/<project-path>/`:

```
~/.claude/projects/-Users-lherron-projects-rex/
├── b000cb0f-702b-4131-ab64-fb1642883a6c.jsonl   ← Session log (main conversation)
├── agent-a785a15.jsonl                          ← Agent log (Explore subagent)
├── agent-a6e9575.jsonl                          ← Another agent log
└── ...
```

### Naming Convention
- **Session logs**: `<uuid>.jsonl`
- **Agent logs**: `agent-<agentId>.jsonl`

---

## Log Format Comparison

Session and agent logs share the same JSONL format with minor differences:

### Common Fields (Both)
```json
{
  "type": "user" | "assistant",
  "uuid": "unique-message-id",
  "parentUuid": "previous-message-id",
  "sessionId": "parent-session-uuid",
  "message": { "role": "...", "content": [...] },
  "timestamp": "2025-12-31T18:08:52.692Z",
  "cwd": "/Users/lherron/projects/rex",
  "gitBranch": "main",
  "version": "2.0.76",
  "userType": "external",
  "isSidechain": boolean
}
```

### Differences

| Field | Session Log | Agent Log |
|-------|-------------|-----------|
| `isSidechain` | `false` | `true` |
| `agentId` | absent | `"a785a15"` |
| `thinkingMetadata` | present (user msgs) | absent |
| `todos` | present (user msgs) | absent |
| `slug` | human-readable name | same |

### Why the Differences?

1. **`isSidechain: true`** - Marks this as a subagent conversation, not the main session
2. **`agentId`** - Required for resume functionality; links log file to agent
3. **No `todos`** - Agents don't have access to TodoWrite tool
4. **No `thinkingMetadata`** - Depends on model, not agent vs session (Haiku has no extended thinking)

---

## How Resume Works

When you resume an agent, the new prompt is **appended** to the existing agent log:

### Before Resume (Lines 1-42)
```
Line 1:  [user]      "Explore the ../agent-metaskills directory..."
Line 2:  [assistant] "I'll explore the agent-metaskills directory..."
...
Line 41: [user]      (tool result)
Line 42: [assistant] "Here's the comprehensive overview..."
```

### After Resume (Lines 43+)
```
Line 43: [user]      "Now dig deeper into the prompt-shaping skill..."  ← NEW
Line 44: [assistant] "I'll read the prompt-shaping skill file..."
...
Line 47: [assistant] "Here's the full implementation..."
```

The agent retains **full context** from previous invocations:
- All files it read
- All tool calls it made
- Its reasoning and conclusions
- The conversation flow

This is why `resume` enables efficient follow-up questions without re-explaining context.

---

## Model Selection & Capabilities

| Model | Thinking | Cost | Speed | Use Case |
|-------|----------|------|-------|----------|
| Haiku | No | Low | Fast | Explore, quick searches |
| Sonnet | No | Medium | Medium | General tasks |
| Opus | Yes (Extended) | High | Slower | Complex reasoning |

### Explore Agent Default
The Explore agent defaults to **Haiku** for cost efficiency - exploration tasks involve many file reads and searches, so a fast/cheap model is optimal.

### Overriding Model
```json
{
  "subagent_type": "Explore",
  "model": "opus",
  "prompt": "Deep analysis requiring complex reasoning..."
}
```

If you specify `"model": "opus"`, the agent will have extended thinking enabled and its log will contain thinking blocks.

---

## Agent Output

When a Task completes, it returns:

1. **Result message** - The agent's findings/output (visible to parent session)
2. **Agent ID** - For potential resume (e.g., `agentId: a785a15`)

The result is collapsed into a single `tool_result` in the parent session log - the full agent conversation stays in its separate log file.

---

## Practical Patterns

### When to Use Resume

**Good use cases:**
- Multi-round investigation of the same topic
- "Now look at X" follow-ups where prior context helps
- Iterative refinement based on previous findings

**Not necessary when:**
- Task is self-contained
- You can summarize relevant findings in a fresh prompt
- Starting a new topic

### Thoroughness Levels (Explore)

Specified in the prompt text:
- `"Thoroughness: quick"` - Basic searches
- `"Thoroughness: medium"` - Moderate exploration
- `"Thoroughness: very thorough"` - Comprehensive analysis

### Background Execution

```json
{
  "subagent_type": "Explore",
  "run_in_background": true,
  "prompt": "..."
}
```

Use `TaskOutput` tool to retrieve results later:
```json
{
  "task_id": "agent-a785a15",
  "block": true  // Wait for completion
}
```

---

## Architecture Summary

```
┌─────────────────────────────────────────────────────────────┐
│                     PARENT SESSION                          │
│                 (sessionId: b000cb0f-...)                   │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐   │
│  │ User: "Explore the agent-metaskills codebase"       │   │
│  └─────────────────────────────────────────────────────┘   │
│                           │                                 │
│                           ▼                                 │
│  ┌─────────────────────────────────────────────────────┐   │
│  │ Assistant: Task(subagent_type="Explore", ...)       │   │
│  └─────────────────────────────────────────────────────┘   │
│                           │                                 │
└───────────────────────────┼─────────────────────────────────┘
                            │ spawns
                            ▼
┌─────────────────────────────────────────────────────────────┐
│                      AGENT (sidechain)                      │
│                    (agentId: a785a15)                       │
│                 isSidechain: true                           │
│                                                             │
│  ┌──────────────────────────────────────────────────────┐  │
│  │ [user] "Explore the ../agent-metaskills directory"   │  │
│  │ [assistant] Glob, Read, Bash...                      │  │
│  │ [assistant] "Here's the comprehensive overview..."   │  │
│  └──────────────────────────────────────────────────────┘  │
│                           │                                 │
│                           │ resume: "a785a15"               │
│                           ▼                                 │
│  ┌──────────────────────────────────────────────────────┐  │
│  │ [user] "Now dig deeper into prompt-shaping..."       │  │
│  │ [assistant] Read SKILL.md...                         │  │
│  │ [assistant] "Here's the full implementation..."      │  │
│  └──────────────────────────────────────────────────────┘  │
│                                                             │
└─────────────────────────────────────────────────────────────┘
                            │
                            │ returns
                            ▼
┌─────────────────────────────────────────────────────────────┐
│                     PARENT SESSION                          │
│                                                             │
│  ┌─────────────────────────────────────────────────────┐   │
│  │ tool_result: "Here's the full implementation..."    │   │
│  │ (agentId: a785a15 for future resume)                │   │
│  └─────────────────────────────────────────────────────┘   │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

---

## Key Takeaways

1. **Agents are sidechains** - Separate conversations marked with `isSidechain: true`
2. **Agent ID ≠ Session ID** - Short hash vs UUID, different purposes
3. **Same log format** - Minor field differences based on capabilities
4. **Resume appends** - New prompts added to same log, full context preserved
5. **Model affects features** - Haiku = no thinking, Opus = extended thinking
6. **Tool availability differs** - Agents lack TodoWrite, may have different tool sets
7. **Logs are persistent** - Enable resume across conversation, debugging, replay

---

## Advanced: Loading Agent Logs as Standalone Sessions

You can convert an agent log to a standalone Claude Code session. This is useful for:
- Continuing an agent's work outside the parent session
- Debugging agent behavior interactively
- Forking an agent's context for experimentation

### Conversion Steps

#### 1. Generate a New Session ID

```bash
NEW_UUID=$(uuidgen | tr '[:upper:]' '[:lower:]')
```

#### 2. Transform the Log

Agent logs need three field changes:
- `isSidechain`: `true` → `false`
- `sessionId`: parent UUID → new UUID
- `agentId`: remove field

```bash
AGENT_LOG="$HOME/.claude/projects/<project-path>/agent-a785a15.jsonl"
PROJECT_DIR="$HOME/.claude/projects/<project-path>"

jq -c --arg uuid "$NEW_UUID" '
  .isSidechain = false |
  .sessionId = $uuid |
  del(.agentId)
' < "$AGENT_LOG" > "${PROJECT_DIR}/${NEW_UUID}.jsonl"
```

#### 3. Resume the Converted Session

```bash
claude --resume $NEW_UUID
```

### Complete Script

```bash
#!/bin/bash
set -e

AGENT_ID="${1:?Usage: $0 <agent-id>}"
PROJECT_DIR="$HOME/.claude/projects/-Users-lherron-projects-rex"
AGENT_LOG="${PROJECT_DIR}/agent-${AGENT_ID}.jsonl"

if [[ ! -f "$AGENT_LOG" ]]; then
  echo "Agent log not found: $AGENT_LOG"
  exit 1
fi

NEW_UUID=$(uuidgen | tr '[:upper:]' '[:lower:]')

jq -c --arg uuid "$NEW_UUID" '
  .isSidechain = false |
  .sessionId = $uuid |
  del(.agentId)
' < "$AGENT_LOG" > "${PROJECT_DIR}/${NEW_UUID}.jsonl"

echo "Created session: $NEW_UUID"
echo "Resume with: claude --resume $NEW_UUID"
```

### What Works

| Aspect | Status |
|--------|--------|
| Session file creation | ✅ Works |
| Resume command | ✅ Works |
| Recent context | ✅ Preserved |
| Tool calls history | ✅ Preserved |
| File read history | ✅ Preserved |

### Limitations

| Limitation | Explanation |
|------------|-------------|
| **Context summarization** | Long agent logs get summarized; older messages may be compressed |
| **No `file-history-snapshot`** | Agent logs lack this entry; file edit history may be incomplete |
| **Tool availability** | Session may have different tools than the original agent |
| **Thinking metadata** | Missing if agent used Haiku (no extended thinking) |

### Context Summarization Behavior

When resuming a converted agent session, Claude Code applies the same context management as regular sessions:

- **Recent messages**: Fully preserved in active context
- **Older messages**: Summarized to fit context window
- **Large logs** (~100KB+): Expect summarization of earlier portions

This means you'll have good recall of the agent's recent work, but may lose details from the beginning of long exploration sessions.

### Example: Verifying Context

After resuming, test what context is available:

```bash
# Test recent context
claude --resume $NEW_UUID --print "What was the last file you read?"

# Test older context (may be summarized)
claude --resume $NEW_UUID --print "What was the first thing you were asked to do?"
```

If the second query returns incomplete information, the older context was summarized.
