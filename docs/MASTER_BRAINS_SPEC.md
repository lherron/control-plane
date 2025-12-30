# Master Brains Specification

> "Master Blaster runs Bartertown."

This document specifies the implementation of **intelligent Master** - giving the sidecar a pi-session brain so it can handle queries conversationally rather than with templates.

## Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                        User Message                              │
└─────────────────────────┬───────────────────────────────────────┘
                          ▼
┌─────────────────────────────────────────────────────────────────┐
│                   HybridTriageService                            │
│  (unchanged - pattern matching + optional LLM classifier)        │
└────────────┬────────────────────────────────────┬───────────────┘
             │                                    │
     handler: 'sidecar'                   handler: 'agent'
             │                                    │
             ▼                                    ▼
┌─────────────────────────┐          ┌─────────────────────────────┐
│   MasterPiResponder     │          │   Blaster (Full Agent)      │
│   ─────────────────     │          │   ──────────────────────    │
│   • haiku model         │          │   • opus/sonnet model       │
│   • minimal tools       │─escalate─▶   • all tools (bash, edit)  │
│   • conversational      │          │   • full project skills     │
│   • knows when to defer │          │   • hook permissions        │
└─────────────────────────┘          └─────────────────────────────┘
```

## Current State

**Triage** (`HybridTriageService` in `packages/sidecar/src/triage.ts`):
- Pattern-based routing with configurable always/never patterns
- Simple question detection (greetings, time/date queries)
- Complexity detection (code keywords, errors, debugging)
- Optional LLM classifier fallback for ambiguous cases

**Responder** (`BasicSidecarResponder` in `packages/sidecar/src/responder.ts`):
- Template-based responses only
- Commands: `/status`, `/restart`, `/help`
- Canned responses for greetings, time, date
- Falls back to generic "I can answer quick questions" message

**Gap**: Master can't actually *think*. It just pattern-matches and returns templates.

## Phase 1: Master Gets a Brain

### Goal

Replace template-based `BasicSidecarResponder` with `MasterPiResponder` that:
1. Uses a pi-session with haiku model for fast, cheap responses
2. Has a focused system prompt for its limited role
3. Has a single tool: `escalate_to_blaster` to route work it can't handle
4. Maintains session state for multi-turn conversations

### Architecture

```
packages/sidecar/src/
├── triage.ts                    # unchanged
├── responder.ts                 # interface only (keep BasicSidecarResponder for tests)
├── master/
│   ├── index.ts                 # exports
│   ├── master-pi-responder.ts   # MasterPiResponder class
│   ├── master-session.ts        # PiSession wrapper for Master
│   ├── master-system-prompt.ts  # System prompt
│   └── tools/
│       └── escalate.ts          # escalate_to_blaster tool
└── index.ts                     # updated exports
```

### MasterPiResponder

```typescript
interface MasterPiResponderConfig {
  model?: string;              // default: 'claude-3-haiku-20240307'
  maxTokens?: number;          // default: 1024
  stateDir?: string;           // session persistence
  projectId: ProjectId;
}

interface MasterPiResponderDeps {
  // For escalation - enqueues a run with Blaster
  enqueueRun: (projectId: ProjectId, prompt: string, context?: string) => Promise<RunId>;

  // Optional: status/restart for /status, /restart commands
  getSessionStatus?: (projectId: ProjectId, sessionId?: SessionId) => Promise<SessionStatus>;
  restartSession?: (projectId: ProjectId, sessionId?: SessionId, reason?: string) => Promise<void>;
}

class MasterPiResponder implements SidecarResponder {
  private session: MasterSession | null = null;

  async respond(
    input: NormalizedInput,
    triage: TriageResult,
    context: TriageContext,
  ): Promise<SidecarResponse>;
}
```

### MasterSession

Wraps a pi-session configured for Master's limited role:

```typescript
interface MasterSessionConfig {
  projectId: ProjectId;
  model: string;
  maxTokens: number;
  stateDir: string;
  systemPrompt: string;
  tools: MasterTool[];
}

class MasterSession {
  // Lazy initialization - session created on first message
  async ensureStarted(): Promise<void>;

  // Send message and get response
  async sendMessage(content: string): Promise<MasterResponse>;

  // Check if response indicates escalation
  isEscalation(response: MasterResponse): boolean;

  // Graceful shutdown
  async stop(): Promise<void>;
}

interface MasterResponse {
  content: string;
  toolCalls?: ToolCall[];
  escalation?: {
    refinedPrompt: string;
    context?: string;
  };
}
```

### Escalate Tool

The single tool Master has access to:

```typescript
const escalateTool = {
  name: 'escalate_to_blaster',
  description: `
    Route this request to Blaster (the full coding agent) because it requires:
    - File reading, writing, or editing
    - Running commands or tests
    - Multi-step reasoning or investigation
    - Code changes or debugging

    Use this when the user's request is beyond simple Q&A.
  `,
  parameters: {
    type: 'object',
    properties: {
      refined_prompt: {
        type: 'string',
        description: 'A clear, refined version of the user\'s request for Blaster. Include any clarifications gathered from conversation.',
      },
      context: {
        type: 'string',
        description: 'Optional additional context to pass to Blaster (e.g., preferences learned, constraints mentioned).',
      },
    },
    required: ['refined_prompt'],
  },
};
```

### System Prompt

```markdown
You are Master, the fast-response assistant for Rex.

## Your Role
- Answer simple questions directly and conversationally
- Clarify ambiguous requests before routing to Blaster
- Route complex work to Blaster (the coding agent) using escalate_to_blaster

## What You Can Handle
- Greetings and casual conversation
- Questions about time, date, general knowledge
- Clarifying what the user wants before routing
- Simple status queries (you have access to session info)

## What Requires Blaster
- ANY file reading, writing, or editing
- Running commands, tests, or builds
- Code investigation or debugging
- Multi-step tasks

## Guidelines
- Be concise (1-3 sentences typically)
- When in doubt, ask a clarifying question OR escalate
- Never pretend you can do things you can't
- If the user asks you to do something technical, escalate immediately

## Example Interactions

User: "hi"
You: "Hey! What can I help you with?"

User: "fix the bug in auth.ts"
You: [escalate_to_blaster: "Fix bug in auth.ts"]

User: "can you help me with something?"
You: "Sure! What do you need?"

User: "I need to update the login flow"
You: "Got it. Any specific changes in mind, or should I have Blaster investigate first?"

User: "just make it faster"
You: [escalate_to_blaster: "Improve performance of the login flow - investigate current implementation and optimize"]
```

### Response Flow

```
1. User message arrives
2. Triage routes to sidecar (handler: 'sidecar')
3. MasterPiResponder.respond() called
4. Master session sends message to haiku
5. Haiku responds:
   a. Direct answer → return SidecarResponse with content
   b. Tool call (escalate_to_blaster) →
      - Call deps.enqueueRun() with refined prompt
      - Return SidecarResponse indicating handoff
6. Gateway renders Master's response
7. If escalated, Blaster run begins
```

### Escalation UX

When Master escalates, the user sees:

```
Master: "I'll hand this off to Blaster."

[Blaster starts working...]
```

The escalation is seamless - Master acknowledges, then Blaster takes over.

### Session Lifecycle

- **Per-project**: One Master session per project (not per conversation)
- **Lazy start**: Session created on first message to that project
- **Persistent**: Session survives across user messages
- **Restart**: `/restart` command restarts both Master and Blaster sessions

### Configuration

In space config (`space.json`):

```json
{
  "sidecar": {
    "enabled": true,
    "mode": "hybrid",
    "master": {
      "model": "claude-3-haiku-20240307",
      "maxTokens": 1024
    }
  }
}
```

### Integration Points

**InputRouter** (control-plane):
```typescript
// After triage returns handler: 'sidecar'
if (triage.handler === 'sidecar') {
  const response = await this.masterResponder.respond(input, triage, context);

  // Emit response for gateway to render
  this.eventHub.emit({
    type: 'cp.sidecar.response',
    projectId: input.projectId,
    response,
  });

  // If Master escalated, the run is already enqueued
  // (MasterPiResponder called enqueueRun internally)
}
```

**Dependencies needed by MasterPiResponder**:
- `RunManager.enqueue()` - for escalation
- `SessionRepository.status()` - for /status command
- `PiSessionBackend` (or new lightweight wrapper) - for Master's pi-session

---

## Phase 2: Master Gets Tools

After Phase 1 is stable, add tools so Master can answer more questions directly.

### Phase 2 Tools

| Tool | Purpose | Example Use |
|------|---------|-------------|
| `get_recent_events` | Read EventHub cache | "What did Blaster just do?" |
| `get_run_queue` | See pending runs | "How many tasks are queued?" |
| `get_session_status` | Detailed session info | "Is Blaster running?" |
| `get_project_info` | Project metadata | "What space is this?" |
| `cancel_run` | Cancel active/queued run | "Cancel that task" |
| `get_user_preferences` | Read stored preferences | "What's my code style?" |
| `set_user_preference` | Store preference | "Always use tabs" |

### Phase 2 System Prompt Additions

```markdown
## Additional Capabilities (Phase 2)

You now have tools to:
- Check what Blaster is working on (get_recent_events, get_run_queue)
- Get session and project status
- Cancel runs if the user asks
- Remember user preferences

Use these to answer questions directly instead of escalating.
```

### Phase 2 Architecture

```
packages/sidecar/src/master/tools/
├── escalate.ts          # Phase 1
├── context.ts           # get_recent_events, get_run_queue, get_session_status
├── control.ts           # cancel_run
└── memory.ts            # get/set_user_preference
```

---

## Implementation Checklist

### Phase 1

- [ ] Create `packages/sidecar/src/master/` directory structure
- [ ] Implement `MasterSession` wrapping pi-session
- [ ] Implement `escalate_to_blaster` tool
- [ ] Write Master system prompt
- [ ] Implement `MasterPiResponder`
- [ ] Update `InputRouter` to use `MasterPiResponder`
- [ ] Add configuration for Master model/tokens
- [ ] Handle session lifecycle (lazy start, restart)
- [ ] Test: Master answers simple questions
- [ ] Test: Master escalates complex requests
- [ ] Test: Escalation enqueues Blaster run
- [ ] E2E test: Use virtu + debug-rex skill to validate full flow

### Phase 2

- [ ] Implement `get_recent_events` tool
- [ ] Implement `get_run_queue` tool
- [ ] Implement `get_session_status` tool
- [ ] Implement `cancel_run` tool
- [ ] Implement preference storage (KV store)
- [ ] Implement `get/set_user_preference` tools
- [ ] Update system prompt with new capabilities
- [ ] Test: Master answers "what are you working on?" using events
- [ ] Test: Master cancels runs on request
- [ ] Test: Preferences persist across sessions

---

## Open Questions

1. **Session isolation**: Should Master's pi-session be completely separate from Blaster's, or share any state?
   - **Recommendation**: Completely separate. Different purposes, different models.

2. **Escalation visibility**: Should escalation be visible to user, or seamless?
   - **Recommendation**: Brief acknowledgment ("Handing off to Blaster...") then seamless.

3. **Concurrent escalation**: What if user sends another message while Blaster is running?
   - **Recommendation**: Master handles it. Can say "Blaster is working on X, want to queue this too?"

4. **Master failures**: What if Master's session errors?
   - **Recommendation**: Fall back to `BasicSidecarResponder` templates, log error.

5. **Cost tracking**: Should Master token usage be tracked separately?
   - **Recommendation**: Yes, for visibility. Tag events with `source: 'master' | 'blaster'`.

---

## Success Criteria

### Phase 1
- Master responds conversationally (not template-y)
- Master correctly escalates code tasks
- Escalation results in Blaster run starting
- Latency < 2s for Master responses (haiku is fast)
- No regression in existing triage accuracy

### Phase 2
- Master answers "what is Blaster doing?" accurately
- Master can cancel runs on request
- User preferences persist and affect behavior
- Master token cost < 10% of Blaster cost for typical usage
