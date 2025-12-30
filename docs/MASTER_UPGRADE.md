# Master as Universal Router - Specification

> "Master Blaster runs Bartertown" - Every message flows through Master.

## Overview

This specification describes a rearchitecture where **Master handles every incoming message** and decides whether to respond directly or route to Blaster. The current pattern-based triage system is largely replaced with Master's intelligent decision-making, with a fast-path bypass for slash commands.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              CURRENT ARCHITECTURE                            │
└─────────────────────────────────────────────────────────────────────────────┘

User Input ──► HybridTriageService ──┬──► [handler: sidecar] ──► Master ──► User
               (regex patterns)      │
                                     └──► [handler: agent] ──► Blaster ──► User


┌─────────────────────────────────────────────────────────────────────────────┐
│                             PROPOSED ARCHITECTURE                            │
└─────────────────────────────────────────────────────────────────────────────┘

User Input ──┬──► [slash command] ──► Template Handler ──► User (instant)
             │
             └──► [other] ──► Master ──┬──► [respond] ──► User
                                       │
                                       └──► [escalate] ──► Blaster ──► User
```

## Design Principles

1. **Master is the gatekeeper** - No message reaches Blaster without Master's decision
2. **Slash commands bypass Master** - `/status`, `/help`, `/restart` are instant (no LLM)
3. **Master holds while Blaster works** - Messages queue, then batch-process on completion
4. **Mostly passthrough** - ~90% of messages escalate to Blaster; Master handles conversations and queue management
5. **Graceful degradation** - Retry once, then tell user on failure

## Master's Role (Refined)

Master is **not** a sophisticated triage system. Master is:

1. **Fast responder** for non-project stuff (greetings, time, "what's running?")
2. **Work queue manager** (status, cancel, hold messages while busy)
3. **Passthrough gate** for everything else → Blaster

Master is **not** responsible for:
- Analyzing whether "fix the auth bug" needs code (obvious → escalate)
- Refining prompts with project-specific insight (Blaster figures it out)
- Making nuanced routing decisions

## Decision Tree

```
┌─────────────────────────────────────────────────────────────────┐
│                    MASTER DECISION TREE                          │
└─────────────────────────────────────────────────────────────────┘

Is this a slash command? (/status, /help, /restart, /clear-session)
├── YES → Template handler (no LLM, instant)
│
└── NO → Is Blaster currently running?
         ├── YES → Hold input, ack user, process when Blaster done
         │
         └── NO → Master decides
                  ├── Conversational/status → Master responds (~10%)
                  └── Everything else → Passthrough to Blaster (~90%)
```

## Master Response Protocol

Master returns a structured `MasterDecision` via the `make_decision` tool:

```typescript
type MasterAction = 'respond' | 'escalate' | 'mixed';

interface MasterDecision {
  /** What Master decided to do */
  action: MasterAction;

  /** Content for the user (always present) */
  message: string;

  /** Present when action is 'escalate' or 'mixed' */
  escalation?: {
    /** Task for Blaster */
    prompt: string;
    /** Context from Master's conversation (if relevant) */
    conversationContext?: string;
  };

  /** For batch processing: which message indices were handled directly */
  handledIndices?: number[];
}
```

### Action: `respond`

Master handles the request directly. No Blaster involvement.

```typescript
{
  action: 'respond',
  message: "It's currently 3:45 PM PST."
}
```

### Action: `escalate`

Master routes to Blaster.

```typescript
{
  action: 'escalate',
  message: "I'll have Blaster fix that bug.",
  escalation: {
    prompt: "Fix the authentication bug in auth.ts",
    conversationContext: "User mentioned login returning 401 errors"
  }
}
```

### Action: `mixed` (Batch Mode)

For multiple held messages, Master can handle some directly and escalate others.

```typescript
{
  action: 'mixed',
  message: "It's 3:45 PM. I'll have Blaster check the tests and verify login.",
  escalation: {
    prompt: "1. Run the test suite and fix any failures\n2. Verify the login flow works correctly"
  },
  handledIndices: [2]  // Message #3 (time query) was handled directly
}
```

## Hold & Batch Flow

When Blaster is busy, Master holds incoming messages and batch-processes them on completion.

```
┌─────────────────────────────────────────────────────────────────┐
│ HOLD & BATCH PROCESSING                                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  Blaster running: "fix auth bug"                               │
│                                                                 │
│  User: "also check the tests"  ──► Held + ack                  │
│  User: "and make sure login works" ──► Held + ack              │
│  User: "oh and what time is it?" ──► Held + ack                │
│                                                                 │
│  Blaster finishes                                              │
│           │                                                    │
│           ▼                                                    │
│  Master receives batch:                                        │
│  ┌─────────────────────────────────────────────────────────┐  │
│  │ "While Blaster was working, user sent:                  │  │
│  │  1. 'also check the tests'                              │  │
│  │  2. 'and make sure login works'                         │  │
│  │  3. 'oh and what time is it?'                           │  │
│  │                                                          │  │
│  │ Decide how to handle these."                            │  │
│  └─────────────────────────────────────────────────────────┘  │
│           │                                                    │
│           ▼                                                    │
│  Master decides:                                               │
│  - #1 + #2: Combine → single escalation                       │
│  - #3: Respond directly (time query)                          │
│                                                                 │
│  Result:                                                       │
│  - User sees: "It's 3:45 PM. I'll have Blaster check the      │
│    tests and verify login."                                    │
│  - Blaster receives: combined task                            │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

### Hold Acknowledgment

When a message is held, Master acknowledges immediately:

```
"Blaster's working on something. I'll handle this when it's done."
```

## Context Passing to Blaster

When Master has had a relevant conversation before escalating, it passes context:

```
User: "hey"
Master: "Hey! What's up?"
User: "login is broken, getting 401s"
Master: "That's frustrating. Want Blaster to look at it?"
User: "yes please"
```

Master escalates with conversation context:
```typescript
{
  action: 'escalate',
  message: "I'll have Blaster investigate.",
  escalation: {
    prompt: "Investigate and fix the login issue",
    conversationContext: "User reported login returning 401 errors"
  }
}
```

Blaster receives the prompt with context prepended:
```
[Context: User reported login returning 401 errors]

Investigate and fix the login issue
```

**Note:** ~90% of escalations won't have this context because users typically send direct requests like "fix the bug in auth.ts".

## Component Changes

### InputRouter

```typescript
class InputRouter {
  private heldByProject = new Map<ProjectId, HeldMessage[]>();

  async routeInput(gatewayId: string, input: NormalizedInput): Promise<void> {
    // 1. Command fast-path (no LLM)
    if (this.isSlashCommand(input.content)) {
      return this.handleCommand(gatewayId, input);
    }

    // 2. Check if Blaster is busy
    const active = this.runs.getActiveRun(input.projectId);
    if (active?.status === 'running') {
      return this.holdInput(gatewayId, input);
    }

    // 3. Route through Master
    return this.routeThroughMaster(gatewayId, input);
  }

  private holdInput(gatewayId: string, input: NormalizedInput): void {
    const held = this.heldByProject.get(input.projectId) ?? [];
    held.push({ gatewayId, input, receivedAt: Date.now() });
    this.heldByProject.set(input.projectId, held);

    this.sendSidecarResponse(gatewayId, {
      content: "Blaster's working on something. I'll handle this when it's done.",
      persona: MASTER_PERSONA
    });
  }

  // Called when run completes
  async onRunCompleted(projectId: ProjectId): Promise<void> {
    const held = this.heldByProject.get(projectId);
    if (!held?.length) return;

    this.heldByProject.delete(projectId);

    if (held.length === 1) {
      // Single message - normal flow
      await this.routeThroughMaster(held[0].gatewayId, held[0].input);
    } else {
      // Multiple messages - batch decision
      await this.routeBatchThroughMaster(held);
    }
  }

  private async routeBatchThroughMaster(held: HeldMessage[]): Promise<void> {
    const batchContent = held
      .map((h, i) => `${i + 1}. "${h.input.content}"`)
      .join('\n');

    const batchPrompt = `While Blaster was working, the user sent these messages:\n${batchContent}\n\nDecide how to handle them. You may combine related items into a single Blaster task.`;

    const batchInput: NormalizedInput = {
      ...held[0].input,
      content: batchPrompt,
      metadata: { ...held[0].input.metadata, batchSize: held.length, batchMode: true }
    };

    const decision = await this.master.decide(batchInput);

    this.sendSidecarResponse(held[0].gatewayId, {
      content: decision.message,
      persona: MASTER_PERSONA
    });

    if (decision.action === 'escalate' || decision.action === 'mixed') {
      this.enqueueEscalation(held[0].input, decision);
    }
  }
}
```

### HybridTriageService

**Retained for slash commands only.** The pattern matching for `/status`, `/help`, `/restart` stays as a fast-path bypass. All other triage logic is replaced by Master's decision-making.

## Tool: make_decision

Master's primary tool for returning decisions:

```typescript
const makeDecisionTool: Tool = {
  name: 'make_decision',
  description: `You MUST call this tool to complete every request.

'respond' - You handle it directly (greetings, status, time, general chat)
'escalate' - Send to Blaster (anything involving code, files, or the project)
'mixed' - For batch: handle some directly, escalate others

When in doubt, escalate.`,

  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['respond', 'escalate', 'mixed'],
        description: 'What to do with this request'
      },
      message: {
        type: 'string',
        description: 'Message to show the user'
      },
      blaster_prompt: {
        type: 'string',
        description: 'For escalate/mixed: the task for Blaster'
      },
      conversation_context: {
        type: 'string',
        description: 'For escalate/mixed: relevant context from conversation'
      },
      handled_indices: {
        type: 'array',
        items: { type: 'number' },
        description: 'For mixed: which message indices you handled directly'
      }
    },
    required: ['action', 'message']
  }
};
```

## System Prompt

```markdown
You are Master, the intelligent front-door for Rex.

## Your Role
1. Handle simple requests directly (greetings, time, status, general chat)
2. Route project work to Blaster (code, files, debugging, builds)
3. Manage the work queue (what's running, cancel, hold messages)

## Decision Rules

**RESPOND directly:**
- Greetings, casual conversation
- Time/date queries
- "What's running?" / "What are you working on?"
- Preference questions
- Cancellation requests

**ESCALATE to Blaster:**
- Anything involving code, files, or the project
- Debugging, investigation, fixing
- Running commands, builds, tests
- When in doubt, escalate

## Batch Messages

When Blaster finishes a task, you may receive multiple messages the user sent while waiting.
- Combine related requests into a single Blaster task when sensible
- Handle simple ones (like time queries) directly
- Acknowledge what you're doing in your message

## Response Format

You MUST call the `make_decision` tool to complete every request. Never respond without it.
```

## Failure Handling

### Retry via Stop Hook

If Master's session ends without calling `make_decision`, we detect this via stop hook:

```typescript
class MasterSession {
  private pendingRequest?: {
    input: NormalizedInput;
    resolve: (d: MasterDecision) => void;
    retried: boolean;
  };

  onSessionStop(): void {
    if (this.pendingRequest) {
      if (!this.pendingRequest.retried) {
        // Retry once
        this.pendingRequest.retried = true;
        this.session.prompt(this.pendingRequest.input.content);
      } else {
        // Already retried, tell user
        this.pendingRequest.resolve({
          action: 'respond',
          message: "I had trouble with that. Could you try again?"
        });
        this.pendingRequest = undefined;
      }
    }
  }
}
```

### Failure Contract

| Failure Mode | Detection | Recovery |
|--------------|-----------|----------|
| Master timeout (>5s) | AbortController | Retry once |
| No `make_decision` called | Stop hook | Retry once |
| Retry also fails | Counter | Tell user |
| API error (rate limit) | Try-catch | Retry once, then tell user |

## Session Lifecycle

### Compaction

Master sessions use pi-session's built-in context compaction (global config):

```typescript
const masterSession = await createPiSession({
  model: 'claude-3-haiku-20240307',
  contextCompaction: {
    enabled: true,
    maxTokens: 50000
  }
});
```

Reference: [pi-mono context compaction](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent#context-compaction)

### /clear-session Command

Clear Master's conversation history:

```typescript
case '/clear-session':
case '/clear':
  await this.masterSession.reset(input.projectId);
  return { content: 'Master session cleared.', persona: MASTER_PERSONA };
```

## Performance Considerations

### Latency Impact

| Scenario | Current | Proposed | Delta |
|----------|---------|----------|-------|
| Slash command | ~0s | ~0s | 0 (bypasses Master) |
| Simple query | ~2s | ~2s | 0 |
| Code task | ~0s routing | ~2s Master + agent | +2s |

**Mitigation:** Master uses fast haiku model. The 2s overhead provides acknowledgment and intelligent batching.

### Cost Impact

Every non-command message incurs Master tokens:
- Input: ~500-1000 tokens (system prompt + user message)
- Output: ~100-200 tokens (decision)
- Model: claude-3-haiku (~$0.00025/1K input, $0.00125/1K output)
- Cost per message: ~$0.0004

## Implementation Phases

### Phase 1: Core Router
- Command bypass (keep existing pattern matching for `/status`, `/help`, `/restart`)
- `make_decision` tool replacing `escalate_to_blaster`
- Single-message routing through Master
- Retry-once on failure via stop hook
- Global compaction config

### Phase 2: Hold & Batch
- Hold messages while Blaster running
- Acknowledgment to user
- Batch processing on Blaster completion
- Combined escalations

### Phase 3: Polish
- `/clear-session` command
- Observability (decision logging, latency metrics)
- Conversation context passing to Blaster

## Resolved Questions

| Question | Decision |
|----------|----------|
| Should commands bypass Master? | **Yes** - `/status`, `/help`, `/restart` use fast-path templates |
| What happens when Blaster is busy? | **Hold** - Master holds messages, batch-processes on completion |
| How does Blaster get context? | **Transcript** - Master passes conversation context when relevant |
| What if Master routes wrong? | **Self-correcting** - User can clarify, Master re-routes |
| Session lifecycle? | **Compaction** - Use pi-session's compaction, global config |
| Failure handling? | **Retry once** - Via stop hook, then tell user |
| Multiple quick messages? | **Batch** - On Blaster completion, process held messages together |

## Deferred Items

| Item | Reason |
|------|--------|
| Long-term memory | Architectural complexity (vector DB, cross-session recall) |
| WRKQ integration for context | Scope creep; evaluate after core implementation |
| Streaming Master's userMessage | Nice-to-have; evaluate based on latency feedback |
| Priority queue in RunManager | Master's batching reduces need |
| Per-project compaction config | Global default sufficient for now |
| Rate limiting / cost caps | Monitor usage first |
| Multi-modal routing (attachments) | Default to escalate on attachments |
