# Rex Bootstrap Architecture

> Driving Claude Code from Discord via tmux + hooks

## Overview

Rex bridges Discord to local Claude Code sessions, enabling "AGI in your pocket" similar to Yam Peleg's WhatsApp setup. Each Discord channel maps to a separate project with its own Claude session.

**Key design principles:**
1. **Project-per-channel** - Each channel has its own Claude session in a dedicated project directory
2. **Hooks capture all output** - Claude doesn't know about Discord; hooks intercept everything
3. **Progressive updates via message edits** - Show tool calls inline, then final response

## Bootstrap Checklist (Minimal)

### Prereqs

- **Node.js 18+** (for built-in `fetch`)
- **tmux** installed and on `PATH`
- **Claude Code** installed and working locally (and hooks enabled)
- **Discord bot** created and invited to your server
  - Enable **Message Content Intent** in the Discord Developer Portal
  - Grant permissions: View Channels, Read Message History, Send Messages, Add Reactions

### Discord bot setup (one-time)

1. Discord Developer Portal → create an **Application** → add a **Bot** → copy `DISCORD_TOKEN`.
2. Enable **Privileged Gateway Intents** you need (at minimum: **Message Content Intent**).
3. Invite the bot to your server via an OAuth2 URL (scope: `bot`) with the permissions above.

### First run (local dev)

1. Create `.env` (see [Environment Variables](#environment-variables)).
2. Start the bot (`rex start`) and confirm it prints the hook receiver port (default `7420`).
3. Register a project (`rex add-project /abs/path/to/project`).
4. In Discord, send a message in the project channel and confirm:
   - a tmux session is created (e.g. `rex-my-app`)
   - Claude receives the message in that session
   - Rex edits the Discord placeholder message as hooks fire

### Common footguns (worth addressing in the first bootstrap)

- **Stable project IDs:** don’t derive `projectId` from `cwd` unless you can guarantee uniqueness; prefer setting `REX_PROJECT_ID` per-project in hook commands.
- **Local hooks during development:** don’t rely on `npx @rex/hooks ...` unless `@rex/hooks` is published; for local dev, point hook commands at a built local CLI entrypoint.
- **Discord edit limits:** throttle/collapse rapid hook updates to avoid rate limits during tool-heavy runs.
- **Discord message limits:** handle the 2000-char limit (chunk long assistant/tool output or use files/attachments).
- **Permission gating:** on `PermissionRequest`, add ✅/❌ reactions and pause the per-project queue until a decision (timeout should default to deny).
- **See also:** `HOOKS-OVERVIEW.md` (hook event details) and `TMUX.md` (tmux I/O patterns)

## Architecture

```
                         ┌─────────────────────┐
                         │      Discord        │
                         │      Server         │
                         └──────────┬──────────┘
                                    │
                    ┌───────────────┼───────────────┐
                    │               │               │
                    ▼               ▼               ▼
              #project-a      #project-b      #project-c
                    │               │               │
                    └───────────────┼───────────────┘
                                    │
                                    ▼
                         ┌─────────────────────┐
                         │     Rex Bot         │
                         │  ┌───────────────┐  │
                         │  │ Channel Router│  │
                         │  │ Message Queue │  │
                         │  │ Discord API   │  │
                         │  └───────┬───────┘  │
                         └──────────┼──────────┘
                                    │
            ┌───────────────────────┼───────────────────────┐
            │                       │                       │
            ▼                       ▼                       ▼
   tmux send-keys           tmux send-keys          tmux send-keys
            │                       │                       │
            ▼                       ▼                       ▼
┌───────────────────┐   ┌───────────────────┐   ┌───────────────────┐
│ tmux: project-a   │   │ tmux: project-b   │   │ tmux: project-c   │
│ cwd: ~/projects/a │   │ cwd: ~/projects/b │   │ cwd: ~/projects/c │
│ ┌───────────────┐ │   │ ┌───────────────┐ │   │ ┌───────────────┐ │
│ │  Claude Code  │ │   │ │  Claude Code  │ │   │ │  Claude Code  │ │
│ │               │ │   │ │               │ │   │ │               │ │
│ │  [hooks]──────┼─┼───┼─┼───[hooks]─────┼─┼───┼─┼───[hooks]─────┼─┤
│ └───────────────┘ │   │ └───────────────┘ │   │ └───────────────┘ │
└───────────────────┘   └───────────────────┘   └───────────────────┘
            │                       │                       │
            └───────────────────────┼───────────────────────┘
                                    │
                                    ▼
                         ┌─────────────────────┐
                         │   Hook Events       │
                         │   (IPC to Bot)      │
                         └──────────┬──────────┘
                                    │
                                    ▼
                         ┌─────────────────────┐
                         │   Discord Message   │
                         │   Create/Edit       │
                         └─────────────────────┘
```

## Data Flow

```
1. User sends message in #project-a
                    │
                    ▼
2. Bot looks up channel → project mapping
   Bot creates Discord message: "⏳ Processing..."
   Bot stores message_id in state/project-a/current_message
                    │
                    ▼
3. Bot checks: tmux has-session -t project-a?
   ├── NO  → tmux new-session -d -s project-a -c ~/projects/a 'claude'
   └── YES → continue
                    │
                    ▼
4. Bot runs: tmux send-keys -t project-a "user message" Enter
                    │
                    ▼
5. Claude processes (full interactive mode)
        │
        ├──► PreToolUse hook fires
        │    → Bot edits message: "🔧 Reading file.ts..."
        │
        ├──► PostToolUse hook fires
        │    → Bot edits message: "✓ Read file.ts (245 lines)"
        │
        ├──► (more tool calls...)
        │
        └──► Stop hook fires
             → Bot reads transcript, extracts response
             → Bot edits message with final response
                    │
                    ▼
5. User sees progressive updates, then final answer
```

## Message Edit Flow (Example)

```
┌─────────────────────────────────────────────────────────────┐
│ User: "Fix the bug in auth.ts"                              │
├─────────────────────────────────────────────────────────────┤
│ Rex: ⏳ Processing...                         [initial]     │
├─────────────────────────────────────────────────────────────┤
│ Rex: 🔧 Reading src/auth.ts...                [PreToolUse]  │
├─────────────────────────────────────────────────────────────┤
│ Rex: 📄 src/auth.ts                           [PostToolUse] │
│      ✓ Read 156 lines                                       │
│      🔧 Editing src/auth.ts...                              │
├─────────────────────────────────────────────────────────────┤
│ Rex: 📄 src/auth.ts                           [PostToolUse] │
│      ✓ Read 156 lines                                       │
│      ✓ Fixed null check on line 42                          │
│                                                             │
│      ──────────────────────────                             │
│      Fixed the auth bug. The issue was a missing null       │
│      check before accessing `user.token`.        [Stop]     │
└─────────────────────────────────────────────────────────────┘
```

## Hooks Strategy

| Hook | Event | Action |
|------|-------|--------|
| **PreToolUse** | Tool about to run | Edit message: "🔧 Running {tool}..." |
| **PermissionRequest** | Permission dialog shown | Add ✅/❌ reactions; wait for an authorized user’s reaction; then approve/deny in the tmux Claude session |
| **PostToolUse** | Tool completed | Edit message: "✓ {tool} completed" with summary |
| **Stop** | Claude finished | Parse transcript, edit message with final response |
| **Notification** | Non-permission notification | Optional: forward to Discord (usually low priority) |

## Directory Layout

```
rex/
├── packages/
│   ├── bot/                       # Discord bot + tmux bridge
│   │   ├── src/
│   │   │   ├── index.ts           # Entry point
│   │   │   ├── discord.ts         # Discord client, message editing
│   │   │   ├── router.ts          # Channel → project mapping
│   │   │   ├── sessions.ts        # tmux session management
│   │   │   ├── queue.ts           # Message queue
│   │   │   └── attachments.ts     # Download Discord attachments
│   │   ├── package.json
│   │   └── tsconfig.build.json
│   │
│   ├── hooks/                     # Hook CLI (npx @rex/hooks <event>)
│   │   ├── src/
│   │   │   ├── index.ts           # CLI entry point
│   │   │   ├── pre-tool-use.ts    # Signal tool starting
│   │   │   ├── permission-request.ts # Forward permission prompts
│   │   │   ├── post-tool-use.ts   # Signal tool completed
│   │   │   ├── stop.ts            # Parse transcript, signal done
│   │   │   └── notification.ts    # Forward non-permission notifications (optional)
│   │   ├── package.json
│   │   └── tsconfig.build.json
│   │
│   ├── cli/                       # Rex CLI (rex add-project, rex start)
│   │   ├── src/
│   │   │   ├── index.ts           # CLI entry point
│   │   │   ├── add-project.ts     # Add project command
│   │   │   ├── remove-project.ts  # Remove project command
│   │   │   ├── list.ts            # List projects command
│   │   │   └── start.ts           # Start bot command
│   │   ├── package.json
│   │   └── tsconfig.build.json
│   │
│   └── shared/                    # Shared utilities
│       ├── src/
│       │   ├── config.ts          # Paths, constants
│       │   ├── ipc.ts             # IPC protocol (hooks ↔ bot)
│       │   ├── transcript.ts      # Parse Claude transcript JSONL
│       │   └── types.ts           # Common types
│       ├── package.json
│       └── tsconfig.build.json
│
├── state/                         # Runtime state (gitignored)
│   ├── projects.json              # Channel → project mapping
│   └── messages/                  # Current message state per project
│       └── {projectId}.json
├── .env.example
├── .gitignore
├── biome.json
├── package.json
└── tsconfig.json
```

### Per-Project Structure (created by `rex add-project`)

```
~/projects/my-app/
├── .claude/
│   └── settings.json              # Rex hooks configuration
└── ... (existing project files)
```

## Package Structure

| Package | npm Name | Purpose |
|---------|----------|---------|
| `packages/bot` | `@rex/bot` | Discord listener, message editing, tmux bridge, queue |
| `packages/hooks` | `@rex/hooks` | Hook CLI invoked by Claude Code, POSTs to bot |
| `packages/cli` | `@rex/cli` | Rex management CLI (`rex add-project`, `rex start`) |
| `packages/shared` | `@rex/shared` | IPC protocol, transcript parsing, types |

## IPC: Hooks → Bot Communication

Hooks need to send events to the bot for Discord message updates. Options:

| Method | Pros | Cons |
|--------|------|------|
| **Unix socket** | Fast, bidirectional | More complex setup |
| **HTTP localhost** | Simple, works everywhere | Slight overhead |
| **File watching** | Dead simple | Polling latency |
| **Named pipe** | Fast, simple | Platform-specific |

**Recommended for bootstrap: HTTP localhost**

```
Hook fires → POST http://localhost:7420/event → Bot updates Discord
```

## Core Implementation

### packages/shared/src/types.ts

```typescript
export interface ProjectConfig {
  channelId: string;
  projectPath: string;
  tmuxSession: string;
}

export interface HookEvent {
  type: 'pre_tool_use' | 'permission_request' | 'post_tool_use' | 'stop' | 'notification';
  projectId: string;
  timestamp: string;
  payload: unknown;
}

export interface PreToolUsePayload {
  tool_name: string;
  tool_input: Record<string, unknown>;
}

export interface PermissionRequestPayload {
  tool_name: string;
  tool_input: Record<string, unknown>;
}

export interface PostToolUsePayload {
  tool_name: string;
  tool_input: Record<string, unknown>;
  tool_response: string;
}

export interface StopPayload {
  transcript_path: string;
  assistant_response: string;  // Extracted from transcript
}

export interface NotificationPayload {
  notification_type: string;
  message: string;
}
```

### packages/bot/src/index.ts

```typescript
import { Client, GatewayIntentBits } from 'discord.js';
import express from 'express';
import { ChannelRouter } from './router.js';
import { SessionManager } from './sessions.js';
import { MessageUpdater } from './discord.js';

const discord = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

const router = new ChannelRouter();
const sessions = new SessionManager();
const updater = new MessageUpdater(discord);

// Discord message handler
discord.on('messageCreate', async (msg) => {
  if (msg.author.bot) return;

  const project = router.getProject(msg.channelId);
  if (!project) return;  // Not a Rex channel

  // Create placeholder message
  const reply = await msg.reply('⏳ Processing...');
  await updater.setCurrentMessage(project.id, reply.id, msg.channelId);

  // Ensure Claude session exists
  await sessions.ensureSession(project);

  // Send to Claude
  await sessions.sendMessage(project, msg.content);
});

// Hook event receiver (HTTP)
const app = express();
app.use(express.json());

app.post('/event', async (req, res) => {
  const event = req.body as HookEvent;

  switch (event.type) {
    case 'pre_tool_use':
      await updater.showToolStarting(event.projectId, event.payload);
      break;
    case 'permission_request':
      await updater.showPermissionRequest(event.projectId, event.payload);
      break;
    case 'post_tool_use':
      await updater.showToolCompleted(event.projectId, event.payload);
      break;
    case 'stop':
      await updater.showFinalResponse(event.projectId, event.payload);
      break;
    case 'notification':
      await updater.showNotification(event.projectId, event.payload);
      break;
  }

  res.json({ ok: true });
});

app.listen(7420, () => console.log('Rex hook receiver on :7420'));
discord.login(process.env.DISCORD_TOKEN);
```

### packages/bot/src/sessions.ts

```typescript
import { exec } from 'child_process';
import { promisify } from 'util';
import type { ProjectConfig } from '@rex/shared';

const execAsync = promisify(exec);

export class SessionManager {
  /**
   * Ensures a Claude session exists for the project.
   * If no tmux session exists, starts one with `claude` in the project directory.
   * This is called on every message - lazy session creation.
   */
  async ensureSession(project: ProjectConfig): Promise<boolean> {
    const { tmuxSession, projectPath } = project;

    try {
      await execAsync(`tmux has-session -t ${tmuxSession} 2>/dev/null`);
      return false;  // Already existed
    } catch {
      // Session doesn't exist, create it with Claude
      await execAsync(
        `tmux new-session -d -s ${tmuxSession} -c ${projectPath} 'claude'`
      );
      // Give Claude a moment to start up
      await new Promise(resolve => setTimeout(resolve, 1000));
      return true;  // Newly created
    }
  }

  async sendMessage(project: ProjectConfig, message: string): Promise<void> {
    const escaped = message.replace(/'/g, "'\\''");
    await execAsync(
      `tmux send-keys -t ${project.tmuxSession} '${escaped}' Enter`
    );
  }

  async isSessionAlive(project: ProjectConfig): Promise<boolean> {
    try {
      await execAsync(`tmux has-session -t ${project.tmuxSession} 2>/dev/null`);
      return true;
    } catch {
      return false;
    }
  }

  async killSession(project: ProjectConfig): Promise<void> {
    await execAsync(`tmux kill-session -t ${project.tmuxSession}`).catch(() => {});
  }
}
```

### packages/hooks/src/post-tool-use.ts

```typescript
#!/usr/bin/env tsx
import { readFileSync } from 'fs';

const REX_BOT_URL = process.env.REX_BOT_URL || 'http://localhost:7420';

// Hook receives JSON on stdin
const input = JSON.parse(readFileSync(0, 'utf-8'));

// Determine project from cwd or env
const projectId = process.env.REX_PROJECT_ID || process.cwd().split('/').pop();

const event = {
  type: 'post_tool_use',
  projectId,
  timestamp: new Date().toISOString(),
  payload: {
    tool_name: input.tool_name,
    tool_input: input.tool_input,
    tool_response: input.tool_response?.substring(0, 500),  // Truncate
  },
};

// Send to bot
fetch(`${REX_BOT_URL}/event`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(event),
}).catch(() => {});  // Fire and forget

process.exit(0);
```

### packages/hooks/src/stop.ts

```typescript
#!/usr/bin/env tsx
import { readFileSync } from 'fs';

const REX_BOT_URL = process.env.REX_BOT_URL || 'http://localhost:7420';

const input = JSON.parse(readFileSync(0, 'utf-8'));

// Skip if in stop hook loop
if (input.stop_hook_active) {
  process.exit(0);
}

const projectId = process.env.REX_PROJECT_ID || process.cwd().split('/').pop();

// Parse transcript to get assistant's response
function extractLastResponse(transcriptPath: string): string {
  try {
    const lines = readFileSync(transcriptPath, 'utf-8').trim().split('\n');

    // Find last assistant message
    for (let i = lines.length - 1; i >= 0; i--) {
      const entry = JSON.parse(lines[i]);
      if (entry.type === 'assistant' && entry.message?.content) {
        // Extract text content
        const textParts = entry.message.content
          .filter((c: any) => c.type === 'text')
          .map((c: any) => c.text);
        return textParts.join('\n');
      }
    }
  } catch {
    return '[Could not parse response]';
  }
  return '';
}

const assistantResponse = extractLastResponse(input.transcript_path);

const event = {
  type: 'stop',
  projectId,
  timestamp: new Date().toISOString(),
  payload: {
    transcript_path: input.transcript_path,
    assistant_response: assistantResponse,
  },
};

fetch(`${REX_BOT_URL}/event`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(event),
}).catch(() => {});

process.exit(0);
```

## Hook Installation

Hooks are installed **per-project** in each project's `.claude/settings.json`. When you run `rex add-project`, it creates the hooks config in that project directory.

```json
// ~/projects/my-app/.claude/settings.json
{
  "hooks": {
    "PreToolUse": [{
      "hooks": [{
        "type": "command",
        "command": "REX_PROJECT_ID=my-app npx @rex/hooks pre-tool-use"
      }]
    }],
    "PermissionRequest": [{
      "hooks": [{
        "type": "command",
        "command": "REX_PROJECT_ID=my-app npx @rex/hooks permission-request"
      }]
    }],
    "PostToolUse": [{
      "hooks": [{
        "type": "command",
        "command": "REX_PROJECT_ID=my-app npx @rex/hooks post-tool-use"
      }]
    }],
    "Stop": [{
      "hooks": [{
        "type": "command",
        "command": "REX_PROJECT_ID=my-app npx @rex/hooks stop"
      }]
    }],
    "Notification": [{
      "hooks": [{
        "type": "command",
        "command": "REX_PROJECT_ID=my-app npx @rex/hooks notification"
      }]
    }]
  }
}
```

### Local development (no publish)

If `@rex/hooks` isn’t published yet, point hook commands at your local built hooks CLI instead of `npx`, e.g.:

```json
{
  "type": "command",
  "command": "REX_PROJECT_ID=my-app node /abs/path/to/rex/packages/hooks/dist/index.js pre-tool-use"
}
```

The `@rex/hooks` package is a CLI that handles all hook types and POSTs to the bot.

## Channel → Project Mapping

```json
// state/projects.json
{
  "channels": {
    "1234567890": {
      "projectPath": "/Users/lherron/projects/my-app",
      "tmuxSession": "rex-my-app"
    },
    "0987654321": {
      "projectPath": "/Users/lherron/projects/another-app",
      "tmuxSession": "rex-another-app"
    }
  }
}
```

## Environment Variables

```bash
# .env
DISCORD_TOKEN=your_bot_token
DISCORD_GUILD_ID=your_server_id
REX_STATE_DIR=./state
REX_BOT_PORT=7420
REX_BOT_URL=http://127.0.0.1:7420
```

## Why This Approach

| Aspect | Benefit |
|--------|---------|
| **Claude is unaware of Discord** | Clean separation, no special instructions needed |
| **Hooks capture everything** | Structured data, not terminal scraping |
| **Message editing** | Progressive UX, see tool calls as they happen |
| **Project isolation** | Each channel = independent Claude session + cwd |
| **tmux persistence** | Sessions survive, can attach to debug |

## What We Need for Bootstrap

1. **@rex/bot** - Discord client, HTTP server for hooks, tmux management, message queue
2. **@rex/hooks** - CLI that handles hook events and POSTs to bot
3. **@rex/shared** - Types, transcript parsing, IPC protocol
4. **@rex/cli** - `rex add-project`, `rex start`, etc.
5. **Per-project hooks** - `.claude/settings.json` created by `rex add-project`

## Design Decisions

| Question | Decision |
|----------|----------|
| **Hook installation** | Per-project in `.claude/settings.json`, not global |
| **Project discovery** | Rex CLI: `rex add-project ~/projects/MyApp` (channel name = project name) |
| **Concurrent messages** | Queue, process sequentially |
| **Long responses** | Split into multiple Discord messages |
| **Attachments** | Download to temp, pass path to Claude |

## Rex CLI

```bash
# Add a project (creates Discord channel named "myapp", installs hooks)
rex add-project ~/projects/myapp

# List registered projects
rex list

# Remove a project
rex remove-project myapp

# Start the bot
rex start
```

### `rex add-project` Flow

1. Validate project path exists
2. Derive channel name from directory name (e.g., `my-app` → `#my-app`)
3. Create Discord channel via API (or find existing)
4. Add to `state/projects.json` mapping
5. Write `.claude/settings.json` in project directory with hook config
6. Optionally start tmux session

## Message Queue

When Claude is busy processing, new messages are queued:

```typescript
// packages/bot/src/queue.ts
interface QueuedMessage {
  projectId: string;
  channelId: string;
  messageId: string;
  content: string;
  attachments: string[];  // Downloaded file paths
  timestamp: Date;
}

class MessageQueue {
  private queues: Map<string, QueuedMessage[]> = new Map();
  private processing: Set<string> = new Set();

  enqueue(projectId: string, message: QueuedMessage): void {
    if (!this.queues.has(projectId)) {
      this.queues.set(projectId, []);
    }
    this.queues.get(projectId)!.push(message);
  }

  isProcessing(projectId: string): boolean {
    return this.processing.has(projectId);
  }

  async processNext(projectId: string): Promise<void> {
    const queue = this.queues.get(projectId);
    if (!queue?.length || this.isProcessing(projectId)) return;

    this.processing.add(projectId);
    const msg = queue.shift()!;
    // ... send to Claude
  }

  markComplete(projectId: string): void {
    this.processing.delete(projectId);
    this.processNext(projectId);  // Process next in queue
  }
}
```

## Attachment Handling

```typescript
// packages/bot/src/attachments.ts
import { Attachment } from 'discord.js';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { tmpdir } from 'os';
import { join } from 'path';

async function downloadAttachment(attachment: Attachment): Promise<string> {
  const tempPath = join(tmpdir(), `rex-${Date.now()}-${attachment.name}`);
  const response = await fetch(attachment.url);
  await pipeline(response.body, createWriteStream(tempPath));
  return tempPath;
}

// In message handler:
const attachmentPaths = await Promise.all(
  msg.attachments.map(a => downloadAttachment(a))
);

// Format message to Claude:
let content = msg.content;
if (attachmentPaths.length) {
  content += '\n\nAttachments:\n' + attachmentPaths.map(p => `- ${p}`).join('\n');
}
```
